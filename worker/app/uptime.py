"""PC가 꺼졌다 다시 켜지면 텔레그램으로 알려요.

워커는 1분마다 '살아 있어요' 시각(worker_heartbeat)을 적어요. 다시 켜졌을 때 마지막 시각과 1시간 넘게 벌어져 있으면
꺼져 있던 시간과 그동안 못 한 일(아침 브리핑, 주간 성적표, 수익 달력 기록)을 한 통으로 보내요.
켜진 직후 잔고를 받을 시간을 몇 분 준 뒤 바로 보내요(밤이어도).
화면의 '데이터 신선도'도 이 시각으로 워커가 켜져 있는지 봐요.
"""
import logging
import threading
import time
from datetime import date, datetime, timedelta, timezone

import psycopg

from . import briefing, db, health, telegram
from .config import Config
from .market import KST

log = logging.getLogger("worker")

HEART_KEY = "worker_heartbeat"
PENDING_KEY = "restart_pending"
BEAT = 60  # 초
GAP = timedelta(hours=1)  # 이보다 짧게 꺼진 건(업데이트로 잠깐 다시 켜짐 등) 알리지 않아요
SETTLE = timedelta(minutes=3)  # 켜진 뒤 잔고를 한 번 받을 시간
FILL_MAX = 20  # 수익 달력은 이만큼 빈 날까지 추정해 채워요(asset_fill과 같음)
WEEK = "월화수목금토일"


def _parse(v) -> datetime | None:
    try:
        return datetime.fromisoformat(v) if v else None
    except (TypeError, ValueError):
        return None


def duration(off: datetime, on: datetime) -> str:
    hours = max(1, round((on - off).total_seconds() / 3600))
    days, h = divmod(hours, 24)
    if not days:
        return f"약 {h}시간"
    return f"약 {days}일" + (f" {h}시간" if h else "")


def stamp(t: datetime) -> str:
    k = t.astimezone(KST)
    return f"{k.month}/{k.day}({WEEK[k.weekday()]}) {k:%H:%M}"


def _at(d: date, hour: int) -> datetime:
    return datetime(d.year, d.month, d.day, hour, tzinfo=KST)


def missed_mornings(off: datetime, on: datetime, sent) -> list[date]:
    """꺼진 사이 보낼 수 있던 시간(8~11시)이 다 지나간 아침 브리핑 날짜. sent(key)는 이미 보냈는지."""
    out = []
    d = off.astimezone(KST).date()
    while d <= on.astimezone(KST).date():
        until = _at(d, briefing.MORNING_UNTIL.hour)
        if (off < until <= on and briefing.morning_due(_at(d, briefing.MORNING.hour)) is not None
                and not sent(f"morning:{d.isoformat()}")):
            out.append(d)
        d += timedelta(days=1)
    return out


def missed_weekly(off: datetime, on: datetime, sent) -> list[date]:
    """꺼진 사이 일요일 저녁 8시~자정이 다 지나간 주간 성적표(그 주 일요일)."""
    out = []
    d = off.astimezone(KST).date()
    while d <= on.astimezone(KST).date():
        if d.weekday() == 6:
            until = _at(d + timedelta(days=1), 0)
            if off < until <= on and not sent(f"weekly:{(d - timedelta(days=6)).isoformat()}"):
                out.append(d)
        d += timedelta(days=1)
    return out


def blank_days(off: datetime, on: datetime) -> int:
    """하루 종일 꺼져 있어 수익 달력 기록이 없는 날 수."""
    return max(0, (on.astimezone(KST).date() - off.astimezone(KST).date()).days - 1)


def _days(ds: list[date]) -> str:
    return ", ".join(f"{d.month}/{d.day}" for d in ds)


