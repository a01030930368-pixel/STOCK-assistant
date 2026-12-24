"""워커(PC)가 꺼져 있어 총자산 기록이 빠진 날을 가격 기록으로 채워요.

빠진 날 D의 추정값 = 바로 앞 기록 날 A의 총액 + (D의 보유 평가 − A의 보유 평가) − (A 뒤 D까지 산 돈 − 판 돈).
보유 평가는 그날 들고 있던 수량(지금 보유에서 그 뒤 체결을 되돌린 값) × 종가예요.
국내는 그날까지의 종가, 미국은 전날(뉴욕)까지의 종가를 쓰고 그날 환율로 원화로 바꿔요.
예수금은 그 사이 체결과 입출금(cash_flows)만큼 바뀌고, 수수료는 없었다고 봐요. 종가가 없는 종목이 있으면 그날은 채우지 않아요."""
from bisect import bisect_right
from datetime import date, timedelta

LOOKBACK_DAYS = 60
MAX_GAP_DAYS = 21  # 이보다 긴 공백은 추정이 너무 부정확해서 채우지 않아요


def _last(series: list[tuple[date, float]], day: date) -> float | None:
    """day 이하 마지막 값"""
    i = bisect_right([d for d, _ in series], day)
    return series[i - 1][1] if i else None


def quantities(held, fills, day: date) -> dict[tuple[str, str], float]:
    """그날 장 마감 뒤 수량: 지금 보유에서 day 뒤의 체결을 되돌려요."""
    q: dict[str, float] = {}
    market: dict[str, str] = {}
    for t, m, n in held:
        q[t] = q.get(t, 0.0) + n
        market[t] = m
    for d, t, side, n, *_ in fills:
        if d > day:
            q[t] = q.get(t, 0.0) + (-n if side == "buy" else n)
    return {(t, market.get(t, "US" if t.isalpha() else "KR")): n for t, n in q.items() if n > 1e-9}


def value(held, fills, closes, fx, now_fx: float, day: date) -> float | None:
    total = 0.0
    rate = _last(fx, day) or now_fx
    for (t, m), n in quantities(held, fills, day).items():
        series = closes.get(t) or []
        price = _last(series, day - timedelta(days=1) if m == "US" else day)
        if price is None:
            return None
        total += n * price * (rate if m == "US" else 1)
    return total


def cash_flow(fills, fx, now_fx: float, start: date, end: date) -> float:
    """start 뒤 end까지 체결로 예수금이 바뀐 만큼(원). 사면 줄고 팔면 늘어요."""
    out = 0.0
    for d, _, side, n, price, market in fills:
        if start < d <= end:
            amount = n * price * ((_last(fx, d) or now_fx) if market == "US" else 1)
            out += -amount if side == "buy" else amount
    return out


def estimate(history, held, fills, closes, fx, now_fx: float, flows=()) -> list[tuple[date, float]]:
    """빠진 날마다 (날, 추정 총액). flows = [(날, 원)] 입금(+)·출금(−)."""
    real = [(d, t) for d, t, est in history if not est]  # 추정한 날은 기준으로 쓰지 않고 다시 계산해요
    out = []
    for (a, total_a), (b, _) in zip(real, real[1:]):
        gap = (b - a).days
        if gap <= 1 or gap > MAX_GAP_DAYS:
            continue
        base = value(held, fills, closes, fx, now_fx, a)
        if base is None:
            continue
        for i in range(1, gap):
            d = a + timedelta(days=i)
            v = value(held, fills, closes, fx, now_fx, d)
            if v is not None:
                moved = sum(amount for day, amount in flows if a < day <= d)
                out.append((d, total_a + v - base + cash_flow(fills, fx, now_fx, a, d) + moved))
    return out


def fill(conn, today: date) -> int:
    from . import db
    history, held, fills, closes, fx, now_fx = db.asset_gap_inputs(conn, today - timedelta(days=LOOKBACK_DAYS))
    rows = estimate(history, held, fills, closes, fx, now_fx, db.cash_flow_days(conn, today - timedelta(days=LOOKBACK_DAYS)))
    if rows:
        db.save_estimated_assets(conn, rows)
    return len(rows)
