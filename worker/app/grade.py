"""실적 뒤 가설 자동 채점.

실적이 나와 '실적 날 점검'(study_reviews)이 생기면, 숫자가 들어온 뒤(또는 발표 3일 뒤) 가설마다 맞음·틀림·아직을 정해요.
- 숫자 가설(영업이익률 30% 이상 등): 그 분기 숫자로 바로 정해요.
- 글로 적은 가설: AI가 이번 실적 숫자·시장 예상·실적 요약·공시·뉴스를 보고 정해요. 숫자로 분명할 때만 맞음/틀림, 아니면 아직.
맞음·틀림은 바로 가설에 반영하고(사용자가 앱에서 고칠 수 있어요), 결과는 study_reviews.ai에 남기고 텔레그램으로 한 통 보내요.
"""
import logging
from datetime import date, datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import earnings
from .study import _json, _s

log = logging.getLogger("worker")

WAIT_DAYS = 3  # 숫자가 이만큼 안 들어오면 있는 자료로 채점해요
RETRY = timedelta(hours=1)
_fails: dict[str, int] = {}  # 점검별 AI 실패 횟수
VERDICTS = ("right", "wrong", "wait")
WORD = {"right": "맞음", "wrong": "틀림", "wait": "아직"}
ICON = {"right": "✅", "wrong": "❌", "wait": "⏳"}
OPEN = ("watch", "ok", "bad")

SYSTEM = """너는 한국 개인투자자의 기업 공부 '가설'을 이번 실적으로 채점하는 도우미야.
규칙:
- 가설마다 verdict를 하나 고른다: "right"(이번 실적 숫자로 맞았다고 분명히 말할 수 있음), "wrong"(분명히 틀림), "wait"(이번 자료로는 판단할 수 없음).
- 자료에 있는 숫자로 분명할 때만 right/wrong. 뉴스 제목·추측 하나로 정하지 않는다. 애매하면 wait.
- 가설에 기한이나 '올해', '내년' 같은 기간이 있고 아직 그때가 아니면, 방향이 맞아 보여도 wait로 두고 evidence에 지금까지 흐름을 적는다.
- evidence: 1~3줄, 줄마다 숫자와 기준을 넣은 짧은 해요체 문장(40자 안팎). wait면 무엇이 나와야 판단할 수 있는지 적는다. 자료에 없는 숫자는 지어내지 않는다.
- 사세요/파세요 같은 권유는 하지 않는다.
- 답은 JSON 하나만: {"grades":[{"thesis":가설번호,"verdict":"right|wrong|wait","evidence":["…"]}]}"""


def quarter_word(period: str) -> str:
    return f"{period[2:4]}년 {period[5:]}분기"


def parse(text: str, ids: set[int]) -> dict[int, dict]:
    try:
        d = _json(text)
    except ValueError:
        return {}
    out: dict[int, dict] = {}
    for x in d.get("grades") or []:
        if not isinstance(x, dict):
            continue
        try:
            tid = int(x.get("thesis"))
        except (TypeError, ValueError):
            continue
        if tid not in ids or tid in out:
            continue
        verdict = x.get("verdict") if x.get("verdict") in VERDICTS else "wait"
        ev = x.get("evidence")
        ev = [_s(e, 120) for e in (ev if isinstance(ev, list) else [ev]) if _s(e, 120)][:3]
        out[tid] = {"verdict": verdict, "evidence": ev or (["이번 자료로는 판단하기 어려워요"] if verdict == "wait" else [])}
    return out


def metric_grade(metric: str, op: str, target: float, q: dict, period: str, metric_value, metric_line) -> dict:
    value = metric_value(metric, q, period)
    if value is None:
        return {"verdict": "wait", "evidence": ["이 분기 숫자가 아직 없어요. 재무제표가 나오면 다시 봐요"]}
    ok = value >= target if op == ">=" else value <= target
    return {"verdict": "right" if ok else "wrong", "evidence": [metric_line(metric, period, value, op, target).replace(" ✓", "").replace(" ✗", "")]}


