from datetime import date

from app.db import us_settle_day


def test_us_sell_money_arrives_two_korean_days_later():
    assert us_settle_day(date(2026, 12, 21)) == date(2026, 12, 23)  # 월 → 수
    assert us_settle_day(date(2026, 12, 18)) == date(2026, 12, 22)  # 금 → 화
    assert us_settle_day(date(2026, 12, 17)) == date(2026, 12, 19)  # 목 → 토
