from datetime import date

from app import grade, thesis


def test_parse():
    text = '{"grades":[{"thesis":1,"verdict":"right","evidence":["영업이익률 32.4% (기준 30%)"]},{"thesis":2,"verdict":"maybe"},{"thesis":9,"verdict":"right"},{"thesis":"x"}]}'
    got = grade.parse(text, {1, 2})
    assert got[1] == {"verdict": "right", "evidence": ["영업이익률 32.4% (기준 30%)"]}
    assert got[2]["verdict"] == "wait" and got[2]["evidence"]
    assert 9 not in got
    assert grade.parse("모르겠어요", {1}) == {}


def test_metric_grade():
    q = {"2026Q3": {"revenue": 100.0, "operating_income": 32.4}}
    g = grade.metric_grade("opm", ">=", 30, q, "2026Q3", thesis.metric_value, thesis.metric_line)
    assert g["verdict"] == "right"
    assert g["evidence"] == ["26년 3분기 영업이익률 32.4% (기준 30% 이상)"]
    assert grade.metric_grade("opm", ">=", 35, q, "2026Q3", thesis.metric_value, thesis.metric_line)["verdict"] == "wrong"
    assert grade.metric_grade("opm", ">=", 35, q, "2026Q4", thesis.metric_value, thesis.metric_line)["verdict"] == "wait"


def test_facts():
    q = {"2026Q3": {"revenue": 2.0e13, "operating_income": 6.0e12}, "2025Q3": {"revenue": 1.6e13, "operating_income": 4.0e12}}
    lines = grade.facts("2026Q3", "KR", q, (1.9e13, 6.5e12, None, None), "HBM 호조", ["[뉴스] 하이닉스 사상 최대"], thesis.prev_year)
    joined = "\n".join(lines)
    assert "매출 20.0조 (1년 전 대비 +25%)" in joined
    assert "영업이익률 30.0%" in joined
    assert "시장 예상 매출 19.0조 → 실제 +5.3%" in joined
    assert "시장 예상 영업이익 6.5조 → 실제 -7.7%" in joined
    assert "실적 요약: HBM 호조" in joined and "하이닉스 사상 최대" in joined


def test_prompt_and_text():
    p = grade.prompt("SK하이닉스", [(3, "중국 매출 회복", "", date(2027, 6, 30))], ["이번 실적: 26년 3분기"], date(2026, 12, 17))
    assert "- 3. 중국 매출 회복 (기한: 2027-06-30)" in p
    t = grade.text("SK하이닉스", "2026Q3", [
        {"thesis": 2, "title": "설비투자 줄어든다", "verdict": "wrong", "evidence": ["설비투자 1년 전보다 +18%"]},
        {"thesis": 3, "title": "중국 매출 회복", "verdict": "wait", "evidence": ["지역별 매출이 없어요"]},
        {"thesis": 1, "title": "영업이익률 30%", "verdict": "right", "evidence": ["영업이익률 32.4%", "둘째", "셋째"]},
    ])
    lines = t.split("\n")
    assert lines[0] == "📒 SK하이닉스 26년 3분기 실적 · 가설 채점"
    assert lines[1] == "✅ 맞음 — 영업이익률 30%"
    assert "셋째" not in t
    assert t.index("❌ 틀림") < t.index("⏳ 아직")