def facts(period: str, market: str, q: dict, est: tuple | None, report_ai: str, items: list[str], prev_year) -> list[str]:
    """AI에게 줄 이번 실적 자료 줄."""
    m = lambda v: earnings.money(v, market)
    cur, base = q.get(period, {}), q.get(prev_year(period), {})
    lines = [f"이번 실적: {quarter_word(period)}"]
    for item, label in (("revenue", "매출"), ("gross_profit", "매출총이익"), ("operating_income", "영업이익"), ("net_income", "순이익")):
        if cur.get(item) is not None:
            ch = earnings.change(cur[item], base.get(item))
            lines.append(f"- {label} {m(cur[item])}" + (f" (1년 전 대비 {ch.lstrip('🔴🔵')})" if ch else ""))
    rev = cur.get("revenue")
    if rev:
        for item, label in (("operating_income", "영업이익률"), ("gross_profit", "매출총이익률"), ("net_income", "순이익률")):
            if cur.get(item) is not None:
                lines.append(f"- {label} {cur[item] / rev * 100:.1f}%")
    if est:
        rev_est, op_est, eps_act, eps_est = est
        if rev_est and rev:
            lines.append(f"- 시장 예상 매출 {m(rev_est)} → 실제 {(rev / rev_est - 1) * 100:+.1f}%")
        if op_est and cur.get("operating_income") is not None:
            lines.append(f"- 시장 예상 영업이익 {m(op_est)} → 실제 {(cur['operating_income'] / op_est - 1) * 100:+.1f}%")
        if eps_est and eps_act is not None:
            lines.append(f"- EPS 예상 {eps_est:g} → 실제 {eps_act:g}")
    if report_ai:
        lines.append(f"실적 요약: {_s(report_ai, 600)}")
    if items:
        lines += ["실적 전후 공시·뉴스:"] + [f"- {_s(t, 160)}" for t in items[:12]]
    return lines


def prompt(name: str, theses: list[tuple], fact_lines: list[str], today: date) -> str:
    """theses: [(id, 제목, 확인 기준, 기한)]"""
    lines = [f"회사: {name}", f"오늘: {today:%Y-%m-%d}", "", *fact_lines, "", "가설:"]
    for tid, title, rule, due in theses:
        lines.append(f"- {tid}. {title}" + (f" (확인 기준: {rule})" if rule else "") + (f" (기한: {due:%Y-%m-%d})" if due else ""))
    return "\n".join(lines)


def text(name: str, period: str, grades: list[dict]) -> str:
    lines = [f"📒 {name} {quarter_word(period)} 실적 · 가설 채점"]
    order = {"right": 0, "wrong": 1, "wait": 2}
    for g in sorted(grades, key=lambda g: order[g["verdict"]]):
        lines.append(f"{ICON[g['verdict']]} {WORD[g['verdict']]} — {g['title']}")
        lines += [f"   {e}" for e in g["evidence"][:2]]
    lines += ["", "맞음·틀림은 가설에 바로 반영했어요. 다르면 앱 › 기업 공부 › 가설 탭에서 고쳐 주세요."]
    return "\n".join(lines)


# ---------------------------------------------------------------- DB

def pending(conn: psycopg.Connection) -> list[tuple]:
    """(점검 id, 종목, 분기, 발표일, 이름, 시장, 숫자 없이 채점했었는지)
    숫자 없이(3일 기다려도 안 들어와서) 채점한 점검은 45일 안에 숫자가 들어오면 한 번 더 채점해요."""
    return conn.execute(
        """SELECT r.id, r.ticker, r.period, r.day, n.name, n.market, r.ai IS NOT NULL FROM study_reviews r JOIN study_notes n ON n.ticker = r.ticker
           WHERE r.done_at IS NULL AND (r.ai IS NULL OR (COALESCE((r.ai->>'no_numbers')::boolean, false) AND r.day > CURRENT_DATE - 45))
           ORDER BY r.day""").fetchall()


