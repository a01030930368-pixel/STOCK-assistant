"""주간 앱 건강 점검: 일요일 밤 텔레그램 한 통.

- 워커가 남기는 경고·오류 로그를 '무슨 일' 별로 세어 하루 단위로 DB(health_counts)에 적어요(키는 가린 뒤).
- PC가 꺼졌던 구간은 uptime이 downtimes에 적어요.
- 일요일 밤 9시가 지나면 지난 7일을 모아 한 통으로 보내요: 꺼져 있던 시간, 마지막 동기화, 자주 실패한 일, Gemini 한도 초과, 고칠 것.
"""
import logging
import re
import threading
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

import psycopg

from .market import KST

log = logging.getLogger("worker")

SEND_AFTER = time(21, 0)  # 주간 성적표(저녁 8시) 다음에
STALE = timedelta(hours=26)  # 이보다 오래 안 맞춰졌으면 ⚠
QUOTA = "Gemini 한도 초과"
TOP = 6

_SPLIT = re.compile(r"[:,(]")
_NUM = re.compile(r"\d+(번째)?")


def label(text: str) -> str:
    """로그 한 줄 → 같은 일끼리 묶이는 짧은 이름. 예: 'ITNC 일봉 실패: 야후 404…' → 'ITNC 일봉 실패'"""
    if "429" in text and ("Gemini" in text or "gemini" in text):
        return QUOTA
    head = _SPLIT.split(text.strip().splitlines()[0] if text.strip() else "", 1)[0]
    head = _NUM.sub("", head)
    return re.sub(r"\s+", " ", head).strip()[:40] or "기타"


class Counter(logging.Handler):
    """경고 이상 로그를 (날짜, 이름)별로 세어 두었다가 flush 때 DB에 더해요."""

    def __init__(self, redact=lambda s: s):
        super().__init__(logging.WARNING)
        self.redact = redact
        self.lock_ = threading.Lock()
        self.pending: dict[tuple[date, str], list] = {}

    def emit(self, record: logging.LogRecord) -> None:
        try:
            text = self.redact(record.getMessage())
        except Exception:
            return
        key = (datetime.now(KST).date(), label(text))
        with self.lock_:
            got = self.pending.setdefault(key, [0, text[:200]])
            got[0] += 1

    def take(self) -> dict[tuple[date, str], list]:
        with self.lock_:
            out, self.pending = self.pending, {}
        return out


COUNTER: Counter | None = None


def install(redact) -> None:
    global COUNTER
    COUNTER = Counter(redact)
    logging.getLogger().addHandler(COUNTER)


def flush(conn: psycopg.Connection) -> None:
    if COUNTER is None:
        return
    for (day, name), (n, sample) in COUNTER.take().items():
        conn.execute(
            """INSERT INTO health_counts (day, label, count, sample) VALUES (%s, %s, %s, %s)
               ON CONFLICT (day, label) DO UPDATE SET count = health_counts.count + EXCLUDED.count, sample = EXCLUDED.sample""",
            (day, name, n, sample))
    conn.execute("DELETE FROM health_counts WHERE day < current_date - 60")


def record_downtime(conn: psycopg.Connection, off: datetime, on: datetime, woke: bool) -> None:
    conn.execute("""INSERT INTO downtimes (off_at, on_at, woke) VALUES (%s, %s, %s)
                    ON CONFLICT (off_at) DO UPDATE SET on_at = EXCLUDED.on_at""", (off, on, woke))
    conn.execute("DELETE FROM downtimes WHERE off_at < now() - interval '90 days'")


# ---------------------------------------------------------------- 글

@dataclass
class Week:
    start: date  # 월요일
    end: date  # 일요일
    down: list[tuple[datetime, datetime, bool]]  # (꺼짐, 켜짐, 절전이었나)
    estimated: int  # 추정으로 채운 날
    syncs: list[tuple[str, datetime | None]]  # (무엇, 마지막으로 맞춘 시각)
    fails: list[tuple[str, int, str]]  # (이름, 횟수, 예시), 많은 순
    quota: int  # Gemini 한도 초과 횟수


def _hours(td: timedelta) -> str:
    h = round(td.total_seconds() / 3600)
    if h < 1:
        return "1시간 미만"
    d, h = divmod(h, 24)
    return f"{d}일 {h}시간" if d and h else f"{d}일" if d else f"{h}시간"


def hints(w: Week, now: datetime) -> list[str]:
    out = []
    stale = [name for name, at in w.syncs if at is None or now - at > STALE]
    if any("잔고" in s or "체결" in s for s in stale):
        out.append("키움 동기화가 하루 넘게 멈췄어요. .env의 키움 키가 만료됐는지 확인해 주세요")
    for name, n, sample in w.fails:
        m = re.match(r"([A-Z]{2,6}) 일봉 실패", name)
        if m and "404" in sample and n >= 10:
            out.append(f"{m.group(1)}: 가격을 계속 못 받아요. 없는 티커일 수 있어요(관심종목·공부 노트 확인)")
    if w.quota >= 30:
        out.append("Gemini 무료 한도가 자주 차요. AI 요약·번역이 늦게 채워질 수 있어요")
    if sum(((on - off) for off, on, _ in w.down), timedelta()) >= timedelta(days=1):
        out.append("PC가 하루 넘게 꺼져 있었어요. 절전·자동 업데이트 설정을 확인해 보세요")
    return out[:4]


