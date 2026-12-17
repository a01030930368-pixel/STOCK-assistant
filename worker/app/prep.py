"""실적 발표 예습 노트(텔레그램).

보유 종목과 공부 노트 종목의 실적 발표가 3일 안으로 다가오면 한 통을 보내요.
- 시장 예상(매출·영업이익 또는 EPS), 지난번 결과(예상 대비 %와 다음 날 주가 반응)
- 이번에 볼 숫자 3개(AI가 지난 실적 요약·최근 뉴스·내 가설을 보고 골라요. AI가 없거나 실패하면 이 칸만 빠져요)
- 내 상황(평단 대비, 비중, 손절·익절)과 실적 예측 내기를 적었는지
예전 '실적 예측 내기 3일 전' 알림은 이 글에 합쳤어요.
"""
import logging
from dataclasses import dataclass, field
from datetime import date, timedelta

import httpx
import psycopg

from . import bets, briefing, db, earnings
from .study import _json, _s

log = logging.getLogger("worker")

DAYS = 3  # 발표 이만큼 전부터(PC가 꺼져 놓쳤으면 전날까지) 보내요
WEEK = "월화수목금토일"
HOUR = {"bmo": "장 시작 전", "amc": "장 끝난 뒤"}

SYSTEM = """너는 한국 개인투자자가 실적 발표 전에 볼 숫자를 고르는 도우미야.
규칙:
- 이번 실적에서 주가를 움직일 만한 숫자 3개를 고른다. 일반론(매출, 영업이익) 말고 이 회사에 맞는 것(사업부 매출, 마진, 가이던스 등).
- why는 "지난번 ○○, 이번엔 □□인지"처럼 지난 값이나 기준을 넣어 30자 안팎으로. 자료에 없는 숫자는 지어내지 않는다.
- 내 가설이 있으면 그걸 확인할 숫자를 먼저 고른다.
- 쉬운 한국어. JSON만: {"watch": [{"name": "HBM 매출", "why": "지난번 10억 달러 돌파, 더 늘었나"}]}"""


@dataclass
class Prep:
    ticker: str
    name: str
    market: str
    day: date
    period: str
    hour: str | None = None
    est: dict = field(default_factory=dict)  # rev, op, eps
    last_period: str | None = None
    last: dict = field(default_factory=dict)  # rev_pct, op_pct, eps_pct, px
    watch: list[tuple[str, str]] = field(default_factory=list)
    held: tuple | None = None  # db.earnings_eve의 (이름, 시장, 설명, 평단 대비 %, 비중 %, 손절, 익절, 지난 서프라이즈)
    studying: bool = False
    bet: bool = False


def _pct(v: float | None) -> str:
    return "" if v is None else f"{'+' if v >= 0 else '−'}{abs(v):.0f}%"


def surprise(actual: float | None, est: float | None) -> float | None:
    if actual is None or not est:
        return None
    pct = round((actual / est - 1) * 100, 2)
    return -pct if est < 0 else pct


def message(p: Prep, today: date) -> str:
    left = (p.day - today).days
    when = f"{p.day.month}/{p.day.day}({WEEK[p.day.weekday()]})" + (f" · {HOUR[p.hour]}" if p.hour in HOUR else "")
    lines = [f"📖 실적 예습 · {p.name}", f"🗓️ {when} · {'내일' if left == 1 else f'{left}일 뒤'}", ""]
    money = lambda v: earnings.money(v, p.market)
    est = []
    if p.est.get("rev") is not None:
        est.append(f"매출 {money(p.est['rev'])}")
    if p.est.get("op") is not None:
        est.append(f"영업이익 {money(p.est['op'])}")
    if p.est.get("eps") is not None:
        est.append(f"EPS {'$' if p.market == 'US' else ''}{p.est['eps']:,.2f}{'' if p.market == 'US' else '원'}")
    lines.append("시장 예상: " + (" · ".join(est) if est else "아직 못 구했어요"))
    if p.last_period and p.last:
        parts = [f"{label} 예상보다 {_pct(p.last[k])}" for k, label in (("rev", "매출"), ("op", "영업이익"), ("eps", "EPS"))
                 if p.last.get(k) is not None]
        text = ", ".join(parts)
        if p.last.get("px") is not None:
            text += (" → " if text else "") + f"다음 날 주가 {_pct(p.last['px']) if abs(p.last['px']) >= 0.5 else '거의 그대로'}"
        if text:
            lines.append(f"지난번({bets.quarter_word(p.last_period)}): {text}")
    if p.watch:
        lines += ["", f"이번에 볼 숫자 {len(p.watch[:3])}개"]
        lines += [f"{i}. {n}" + (f" — {w}" if w else "") for i, (n, w) in enumerate(p.watch[:3], 1)]
    if p.held:
        _, market, _, pnl, weight, stop, target, _ = p.held
        mine = f"내 상황: 평단 대비 {briefing.dot(pnl)} {pnl:+.1f}%"
        if weight is not None:
            mine += f" · 내 돈의 {weight:.0f}%"
        lines += ["", mine,
                  f"🛑 손절 {briefing._price(market, stop) if stop else '없음'} · 🎯 익절 {briefing._price(market, target) if target else '없음'}"]
    if p.studying:
        lines += ["",
                  "🎯 실적 예측 내기: " + ("적어 둔 예측을 한 번 더 볼까요? 발표 전까지 고칠 수 있어요" if p.bet else "아직 안 적었어요. 미리 적어 볼까요?"),
                  "앱 › 기업 공부 › 가설 탭"]
    return "\n".join(x for i, x in enumerate(lines) if not (x == "" and i > 0 and lines[i - 1] == ""))