def run(conn: psycopg.Connection, today: date, numbers_of, ask, key, model, http, queue, tried: dict, now: datetime,
        metric_value, metric_line, prev_year) -> int:
    """한 회차에 한 점검만 AI에게 물어요(무료 한도). queue(key, text)는 텔레그램 대기열."""
    done = 0
    for rid, ticker, period, day, name, market, again in pending(conn):
        if done >= 1:
            break
        q = numbers_of(ticker)
        has_numbers = any(q.get(period, {}).get(k) is not None for k in ("revenue", "operating_income"))
        if not has_numbers and (again or today < day + timedelta(days=WAIT_DAYS)):
            continue
        # 실패할수록 1·2·4…시간(최대 하루) 더 기다려요(무료 한도를 계속 쓰지 않게)
        if tried.get(rid) and now - tried[rid] < min(RETRY * 2 ** _fails.get(rid, 0), timedelta(hours=24)):
            continue
        theses = conn.execute(
            """SELECT id, title, rule, due_on, metric, op, target, status FROM study_theses
               WHERE ticker = %s AND status = ANY(%s) ORDER BY id""", (ticker, list(OPEN))).fetchall()
        grades: dict[int, dict] = {}
        for tid, _, _, _, metric, op, target, _ in theses:
            if metric and op and target is not None:
                grades[tid] = metric_grade(metric, op, float(target), q, period, metric_value, metric_line)
        words = [(tid, title, rule, due) for tid, title, rule, due, metric, *_ in theses if tid not in grades]
        if words:
            tried[rid] = now
            est = conn.execute("SELECT revenue_estimate, op_estimate, eps_actual, eps_estimate FROM earnings_estimates WHERE ticker = %s AND period = %s",
                               (ticker, period)).fetchone()
            est = tuple(None if v is None else float(v) for v in est) if est else None
            rep = conn.execute("SELECT ai FROM earnings_reports WHERE ticker = %s AND period = %s ORDER BY reported_on LIMIT 1", (ticker, period)).fetchone()
            since = day - timedelta(days=2)
            items = [f"[공시] {t}" for (t,) in conn.execute(
                "SELECT title FROM stock_disclosures WHERE ticker = %s AND day >= %s ORDER BY day DESC LIMIT 6", (ticker, since))]
            items += [f"[뉴스] {t}" for (t,) in conn.execute(
                """SELECT COALESCE(title_ko, title) FROM stock_news WHERE ticker = %s AND published_at >= %s
                   ORDER BY published_at DESC LIMIT 8""", (ticker, since))]
            fact_lines = facts(period, market, q, est, rep[0] if rep else "", items, prev_year)
            try:
                got = parse(ask(SYSTEM, prompt(name, words, fact_lines, today), key, model, http, 2048), {w[0] for w in words})
            except Exception as e:
                _fails[rid] = _fails.get(rid, 0) + 1
                log.warning("%s 가설 채점 실패, 나중에 다시 해요(%d번째): %s", name, _fails[rid], e)
                continue
            _fails.pop(rid, None)
            for tid, *_ in words:
                grades[tid] = got.get(tid) or {"verdict": "wait", "evidence": ["이번 자료로는 판단하기 어려워요"]}
        out = []
        for tid, title, _, _, _, _, _, status in theses:
            g = grades[tid]
            out.append({"thesis": tid, "title": title, "prev": status, **g})
            if g["verdict"] in ("right", "wrong"):
                conn.execute("UPDATE study_theses SET status = %s, decided_at = now(), updated_at = now() WHERE id = %s AND status = ANY(%s)",
                             (g["verdict"], tid, list(OPEN)))
        conn.execute("UPDATE study_reviews SET ai = %s WHERE id = %s",
                     (Jsonb({"at": datetime.now(timezone.utc).isoformat(), "grades": out, "no_numbers": not has_numbers}), rid))
        if out:
            queue(f"thesis-grade:{rid}" + (":numbers" if again else ""), text(name, period, out))
        log.info("%s %s 가설 %d개를 채점했어요", name, period, len(out))
        done += 1
    return done
