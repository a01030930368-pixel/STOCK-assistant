"""저녁 일정 알림과 아침 브리핑을 하루 한 번씩만 보냅니다. 보낸 기록은 DB에 남겨 워커를 다시 켜도 두 번 가지 않습니다."""
import logging
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import httpx
import psycopg

from . import ai, asset_fill, bets, books, briefing, db, health, hotnews, links, prep, prices, telegram, terms
from .config import Config

log = logging.getLogger("worker")
US_NEWS_HOURS = 18  # 아침 8시 기준 전날 오후 2시 이후 뉴스 = 미국 장 전후
US_DAY_KEY = "briefing_us_day"  # 아침 브리핑에 마지막으로 보낸 미국장 날짜(뉴욕)
HOT_US_DAY_KEY = "hotnews_us_day"  # 밤사이 핫이슈에 마지막으로 쓴 미국장 날짜(뉴욕)


class BriefingJob:
    def __init__(self, cfg: Config, http: httpx.Client):
        self.cfg = cfg
        self.http = http
        self.key, self.model, self.ask = ai.text_asker(cfg)
        # 아침 브리핑은 그날 한 번만 만들고, 못 보낸 조각부터 10분 뒤에 다시 보내요(매분 다시 만들지 않게).
        self._morning_parts: tuple[object, list[str], int, object, object] | None = None
        self._morning_retry: datetime | None = None
        # 오늘 아침에 몇 통이 갈지(브리핑 1/N, 핫이슈 2/N, 다시 볼 메모 N/N). (날짜, 모두, 핫이슈 오나, 메모 몇 개)
        self._seq: tuple[object, int, bool, int] | None = None
        # 밤사이 핫이슈도 그날 한 번만 만들어요(AI를 매분 부르지 않게). (날짜, 글, 버튼, 미국장 날짜)
        self._hot: tuple[date, str, list[tuple[str, str]], str | None] | None = None
        self._hot_retry: datetime | None = None
        self._filled_at: datetime | None = None
        self._prep: dict[str, str] = {}  # 만든 실적 예습 글(못 보냈을 때 AI를 다시 부르지 않게)

    def run(self, conn: psycopg.Connection, now: datetime | None = None) -> None:
        now = now or datetime.now(timezone.utc)
        # 주간 성적표에서 지난주와 비교하려고 텔레그램이 없어도 날마다 내 돈 전체를 적어 둡니다.
        db.record_assets(conn, now.astimezone(briefing.KST).date())
        # PC가 꺼져 있던 날은 가격 기록으로 채워요. 한 시간에 한 번만 보고, 못 채워도 다른 일은 그대로.
        if self._filled_at is None or now - self._filled_at >= timedelta(hours=1):
            self._filled_at = now
            try:
                n = asset_fill.fill(conn, now.astimezone(briefing.KST).date())
                if n:
                    log.info("총자산 기록이 빠진 %d일을 가격 기록으로 채웠어요", n)
            except Exception as e:
                log.warning("빠진 날 총자산 채우기 실패: %s", e)
        if not (self.cfg.telegram_bot_token and self.cfg.telegram_chat_id):
            return
        # 하나가 실패해도 나머지 알림은 그대로 보냅니다.
        for step in (self._evening, self._earnings_eve, self._reviews, self._weekly, self._morning, self._hotnews, self._revisits, self._earnings_prep, self._health):
            try:
                step(conn, now)
            except Exception:
                log.exception("%s 알림 실패", step.__name__)

    def _revisits(self, conn: psycopg.Connection, now: datetime) -> None:
        """일기장 메모의 '다시 볼 날' 아침에 그 메모를 한 통으로 보내요. 아침 브리핑이 있는 날은 브리핑 뒤에(11시가 넘으면 그냥) 보내요."""
        day = briefing.revisit_due(now)
        if day is None:
            return
        if briefing.morning_due(now) and not db.notice_sent(conn, f"morning:{day.isoformat()}"):
            return
        # 핫이슈가 오기로 했으면 그 뒤에(번호 순서대로). 11시가 넘으면 그냥 보내요.
        if (self._seq_of(day, "hot") and not db.notice_sent(conn, f"hotnews:{day.isoformat()}")
                and now.astimezone(briefing.KST).time() < briefing.MORNING_UNTIL):
            return
        items, keys = [], []
        for nid, rday, market, name, nday, body, then, cur in db.revisits_due(conn, day):
            key = f"revisit:{nid}:{rday.isoformat()}"
            if key in keys or db.notice_sent(conn, key):
                continue
            keys.append(key)
            if any(r.note_id == nid for r in items):
                continue
            items.append(briefing.Revisit(nid, market, name, nday, body,
                                          float(then) if then is not None else None, float(cur) if cur is not None else None))
        if not items or not self._send(briefing.revisit_message(items, self._seq_of(day, "memo"))):
            return
        log.info("다시 볼 메모 %d개를 보냈어요", len(items))
        for key in keys:
            db.mark_notice(conn, key)

    def _health(self, conn: psycopg.Connection, now: datetime) -> None:
        health.send_weekly(conn, now, self._send, lambda k: db.notice_sent(conn, k), lambda k: db.mark_notice(conn, k))

    def _send(self, text: str) -> bool:
        return telegram.deliver(self.cfg.telegram_bot_token, self.cfg.telegram_chat_id, text, self.http)

    def _earnings_prep(self, conn: psycopg.Connection, now: datetime) -> None:
        # 실적 3일 전 예습 노트. 알림 시간(8~22시)에 종목마다 한 번.
        local = now.astimezone(briefing.KST)
        if not (8 <= local.hour < 22):
            return
        today = local.date()
        for row in prep.due(conn, today):
            ticker, day = row[0], row[3]
            # 분기로 한 번만: 발표일이 바뀌어도(달력이 고쳐져도) 같은 분기 예습 노트·AI를 다시 만들지 않아요.
            period = bets.target_period(bets.reported_periods(conn, ticker), today)
            key = f"prep:{ticker}:{period}"
            if db.notice_sent(conn, key) or db.notice_sent(conn, f"prep:{ticker}:{day.isoformat()}"):
                continue
            if key not in self._prep:
                self._prep[key] = prep.build(conn, row, today, self.ask, self.key, self.model, self.http)
            if not self._send(self._prep[key]):
                continue
            log.info("%s 실적 예습 노트를 보냈습니다", row[1])
            db.mark_notice(conn, key)
            self._prep.pop(key, None)

    def _evening(self, conn: psycopg.Connection, now: datetime) -> None:
        day = briefing.evening_due(now)
        if day is None:
            return
        key = f"evening:{day.isoformat()}"
        if db.notice_sent(conn, key):
            return
        text = briefing.evening_message(day, [briefing.Item(*r) for r in db.events_on(conn, day)])
        if text:
            if not self._send(text):
                return
            log.info("내일 일정 알림을 보냈습니다")
        db.mark_notice(conn, key)

    def _earnings_eve(self, conn: psycopg.Connection, now: datetime) -> None:
        day = briefing.evening_due(now)
        if day is None:
            return
        for ticker, eve in db.earnings_eve(conn, day):
            key = f"earnings:{ticker}:{day.isoformat()}"
            if db.notice_sent(conn, key):
                continue
            if not self._send(briefing.earnings_eve_message(day, briefing.EarningsEve(*eve))):
                continue
            log.info("%s 실적 전날 알림을 보냈습니다", ticker)
            db.mark_notice(conn, key)

    def _reviews(self, conn: psycopg.Connection, now: datetime) -> None:
        # 지난 일주일 안에 전량 매도했고 아직 사후강평이 없는 권을, 판 다음 날 저녁 8시부터 한 번씩 알려 줍니다.
        day = briefing.evening_due(now)
        if day is None:
            return
        today = day - timedelta(days=1)
        trades, held, reviewed = db.review_inputs(conn)
        for book in books.closed_books(trades, held):
            # 매도만 있는 권(키움 기록보다 먼저 산 주식)과 '일지 안 씀'으로 넘긴 권은 일기장에 안 보이므로 알리지 않아요.
            if not book.bought or book.skipped or not (today - timedelta(days=7) <= book.end < today) or book.key in reviewed:
                continue
            key = f"review:{book.key}"
            if db.notice_sent(conn, key):
                continue
            if not self._send(briefing.review_message(book)):
                continue
            log.info("%s 사후강평 알림을 보냈습니다", book.name)
            db.mark_notice(conn, key)

    def _weekly(self, conn: psycopg.Connection, now: datetime) -> None:
        start = briefing.weekly_due(now)
        if start is None:
            return
        key = f"weekly:{start.isoformat()}"
        if db.notice_sent(conn, key):
            return
        end = start + timedelta(days=6)
        total, last_total, rows, events = db.weekly_inputs(conn, start, end)
        trades, held, reviewed = db.review_inputs(conn)
        moves = briefing.week_moves(rows, trades, start, end)
        closed_all, sold = books.replay(trades, held)
        week = [t for t in trades if start <= t.day <= end]
        realized: dict[str, float] = {}
        for s in sold:
            if start <= s.day <= end and s.pnl is not None:
                realized[s.market] = realized.get(s.market, 0.0) + s.pnl
        closed = [(b.name, b.return_pct) for b in closed_all if start <= b.end <= end]
        unreviewed = sum(1 for b in closed_all if b.bought and not b.skipped and b.key not in reviewed and b.end > end - timedelta(days=30))
        if not self._send(briefing.weekly_message(briefing.Week(
                start, total, last_total, moves, sum(t.side == "buy" for t in week), sum(t.side == "sell" for t in week),
                realized, closed, unreviewed, events))):
            return
        log.info("주간 성적표를 보냈습니다")
        db.mark_notice(conn, key)

    def _morning(self, conn: psycopg.Connection, now: datetime) -> None:
        day = briefing.morning_due(now)
        if day is None:
            return
        key = f"morning:{day.isoformat()}"
        if db.notice_sent(conn, key):
            return
        if self._morning_retry and now < self._morning_retry:
            return
        if not self._morning_parts or self._morning_parts[0] != day:
            holdings = [briefing.Holding(*r) for r in db.briefing_holdings(conn)]
            items = [briefing.Item(*r) for r in db.events_on(conn, day)]
            indexes, us_day = self._indexes()
            # 이 미국장(뉴욕 날짜)을 지난 브리핑에서 이미 보냈으면(월요일의 금요일 장) '밤사이'라 하지 않고 다시 보낸 거라고 적어요.
            repeat = us_day if us_day and self._sent_us_day(conn) == us_day.isoformat() else None
            us = self._us(conn, now, indexes, ai_note=repeat is None)
            fx, fx_prev = self._fx(conn, indexes) if us else (None, None)
            # 오늘의 용어는 못 만들어도 브리핑은 그대로 보내요.
            try:
                term_at = terms.next_index(conn, db.get_setting)
                term = terms.message(conn, term_at)
            except Exception as e:
                log.warning("오늘의 용어 만들기 실패: %s", e)
                term_at, term = None, None
            # 연결고리는 못 만들어도 브리핑은 그대로 보내요. 이미 보낸 미국장이면 다시 세지 않아요.
            try:
                link_lines = [] if repeat else links.build(conn, self.http, day, us_day)
            except Exception as e:
                log.warning("연결고리 만들기 실패: %s", e)
                link_lines = []
            hot, memos = self._expect(conn, day, us_day)
            total = 1 + int(hot) + int(memos > 0)
            self._seq = (day, total, hot, memos)
            text = briefing.morning_message(day, indexes, holdings, items, us, fx, fx_prev, term, repeat, link_lines,
                                            seq=(1, total), revisits=memos)
            self._morning_parts = (day, telegram.split(text), 0, term_at, us_day)
        _, parts, sent, term_at, us_day = self._morning_parts
        while sent < len(parts):
            if not telegram.deliver(self.cfg.telegram_bot_token, self.cfg.telegram_chat_id, parts[sent], self.http, html=True):
                self._morning_parts = (day, parts, sent, term_at, us_day)
                self._morning_retry = now + timedelta(minutes=10)
                return
            sent += 1
        self._morning_parts, self._morning_retry = None, None
        log.info("아침 브리핑을 보냈습니다 (메시지 %d개)", len(parts))
        db.mark_notice(conn, key)
        if term_at is not None:
            db.set_setting(conn, "terms_next", term_at + 1)
        if us_day is not None:
            db.set_setting(conn, US_DAY_KEY, us_day.isoformat())

    def _expect(self, conn: psycopg.Connection, day, us_day) -> tuple[bool, int]:
        """아침 브리핑 뒤에 핫이슈가 올지, 다시 볼 메모가 몇 개인지. 못 세면 (False, 0)으로 번호 없이."""
        try:
            hot = bool(self.ask) and not (us_day and db.get_setting(conn, HOT_US_DAY_KEY) == us_day.isoformat())
            memos = len({r[0] for r in db.revisits_due(conn, day) if not db.notice_sent(conn, f"revisit:{r[0]}:{r[1].isoformat()}")})
            return hot, memos
        except Exception as e:
            log.warning("아침에 갈 메시지 수 세기 실패: %s", e)
            return False, 0

    def _seq_of(self, day, kind: str) -> tuple[int, int] | None:
        if not self._seq or self._seq[0] != day:
            return None
        _, total, hot, memos = self._seq
        if kind == "hot":
            return (2, total) if hot else None
        return (total, total) if memos else None

    def _hotnews(self, conn: psycopg.Connection, now: datetime) -> None:
        """아침 브리핑을 보낸 뒤 '밤사이 미국 핫이슈 3'을 따로 한 통 보내요. AI 키가 없으면 보내지 않아요.
        월요일처럼 이미 핫이슈를 보낸 미국장(금요일 장)이면 다시 보내지 않아요."""
        day = briefing.morning_due(now)
        if day is None or not self.ask or not db.notice_sent(conn, f"morning:{day.isoformat()}"):
            return
        key = f"hotnews:{day.isoformat()}"
        if db.notice_sent(conn, key) or (self._hot_retry and now < self._hot_retry):
            return
        if not self._hot or self._hot[0] != day:
            # 만들다 실패하면 15분 뒤에 다시 해요.
            self._hot_retry = now + timedelta(minutes=15)
            us_day = db.get_setting(conn, US_DAY_KEY)
            if us_day and db.get_setting(conn, HOT_US_DAY_KEY) == us_day:
                db.mark_notice(conn, key)
                return
            since = now - timedelta(hours=US_NEWS_HOURS)
            general = []
            if self.cfg.finnhub_api_key:
                try:
                    general = hotnews.finnhub_general(self.cfg.finnhub_api_key, since, self.http)
                except Exception as e:
                    log.warning("시장 뉴스 가져오기 실패, 내 종목 뉴스로 채워요: %s", e)
            mine = [hotnews.Candidate(ti, su, u, "", t) for t, ti, su, u in db.held_news_since(conn, since)]
            cands = hotnews.candidates(general, mine)
            if not cands:
                log.info("밤사이 핫이슈 후보 뉴스가 없어 건너뜁니다")
                db.mark_notice(conn, key)
                return
            today, picks = hotnews.parse(
                self.ask(hotnews.SYSTEM, hotnews.prompt(cands), self.key, self.model, self.http, 1500),
                cands, [t for t, *_ in db.briefing_us(conn)])
            if not picks:
                log.info("AI가 핫이슈를 고르지 못해 건너뜁니다")
                db.mark_notice(conn, key)
                return
            moves = {}
            for sym in hotnews.symbols(picks):
                try:
                    bars = prices.yahoo_daily(sym, self.http, span="5d")
                except Exception as e:
                    log.warning("%s 밤사이 값 가져오기 실패: %s", sym, e)
                    continue
                if len(bars) > 1:
                    moves[sym] = hotnews.Move(float(bars[-1].close), float(bars[-2].close))
            text = hotnews.message(today, picks, moves, seq=self._seq_of(day, "hot"))
            self._hot = (day, text, hotnews.buttons(picks), us_day)
        _, text, btns, us_day = self._hot
        if not telegram.deliver(self.cfg.telegram_bot_token, self.cfg.telegram_chat_id, text, self.http, html=True, buttons=btns):
            self._hot_retry = now + timedelta(minutes=10)
            return
        self._hot, self._hot_retry = None, None
        log.info("밤사이 미국 핫이슈를 보냈습니다")
        db.mark_notice(conn, key)
        if us_day:
            db.set_setting(conn, HOT_US_DAY_KEY, us_day)

    def _sent_us_day(self, conn: psycopg.Connection) -> str | None:
        # 못 읽어도 브리핑은 그대로 보내요('밤사이'로).
        try:
            return db.get_setting(conn, US_DAY_KEY)
        except Exception as e:
            log.warning("지난 브리핑 미국장 날짜 읽기 실패: %s", e)
            return None

    def _fx(self, conn: psycopg.Connection, indexes: list[briefing.Quote]) -> tuple[float | None, float | None]:
        # 원/달러 지금 값과 전날 값. 야후가 막히면 키움 잔고의 환율(전날 값은 모름)로 대신해요.
        for q in indexes:
            if q.name == "원/달러" and q.last:
                return q.last, q.last / (1 + q.change_pct / 100) if q.change_pct is not None else None
        return db.us_exchange_rate(conn), None

    def _us(self, conn: psycopg.Connection, now: datetime, indexes: list[briefing.Quote],
            ai_note: bool = True) -> list[briefing.UsStock]:
        """미국 보유 종목마다 밤사이 종가 두 개(야후), 밤사이 뉴스, AI 한마디. 종가를 못 받은 종목은 빼요.
        이미 보낸 미국장이면(ai_note=False) AI 한마디는 다시 받지 않아요."""
        since = now - timedelta(hours=US_NEWS_HOURS)
        stocks, news = [], {}
        for ticker, name, qty, avg, cur in db.briefing_us(conn):
            try:
                bars = prices.yahoo_daily(ticker, self.http, span="5d")
            except Exception as e:
                log.warning("%s 밤사이 종가 가져오기 실패: %s", ticker, e)
                continue
            if not bars:
                continue
            last, prev = float(bars[-1].close), float(bars[-2].close) if len(bars) > 1 else None
            news[ticker] = db.news_since(conn, ticker, since)
            stocks.append(briefing.UsStock(ticker, name, qty, last, prev, avg, news[ticker][0] if news[ticker] else None))
        if stocks and self.ask and ai_note:
            try:
                lines = briefing.parse_us_ai(
                    self.ask(briefing.US_AI_SYSTEM, briefing.us_ai_prompt(stocks, indexes, news), self.key, self.model, self.http, 800),
                    [s.ticker for s in stocks])
                stocks = [replace(s, ai=lines.get(s.ticker)) for s in stocks]
            except Exception as e:
                log.warning("아침 브리핑 AI 한마디 실패, 빼고 보냅니다: %s", e)
        return stocks

    def _indexes(self) -> tuple[list[briefing.Quote], date | None]:
        # 지수 하나가 막혀도 나머지와 브리핑은 그대로 보냅니다. 미국 지수 마지막 봉의 날짜(뉴욕)도 같이 돌려줘요.
        out, day = [], None
        for symbol, name in briefing.INDEXES:
            try:
                bars = prices.yahoo_daily(symbol, self.http, span="5d")
            except Exception as e:
                log.warning("%s 지수 가져오기 실패: %s", name, e)
                continue
            if bars:
                last, prev = float(bars[-1].close), float(bars[-2].close) if len(bars) > 1 else None
                out.append(briefing.Quote(name, last, (last / prev - 1) * 100 if prev else None))
                if symbol.startswith("^"):  # 환율은 주말에도 움직여서 빼요.
                    day = max(day or bars[-1].day, bars[-1].day)
        return out, day