def parse_watch(text: str) -> list[tuple[str, str]]:
    out = []
    try:
        d = _json(text)
    except ValueError:
        return []
    for x in d.get("watch") or []:
        if isinstance(x, dict) and _s(x.get("name"), 40):
            out.append((_s(x.get("name"), 40), _s(x.get("why"), 80)))
    return out[:3]


# ---------------------------------------------------------------- DB

def due(conn: psycopg.Connection, today: date) -> list[tuple[str, str, str, date, bool]]:
    """3일 안에 실적을 내는 보유·공부 종목: (티커, 이름, 시장, 발표일, 공부 노트 있음)"""
    return [(t, n, m, d, bool(s)) for t, n, m, d, s in conn.execute(
        """SELECT c.ticker, COALESCE(max(h.name), max(n.name)), COALESCE(max(h.market), max(n.market)), c.day, bool_or(n.ticker IS NOT NULL)
           FROM calendar_events c
           LEFT JOIN held_all h ON h.ticker = c.ticker
           LEFT JOIN study_notes n ON n.ticker = c.ticker AND n.status <> '탈락'
           WHERE c.kind = 'earnings' AND c.day > %s AND c.day <= %s AND (h.ticker IS NOT NULL OR n.ticker IS NOT NULL)
           GROUP BY c.ticker, c.day ORDER BY c.day, c.ticker""",
        (today, today + timedelta(days=DAYS))).fetchall()]


def _f(v) -> float | None:
    return None if v is None else float(v)


def gather(conn: psycopg.Connection, ticker: str, name: str, market: str, day: date, studying: bool, today: date) -> Prep:
    reported = bets.reported_periods(conn, ticker)
    period = bets.target_period(reported, today)
    p = Prep(ticker, name, market, day, period, studying=studying)
    row = conn.execute("SELECT revenue_estimate, op_estimate, eps_estimate, hour FROM earnings_estimates WHERE ticker = %s AND period = %s",
                       (ticker, period)).fetchone()
    if row:
        p.est = {"rev": _f(row[0]), "op": _f(row[1]) if market == "KR" else None, "eps": _f(row[2]) if market == "US" else None}
        p.hour = row[3]
    if reported:
        lp = max(reported)
        p.last_period = lp
        r = conn.execute(
            """SELECT revenue_actual, revenue_estimate, op_estimate, eps_actual, eps_estimate FROM earnings_estimates
               WHERE ticker = %s AND period = %s""", (ticker, lp)).fetchone()
        rep = conn.execute("SELECT data FROM earnings_reports WHERE ticker = %s AND period = %s ORDER BY reported_on LIMIT 1",
                           (ticker, lp)).fetchone()
        lines = ((rep[0] if rep else None) or {}).get("lines") or {}
        cur = lambda k: _f((lines.get(k) or {}).get("cur"))
        if r:
            p.last = {"rev": surprise(_f(r[0]) if r[0] is not None else cur("revenue"), _f(r[1])),
                      "op": surprise(cur("operating_income"), _f(r[2])) if market == "KR" else None,
                      "eps": surprise(_f(r[3]), _f(r[4])) if market == "US" else None}
        first, hour = bets.first_day(conn, ticker, lp)
        if first:
            p.last["px"] = bets.reaction(bets.closes(conn, ticker, first - timedelta(days=15)), first, hour)
    held = dict(db.earnings_eve(conn, day))
    p.held = held.get(ticker)
    p.bet = conn.execute("SELECT 1 FROM earnings_bets WHERE ticker = %s AND period = %s", (ticker, period)).fetchone() is not None
    return p


def prompt(conn: psycopg.Connection, p: Prep) -> str:
    lines = [f"회사: {p.name} ({'미국' if p.market == 'US' else '한국'})", f"이번 발표: {bets.quarter_word(p.period)}, {p.day:%Y-%m-%d}"]
    rep = conn.execute("SELECT period, ai FROM earnings_reports WHERE ticker = %s AND ai <> '' ORDER BY reported_on DESC LIMIT 2",
                       (p.ticker,)).fetchall()
    for period, ai in rep:
        lines.append(f"지난 실적 요약({bets.quarter_word(period)}): {_s(ai, 500)}")
    theses = [t for (t,) in conn.execute(
        "SELECT title FROM study_theses WHERE ticker = %s AND status IN ('watch', 'ok', 'bad') ORDER BY id LIMIT 6", (p.ticker,))]
    if theses:
        lines += ["내 가설:"] + [f"- {t}" for t in theses]
    news = [t for (t,) in conn.execute(
        """SELECT COALESCE(title_ko, title) FROM stock_news WHERE ticker = %s AND published_at > now() - interval '30 days'
           ORDER BY published_at DESC LIMIT 12""", (p.ticker,))]
    if news:
        lines += ["최근 뉴스 제목:"] + [f"- {_s(t, 140)}" for t in news]
    return "\n".join(lines)


def build(conn: psycopg.Connection, row: tuple, today: date, ask=None, key=None, model=None, http: httpx.Client | None = None) -> str:
    ticker, name, market, day, studying = row
    p = gather(conn, ticker, name, market, day, studying, today)
    if ask:
        try:
            p.watch = parse_watch(ask(SYSTEM, prompt(conn, p), key, model, http, 1024))
        except Exception as e:
            log.warning("%s 실적 예습 AI 실패: %s", name, e)
    return message(p, today)
