"""텔레그램 명령 받기. 본 작업 루프와 따로 도는 스레드에서 메시지를 기다렸다가 바로 답합니다.

설정한 TELEGRAM_CHAT_ID에서 온 메시지에만 답하고, 다른 사람이 봇에 말을 걸면 무시합니다.
"""
import logging
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
import psycopg

from . import ai, ask, commands, db, memo, telegram
from .config import Config

log = logging.getLogger("worker")
KST = ZoneInfo("Asia/Seoul")
WAIT = 25  # 텔레그램 쪽에서 새 메시지를 기다려 주는 초


def answer(conn: psycopg.Connection, command: str, today) -> str:
    if command == "balance":
        rows, rate = db.command_accounts(conn)
        return commands.balance_text([commands.Account(*r) for r in rows], rate)
    if command == "holdings":
        return commands.holdings_text(db.command_holdings(conn))
    if command == "alerts":
        return commands.alerts_text(db.command_alerts(conn))
    if command == "calendar":
        return commands.calendar_text(db.command_calendar(conn, today))
    if command == "watch":
        return commands.watch_text(db.command_watch(conn))
    return commands.help_text()


def handle(conn: psycopg.Connection, update: dict, chat_id: str, today) -> str | None:
    """답할 글. 남이 보낸 메시지나 명령이 아닌 말이면 None."""
    msg = update.get("message") or {}
    if str((msg.get("chat") or {}).get("id")) != str(chat_id):
        return None
    text = msg.get("text") or ""
    command = commands.parse(text)
    if command is None:
        return commands.help_text() if text.startswith("/") else None
    if command == "memo":
        return None  # 버튼이 붙을 수 있어서 Bot에서 따로 답해요(memo_reply)
    return answer(conn, command, today)


def _stocks(conn: psycopg.Connection) -> tuple[list[memo.Stock], list[memo.Stock]]:
    held, every = db.memo_stocks(conn)
    return [memo.Stock(*r) for r in held], [memo.Stock(*r) for r in every]


def _save(conn: psycopg.Connection, s: memo.Stock, body: str, today) -> str:
    revisit = memo.find_dates(body, today)
    db.add_book_note(conn, s.market, s.ticker, today, body, revisit)
    price, pnl = db.memo_price(conn, s.ticker)
    return memo.saved_text(s, price, pnl, revisit)


def memo_reply(conn: psycopg.Connection, text: str, today) -> tuple[str, list[list[dict]] | None]:
    """/메모 [종목] 내용 → (답, 버튼). 종목이 없으면 내용을 잠깐 맡아 두고 보유 종목 버튼을 띄워요."""
    body = memo.body_of(text)
    if not body:
        return memo.HELP, None
    held, every = _stocks(conn)
    stock, rest = memo.match_stock(body, every)
    if stock and rest:
        return _save(conn, stock, rest, today), None
    if stock:
        return memo.HELP, None
    db.set_setting(conn, memo.PENDING_KEY, {"body": body, "day": today.isoformat()})
    if not held:
        return memo.ASK + "\n종목 이름을 보내 주세요.", [[{"text": "취소", "callback_data": memo.CANCEL}]]
    return memo.ASK + "\n(목록에 없으면 종목 이름을 보내 주세요)", memo.buttons(held)


def _pending(conn: psycopg.Connection, today) -> str | None:
    p = db.get_setting(conn, memo.PENDING_KEY)
    return p.get("body") if isinstance(p, dict) and p.get("day") == today.isoformat() else None


def memo_pick(conn: psycopg.Connection, data: str, today) -> str:
    """버튼을 눌렀을 때. 맡아 둔 메모를 그 종목에 넣어요."""
    body = _pending(conn, today)
    db.set_setting(conn, memo.PENDING_KEY, None)
    if data == memo.CANCEL:
        return "메모를 취소했어요."
    if not body:
        return "맡아 둔 메모가 없어요. 다시 /메모 로 보내 주세요."
    stock = memo.picked(data, _stocks(conn)[1])
    return _save(conn, stock, body, today) if stock else memo.NOT_FOUND


def memo_named(conn: psycopg.Connection, text: str, today) -> str | None:
    """버튼 대신 종목 이름을 글로 보냈을 때. 맡아 둔 메모가 없거나 종목 이름이 아니면 None(보통 질문으로 넘겨요)."""
    body = _pending(conn, today)
    if not body:
        return None
    stock, rest = memo.match_stock(text, _stocks(conn)[1])
    if not stock or rest:
        return None
    db.set_setting(conn, memo.PENDING_KEY, None)
    return _save(conn, stock, body, today)


def question(update: dict, chat_id: str) -> str | None:
    """명령이 아닌, 내가 보낸 보통 말이면 그 글(AI에게 물어볼 질문)."""
    msg = update.get("message") or {}
    if str((msg.get("chat") or {}).get("id")) != str(chat_id):
        return None
    text = (msg.get("text") or "").strip()
    if not text or text.startswith("/") or commands.parse(text):
        return None
    return text[:500]


