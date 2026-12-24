"""키움 체결 내역을 30분마다 받아 매매일지에 안 적은 체결을 찾게 합니다. 처음 한 번은 최근 3개월을 받습니다.

종목 일기장은 그 종목을 처음 산 날부터 봐야 해서, 그 뒤로는 30분마다 반년치씩 더 옛날 체결을 받아 옵니다.
1년 내내 체결이 없거나 키움이 계속 거절하면 거기서 멈춥니다.
"""
import logging
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import psycopg

from . import db, fills

log = logging.getLogger("worker")

EVERY = timedelta(minutes=30)
BACKFILL_DAYS = 92
RECENT_DAYS = 10
KST = ZoneInfo("Asia/Seoul")
# 읽는 방식을 고치면 이름을 바꿔 최근 3개월을 다시 받습니다. v2: 국내 거래종류 이름으로 거르던 것을 없앰
BACKFILL_KEY = "fills_backfilled_v2"
HISTORY_KEY = "fills_history"
HISTORY_CHUNKS = 6  # 한 번에 한 달씩 여섯 번
HISTORY_EMPTY_STOP = 12  # 열두 달 연속 체결이 없으면 더 옛날은 없다고 봅니다
HISTORY_ERROR_STOP = 3
HISTORY_FLOOR = date(2010, 1, 1)
CASH_DAYS = 40
CASH_BACKFILL_KEY = "cash_backfilled"


class FillsJob:
    def __init__(self, kiwoom=None):
        self.kiwoom = kiwoom
        self.last: datetime | None = None

    def run(self, conn: psycopg.Connection, now: datetime | None = None) -> None:
        now = now or datetime.now(timezone.utc)
        if not self.kiwoom or (self.last and now - self.last < EVERY):
            return
        self.last = now
        today = now.astimezone(KST).date()
        done = db.get_setting(conn, BACKFILL_KEY) or {}
        status = db.get_setting(conn, "fills_status") or {}
        for market, fetch in (("KR", self._kr), ("US", self._us)):
            days = RECENT_DAYS if done.get(market) else BACKFILL_DAYS
            try:
                rows = []
                for start, end in fills.chunks(today - timedelta(days=days), today):
                    rows += fetch(conn, start, end)
                if market == "KR":
                    rows += self._kr_days(today)
                merged = self._merge(rows)
                db.save_fills(conn, merged)
                log.info("%s 체결 내역 확인: %d건", "국내" if market == "KR" else "미국", len(merged))
                if not done.get(market):
                    done[market] = True
                    db.set_setting(conn, BACKFILL_KEY, done)
                status[market] = {"at": now.isoformat(), "ok": True, "count": len(merged)}
                if done.get(market) and days == RECENT_DAYS:
                    self._history(conn, market, fetch, today)
            except Exception as e:
                log.warning("%s 체결 내역 가져오기 실패: %s", "국내" if market == "KR" else "미국", e)
                # 화면에서 바로 보이도록 마지막 결과를 남깁니다. 키가 섞이지 않게 오류 문구만 짧게 둡니다.
                status[market] = {"at": now.isoformat(), "ok": False, "error": str(e)[:200]}
        db.set_setting(conn, "fills_status", status)
        self.cash(conn, today, "main")

    def cash(self, conn, today: date, account: str) -> None:
        """최근 40일 이체 입금·출금을 찾아 수익 달력 손익에서 빼게 해요(예: 친구 몫을 빼서 보낸 돈).
        계좌마다 처음 한 번은 수익 달력 첫 기록 날까지 거슬러 올라가 받아요(40일보다 오래된 입출금도 빠지지 않게)."""
        try:
            done = db.get_setting(conn, CASH_BACKFILL_KEY) or {}
            days = CASH_DAYS
            if not done.get(account):
                first = db.first_asset_day(conn)
                if first:
                    days = max(days, (today - first).days + 1)
            moves = []
            for start, end in fills.chunks(today - timedelta(days=days), today):
                moves += self.kiwoom.cash_moves(start, end, account)
            added = db.save_cash_moves(conn, moves)
            if not done.get(account):
                done[account] = True
                db.set_setting(conn, CASH_BACKFILL_KEY, done)
            log.info("%s 입출금 확인: %d건(새로 %d건)", "ISA" if account == "isa" else "국내 계좌", len(moves), added)
        except Exception as e:
            log.warning("%s 입출금 가져오기 실패: %s", "ISA" if account == "isa" else "국내 계좌", e)

    def _history(self, conn, market: str, fetch, today: date) -> None:
        hist = db.get_setting(conn, HISTORY_KEY) or {}
        h = dict(hist.get(market) or {"before": (today - timedelta(days=BACKFILL_DAYS)).isoformat(), "empty": 0, "errors": 0})
        if h.get("done"):
            return
        end = date.fromisoformat(h["before"]) - timedelta(days=1)
        rows = []
        try:
            for _ in range(HISTORY_CHUNKS):
                start = end - timedelta(days=30)
                got = fetch(conn, start.strftime("%Y%m%d"), end.strftime("%Y%m%d"))
                rows += got
                h.update(before=start.isoformat(), empty=0 if got else h.get("empty", 0) + 1, errors=0)
                end = start - timedelta(days=1)
                if h["empty"] >= HISTORY_EMPTY_STOP or start <= HISTORY_FLOOR:
                    h["done"] = True
                    break
        except Exception as e:
            log.warning("%s 옛날 체결 가져오기 실패: %s", "국내" if market == "KR" else "미국", e)
            h["errors"] = h.get("errors", 0) + 1
            h["error"] = str(e)[:200]
            if h["errors"] >= HISTORY_ERROR_STOP:
                h["done"] = True
        if rows:
            db.save_fills(conn, self._merge(rows))
        log.info("%s 옛날 체결 %s까지 확인: %d건", "국내" if market == "KR" else "미국", h["before"], len(rows))
        hist[market] = h
        db.set_setting(conn, HISTORY_KEY, hist)

    def _kr(self, conn, start: str, end: str) -> list:
        return self.kiwoom.kr_fills(start, end)

    def _kr_days(self, today) -> list:
        # kt00015에 아직 안 잡혔을 수 있는 최근 닷새(주말 낀 결제 전 체결)는 하루치 조회로 채웁니다.
        # 보조 조회라서 실패해도 kt00015 결과는 그대로 씁니다.
        rows = []
        for back in range(5):
            day = today - timedelta(days=back)
            try:
                rows += self.kiwoom.kr_day_fills(day)
            except Exception as e:
                log.warning("국내 %s 하루치 체결 조회 실패: %s", day, e)
        return rows

    def _us(self, conn, start: str, end: str) -> list:
        try:
            return self.kiwoom.us_fills(start, end)
        except RuntimeError as e:
            if "stk_cd" not in str(e) and "종목" not in str(e):
                raise
        # 종목코드 없이는 안 받아 주면, 가진 적 있거나 지켜보는 미국 종목마다 따로 묻습니다.
        rows = []
        for ticker in db.us_tickers(conn):
            rows += self.kiwoom.us_fills(start, end, ticker)
        return rows

    @staticmethod
    def _merge(rows: list) -> list:
        # 같은 날·종목·방향이 kt00015에 있으면 그 묶음만 쓰고, 없을 때만 하루치 조회 값을 씁니다.
        main = fills.group([f for f in rows if f.source != "kt00009"])
        keys = {f.key for f in main}
        return main + [f for f in fills.group([f for f in rows if f.source == "kt00009"]) if f.key not in keys]
