from datetime import date

from app.db import us_settle_day


def test_us_sell_money_arrives_two_korean_days_later():
    assert us_settle_day(date(2026, 12, 21)) == date(2026, 12, 23)  # 월 → 수
    assert us_settle_day(date(2026, 12, 18)) == date(2026, 12, 22)  # 금 → 화
    assert us_settle_day(date(2026, 12, 17)) == date(2026, 12, 19)  # 목 → 토


def test_settle_skips_us_holidays():
    # 12/24(목) 판 돈: 12/25 크리스마스 휴장 → 미국 결제 12/28(월) → 한국 12/29
    assert us_settle_day(date(2026, 12, 24)) == date(2026, 12, 29)
    # 12/31(목) 판 돈: 1/1 새해 휴장 → 1/4(월) → 한국 1/5
    assert us_settle_day(date(2026, 12, 31)) == date(2027, 1, 5)