class Bot:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.http = httpx.Client(timeout=WAIT + 10)
        self.ai_http = httpx.Client(timeout=60)
        self.key, self.model, self.ask = ai.text_asker(cfg)
        self.base = f"https://api.telegram.org/bot{cfg.telegram_bot_token}"

    def start(self) -> None:
        if not (self.cfg.telegram_bot_token and self.cfg.telegram_chat_id):
            return
        threading.Thread(target=self._loop, name="telegram-bot", daemon=True).start()

    def _menu(self) -> None:
        # 입력창의 "/" 메뉴에 명령 목록이 뜨게 합니다.
        try:
            self.http.post(f"{self.base}/setMyCommands", json={
                "commands": [{"command": c, "description": d} for c, d in commands.MENU],
            }).raise_for_status()
        except Exception as e:
            log.warning("텔레그램 명령 메뉴 등록 실패: %s", e)

    def _loop(self) -> None:
        self._menu()
        while True:
            try:
                with psycopg.connect(self.cfg.database_url, autocommit=True, options="-c timezone=Asia/Seoul") as conn:
                    self._poll(conn)
            except Exception as e:
                log.warning("텔레그램 명령 받기 실패, 30초 뒤 다시 시도: %s", e)
                time.sleep(30)

    def _poll(self, conn: psycopg.Connection) -> None:
        # 마지막으로 읽은 번호를 DB에 남겨, 워커를 다시 켜도 지난 명령에 또 답하지 않습니다.
        offset = db.get_setting(conn, "telegram_offset")
        while True:
            res = self.http.get(f"{self.base}/getUpdates", params={
                "timeout": WAIT, "allowed_updates": '["message", "callback_query"]', **({"offset": offset} if offset else {}),
            })
            res.raise_for_status()
            for update in res.json().get("result", []):
                offset = update["update_id"] + 1
                db.set_setting(conn, "telegram_offset", offset)
                today = datetime.now(KST).date()
                if self._memo(conn, update, today):
                    continue
                try:
                    reply = handle(conn, update, self.cfg.telegram_chat_id, today)
                except Exception as e:
                    log.warning("텔레그램 명령 처리 실패: %s", e)
                    reply = "⚠️ 지금은 답하기 어려워요.\n잠시 뒤 다시 보내 주세요."
                if reply:
                    telegram.send(self.cfg.telegram_bot_token, self.cfg.telegram_chat_id, reply, self.http)
                elif (q := question(update, self.cfg.telegram_chat_id)) is not None:
                    self._answer(conn, q)

    def _memo(self, conn: psycopg.Connection, update: dict, today) -> bool:
        """/메모와 그 버튼·종목 이름 답을 처리했으면 True."""
        token, chat = self.cfg.telegram_bot_token, str(self.cfg.telegram_chat_id)
        cb = update.get("callback_query")
        if cb:
            if str(((cb.get("message") or {}).get("chat") or {}).get("id")) != chat:
                return True
            try:
                self.http.post(f"{self.base}/answerCallbackQuery", json={"callback_query_id": cb.get("id")})
                msg = cb.get("message") or {}
                # 누른 버튼은 지워서 두 번 못 누르게 해요.
                self.http.post(f"{self.base}/editMessageReplyMarkup", json={"chat_id": chat, "message_id": msg.get("message_id"), "reply_markup": {"inline_keyboard": []}})
            except Exception as e:
                log.warning("텔레그램 버튼 답하기 실패: %s", e)
            if str(cb.get("data") or "").startswith("memo:"):
                try:
                    text = memo_pick(conn, str(cb.get("data")), today)
                except Exception as e:
                    log.warning("텔레그램 메모 저장 실패: %s", e)
                    text = "⚠️ 메모를 저장하지 못했어요. 잠시 뒤 다시 보내 주세요."
                telegram.deliver(token, chat, text, self.http, html=True)
            return True
        msg = update.get("message") or {}
        if str((msg.get("chat") or {}).get("id")) != chat:
            return False
        text = (msg.get("text") or "").strip()
        try:
            if commands.parse(text) == "memo":
                reply, keyboard = memo_reply(conn, text, today)
            elif text and not text.startswith("/") and (named := memo_named(conn, text, today)):
                reply, keyboard = named, None
            else:
                return False
        except Exception as e:
            log.warning("텔레그램 메모 처리 실패: %s", e)
            reply, keyboard = "⚠️ 메모를 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.", None
        try:
            telegram.send(token, chat, reply, self.http, html=True, keyboard=keyboard)
        except Exception as e:
            log.warning("텔레그램 메모 답 보내기 실패: %s", e)
            telegram.deliver(token, chat, telegram.plain(reply), self.http)
        return True

    def _answer(self, conn: psycopg.Connection, q: str) -> None:
        token, chat = self.cfg.telegram_bot_token, self.cfg.telegram_chat_id
        if not self.ask:
            telegram.send(token, chat, "🤖 AI 키가 없어서 대화는 못 해요.\n.env에 GEMINI_API_KEY를 넣으면 질문에 답해 드려요.\n\n명령 목록은 /도움", self.http)
            return
        try:
            # 답을 쓰는 동안 "입력 중…"을 띄워요.
            self.http.post(f"{self.base}/sendChatAction", json={"chat_id": chat, "action": "typing"})
            text = ask.answer(conn, q, lambda system, prompt: self.ask(system, prompt, self.key, self.model, self.ai_http, 1024))
        except Exception as e:
            log.warning("텔레그램 질문 답하기 실패: %s", e)
            text = "⚠️ 지금은 AI가 답하기 어려워요. 잠시 뒤 다시 물어봐 주세요."
        telegram.deliver(token, chat, text, self.http, html=True)
