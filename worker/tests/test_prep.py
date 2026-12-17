from datetime import date

from app import prep


def test_surprise():
    assert prep.surprise(110, 100) == 10
    assert prep.surprise(-50, -100) == 50  # 적자 예상보다 덜 나쁨 = 좋음
    assert prep.surprise(None, 100) is None
    assert prep.surprise(100, 0) is None


def test_parse_watch():
    text = '```json\n{"watch": [{"name": "HBM 매출", "why": "지난번 10억 달러, 더 늘었나"}, {"name": "매출총이익률"}, {"why": "이름 없음"}, {"name": "가이던스", "why": "x"}, {"name": "넷째"}]}\n```'
    assert prep.parse_watch(text) == [("HBM 매출", "지난번 10억 달러, 더 늘었나"), ("매출총이익률", ""), ("가이던스", "x")]
    assert prep.parse_watch("모르겠어요") == []


def test_message_us_held_and_studying():
    p = prep.Prep("MU", "마이크론", "US", date(2026, 12, 19), "2026Q4", hour="amc",
                  est={"rev": 8.7e9, "op": None, "eps": 1.92}, last_period="2026Q3",
                  last={"rev": 3.2, "op": None, "eps": 8.4, "px": -5.2},
                  watch=[("HBM 매출", "지난번 10억 달러, 더 늘었나"), ("매출총이익률", "38.4%, 40% 넘나"), ("다음 분기 안내", "")],
                  held=("마이크론", "US", "", 12.4, 18.0, 96.0, None, 8.4), studying=True, bet=False)
    text = prep.message(p, date(2026, 12, 16))
    assert text.startswith("📖 실적 예습 · 마이크론\n🗓️ 12/19(토) · 장 끝난 뒤 · 3일 뒤")
    assert "시장 예상: 매출 $8.7B · EPS $1.92" in text
    assert "지난번(26년 3분기): 매출 예상보다 +3%, EPS 예상보다 +8% → 다음 날 주가 −5%" in text
    assert "1. HBM 매출 — 지난번 10억 달러, 더 늘었나" in text
    assert "3. 다음 분기 안내" in text
    assert "평단 대비" in text and "+12.4% · 내 돈의 18%" in text
    assert "🛑 손절 $96" in text and "🎯 익절 없음" in text
    assert "아직 안 적었어요" in text
    assert "\n\n\n" not in text


def test_message_kr_minimal():
    p = prep.Prep("000660", "SK하이닉스", "KR", date(2027, 1, 28), "2026Q4", est={"rev": 2.1e13, "op": 8.5e12, "eps": None})
    text = prep.message(p, date(2027, 1, 27))
    assert "내일" in text
    assert "시장 예상: 매출 21.0조 · 영업이익 8.5조" in text
    assert "지난번" not in text and "볼 숫자" not in text and "내 상황" not in text and "예측 내기" not in text
    none = prep.message(prep.Prep("X", "엑스", "KR", date(2027, 1, 28), "2026Q4"), date(2027, 1, 26))
    assert "시장 예상: 아직 못 구했어요" in none