def message(off: datetime, on: datetime, mornings: list[date], weeklies: list[date], blanks: int,
            balance_at: datetime | None, fired: list[tuple[str, str]], woke: bool = False) -> str:
    """fired: 켜진 뒤 바로 울린 알림 [(종목, 'stop'|'target'|'custom')]. woke: 꺼진 게 아니라 절전(잠자기)에서 깨어남"""
    head = ["💤 PC가 절전에서 깨어났어요", f"{duration(off, on)} 잠들어 있었어요"] if woke else ["🔌 PC가 다시 켜졌어요", f"{duration(off, on)} 꺼져 있었어요"]
    lines = [*head, f"{stamp(off)} → {stamp(on)}", "", "꺼져 있는 동안 못 한 것"]
    if mornings:
        lines.append(f"· 아침 브리핑 {len(mornings)}번 ({_days(mornings)})")
    if weeklies:
        lines.append(f"· 주간 성적표 ({_days(weeklies)})")
    lines.append("· 손절·익절·지지저항 감시 (지금 다시 보는 중)")
    if blanks:
        lines.append(f"· 수익 달력 {blanks}일 → " + ("가격 기록으로 추정해 채워 둘게요" if blanks <= FILL_MAX else "너무 길어 비워 둬요"))
    lines += ["", "지금 상태"]
    if balance_at and balance_at >= on:
        lines.append(f"✅ 키움 잔고 다시 받음 ({balance_at.astimezone(KST):%H:%M})")
    else:
        lines.append("⚠ 키움 잔고를 아직 못 받았어요. 앱 맨 위 시각을 확인해 주세요")
    if fired:
        word = {"stop": "손절", "target": "익절"}
        lines.append("🔔 켜지자마자 보낸 알림: " + ", ".join(f"{n} {word.get(k, '알림')}" for n, k in fired[:6]))
    return "\n".join(lines)


# ---------------------------------------------------------------- DB

def on_start(conn: psycopg.Connection, now: datetime, woke: bool = False) -> None:
    """켜질 때(또는 절전에서 깨어났을 때) 한 번: 마지막 '살아 있어요' 시각과 벌어졌으면 보낼 글을 남겨요(보내기 전에 또 꺼져도 남아요)."""
    last = _parse((db.get_setting(conn, HEART_KEY) or {}).get("at"))
    if last is None or now - last < GAP:
        return
    pending = db.get_setting(conn, PENDING_KEY) or {}
    off = _parse(pending.get("off")) or last
    db.set_setting(conn, PENDING_KEY, {"off": off.isoformat(), "on": now.isoformat(), "woke": woke and not pending})
    health.record_downtime(conn, off, now, woke and not pending)
    log.info("PC가 %s 꺼져 있었어요. 알림 시간에 텔레그램으로 알려요", duration(off, now))


def compose(conn: psycopg.Connection, off: datetime, on: datetime, woke: bool = False) -> str:
    sent = lambda key: db.notice_sent(conn, key)
    balance_at = conn.execute(
        "SELECT max(synced_at) FROM (SELECT synced_at FROM account_summary UNION ALL SELECT synced_at FROM us_account_summary) s").fetchone()[0]
    fired = [(n, k) for n, k in conn.execute(
        "SELECT name, kind FROM alerts WHERE triggered_at >= %s ORDER BY triggered_at", (on,)).fetchall()]
    return message(off, on, missed_mornings(off, on, sent), missed_weekly(off, on, sent), blank_days(off, on), balance_at, fired, woke)


def flush(cfg: Config, conn: psycopg.Connection, now: datetime, started: datetime) -> None:
    pending = db.get_setting(conn, PENDING_KEY)
    if not pending:
        return
    off, on = _parse(pending.get("off")), _parse(pending.get("on"))
    if off is None or on is None:
        conn.execute("DELETE FROM app_settings WHERE key = %s", (PENDING_KEY,))
        return
    if now - started < SETTLE:
        return
    if cfg.telegram_bot_token and cfg.telegram_chat_id:
        if not telegram.deliver(cfg.telegram_bot_token, cfg.telegram_chat_id, compose(conn, off, on, bool(pending.get("woke")))):
            return
        log.info("PC 다시 켜짐 알림을 보냈어요")
    conn.execute("DELETE FROM app_settings WHERE key = %s", (PENDING_KEY,))


def loop(cfg: Config, db_conn, started: datetime) -> None:
    checked = False
    prev: datetime | None = None
    flushed: datetime | None = None
    while True:
        now = datetime.now(timezone.utc)
        try:
            conn = db_conn.get()
            if not checked:
                on_start(conn, started)
                checked = True
            elif prev and now - prev >= GAP:
                # 1분마다 도는 줄이 한 시간 넘게 멈췄다 = 노트북이 절전(잠자기)했다가 깨어났어요. 프로그램은 그대로라 켜짐으로는 안 잡혀요.
                on_start(conn, now, woke=True)
                started = now
            prev = now
            db.set_setting(conn, HEART_KEY, {"at": now.isoformat()})
            flush(cfg, conn, now, started)
            if flushed is None or now - flushed >= timedelta(minutes=10):
                health.flush(conn)  # 주간 앱 점검용 실패 횟수
                flushed = now
        except Exception:
            log.exception("PC 켜짐 확인 실패")
            db_conn.check()
        time.sleep(BEAT)


def start(cfg: Config, db_conn) -> None:
    threading.Thread(target=loop, args=(cfg, db_conn, datetime.now(timezone.utc)), name="uptime", daemon=True).start()