def message(w: Week, now: datetime) -> str:
    lines = [f"🩺 주간 앱 점검 ({w.start.month}/{w.start.day}~{w.end.month}/{w.end.day})", ""]
    if w.down:
        total = sum(((on - off) for off, on, _ in w.down), timedelta())
        woke = sum(1 for *_, z in w.down if z)
        lines.append(f"🔌 PC 꺼짐 {len(w.down)}번 · 합계 {_hours(total)}" + (f" (절전 {woke}번 포함)" if woke else ""))
    else:
        lines.append("🔌 PC가 한 번도 안 꺼졌어요")
    if w.estimated:
        lines.append(f"📅 수익 달력 추정으로 채운 날 {w.estimated}일")
    lines += ["", "마지막 동기화"]
    for name, at in w.syncs:
        if at is None:
            lines.append(f"⚠ {name}: 기록 없음")
        else:
            k = at.astimezone(KST)
            mark = "⚠" if now - at > STALE else "✅"
            lines.append(f"{mark} {name}: {k.month}/{k.day} {k:%H:%M}")
    lines += ["", "자주 실패한 일"]
    fails = [f for f in w.fails if f[0] != QUOTA][:TOP]
    lines += [f"· {name} {n}번" for name, n, _ in fails] or ["· 없어요 👍"]
    lines.append(f"🤖 Gemini 한도 초과 {w.quota}번")
    tips = hints(w, now)
    lines += ["", "고칠 것"] + [f"👉 {t}" for t in tips] if tips else ["", "✅ 이번 주는 손볼 게 없어요"]
    return "\n".join(lines)


# ---------------------------------------------------------------- DB

def due(now: datetime) -> date | None:
    """일요일 밤 9시가 지났으면 이번 주 월요일."""
    local = now.astimezone(KST)
    if local.weekday() != 6 or local.time() < SEND_AFTER:
        return None
    return local.date() - timedelta(days=6)


def _at(v) -> datetime | None:
    if isinstance(v, datetime):
        return v
    try:
        return datetime.fromisoformat(v) if v else None
    except (TypeError, ValueError):
        return None


def gather(conn: psycopg.Connection, start: date) -> Week:
    end = start + timedelta(days=6)
    lo = datetime(start.year, start.month, start.day, tzinfo=KST)
    hi = lo + timedelta(days=7)
    down = [(max(off, lo), min(on, hi), bool(w)) for off, on, w in conn.execute(
        "SELECT off_at, on_at, woke FROM downtimes WHERE on_at > %s AND off_at < %s ORDER BY off_at", (lo, hi)).fetchall()]
    estimated = conn.execute("SELECT count(*) FROM asset_history WHERE estimated AND day BETWEEN %s AND %s", (start, end)).fetchone()[0]

    def one(sql: str):
        try:
            with conn.transaction():
                row = conn.execute(sql).fetchone()
                return row[0] if row else None
        except psycopg.Error:
            return None

    def setting(key: str):
        row = conn.execute("SELECT value FROM app_settings WHERE key = %s", (key,)).fetchone()
        return row[0] if row else None

    fills = setting("fills_status") or {}
    syncs = [
        ("국내 잔고", one("SELECT synced_at FROM account_summary WHERE id = 1")),
        ("미국 잔고", one("SELECT synced_at FROM us_account_summary WHERE id = 1")),
        ("ISA 잔고", _at((setting("isa_balance_status") or {}).get("at"))) if setting("isa_balance_status") else None,
        ("체결 내역", _at(max(((fills.get(m) or {}).get("at") or "" for m in ("KR", "US")), default="")) if fills else None),
        ("입출금", _at((setting("flow_status") or {}).get("at"))) if setting("flow_status") else None,
    ]
    syncs = [s for s in syncs if s is not None]
    rows = conn.execute(
        """SELECT label, sum(count)::int, (array_agg(sample ORDER BY day DESC))[1] FROM health_counts
           WHERE day BETWEEN %s AND %s GROUP BY label ORDER BY 2 DESC""", (start, end)).fetchall()
    fails = [(l, n, s or "") for l, n, s in rows]
    quota = sum(n for l, n, _ in fails if l == QUOTA)
    return Week(start, end, down, int(estimated), syncs, fails, quota)


def send_weekly(conn: psycopg.Connection, now: datetime, send, sent, mark) -> bool:
    """send(text) -> 보냈는지. sent(key)/mark(key)는 알림 중복 막기. 보냈으면 True."""
    start = due(now)
    if start is None:
        return False
    key = f"health:{start.isoformat()}"
    if sent(key):
        return False
    flush(conn)
    if not send(message(gather(conn, start), now.astimezone(timezone.utc))):
        return False
    mark(key)
    log.info("주간 앱 점검을 보냈어요")
    return True
