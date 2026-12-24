from datetime import date

from app import asset_fill

D = date


def test_fills_missing_days_from_price_moves():
    # 11일(목) 기록 후 PC가 꺼졌다가 15일(월)에 다시 기록. 국내 10주, 미국 2주.
    history = [(D(2026, 12, 11), 1_000_000.0, False), (D(2026, 12, 15), 990_000.0, False)]
    held = [("005930", "KR", 10.0), ("IONQ", "US", 2.0)]
    closes = {
        "005930": [(D(2026, 12, 11), 50_000.0), (D(2026, 12, 12), 51_000.0), (D(2026, 12, 15), 49_000.0)],
        # 뉴욕 날짜: 10일 종가가 한국 11일에, 11일 종가가 한국 12일에 보여요.
        "IONQ": [(D(2026, 12, 10), 30.0), (D(2026, 12, 11), 31.0), (D(2026, 12, 14), 29.0)],
    }
    fx = [(D(2026, 12, 11), 1400.0)]
    rows = dict(asset_fill.estimate(history, held, [], closes, fx, 1450.0))
    assert sorted(rows) == [D(2026, 12, 12), D(2026, 12, 13), D(2026, 12, 14)]
    # 12일(금): 국내 +1,000×10, 미국 +1×2×1400
    assert rows[D(2026, 12, 12)] == 1_000_000 + 10_000 + 2_800
    # 13일(토): 12일과 같아요(장 없음)
    assert rows[D(2026, 12, 13)] == rows[D(2026, 12, 12)]
    assert rows[D(2026, 12, 14)] == rows[D(2026, 12, 12)]
    # 이미 추정해 둔 날이 있어도 실제 기록 사이로 다시 계산해요.
    again = dict(asset_fill.estimate(history[:1] + [(D(2026, 12, 12), 1.0, True)] + history[1:], held, [], closes, fx, 1450.0))
    assert again == rows


def test_undoes_trades_after_the_day_and_skips_long_or_unpriced_gaps():
    history = [(D(2026, 12, 1), 500_000.0, False), (D(2026, 12, 4), 500_000.0, False)]
    held = [("005930", "KR", 10.0)]
    fills = [(D(2026, 12, 3), "005930", "buy", 5.0, 118.0, "KR")]  # 3일에 5주를 118에 더 삼 → 2일엔 5주
    closes = {"005930": [(D(2026, 12, 1), 100.0), (D(2026, 12, 2), 110.0), (D(2026, 12, 3), 120.0)]}
    rows = dict(asset_fill.estimate(history, held, fills, closes, [], 1400.0))
    assert rows[D(2026, 12, 2)] == 500_000 + 5 * 10
    # 3일: 주식 평가는 늘지만 산 돈(5×118)만큼 예수금이 줄어요.
    assert rows[D(2026, 12, 3)] == 500_000 + 10 * 120 - 5 * 100 - 5 * 118
    assert asset_fill.estimate([(D(2026, 10, 1), 1.0, False), (D(2026, 11, 1), 1.0, False)], held, [], closes, [], 0) == []
    assert asset_fill.estimate(history, [("NEW", "KR", 1.0)], [], closes, [], 0) == []


def test_cash_flows_move_estimated_days():
    history = [(D(2026, 12, 1), 500_000.0, False), (D(2026, 12, 4), 400_000.0, False)]
    held = [("005930", "KR", 10.0)]
    closes = {"005930": [(D(2026, 12, 1), 100.0), (D(2026, 12, 2), 100.0), (D(2026, 12, 3), 100.0)]}
    rows = dict(asset_fill.estimate(history, held, [], closes, [], 1400.0, [(D(2026, 12, 2), -100_000.0)]))
    assert rows[D(2026, 12, 2)] == 400_000  # 2일에 10만 원 출금
    assert rows[D(2026, 12, 3)] == 400_000
