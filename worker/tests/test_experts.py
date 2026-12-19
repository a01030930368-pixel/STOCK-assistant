import json
from datetime import date

import httpx

from app import experts

TODAY = date(2026, 12, 19)


def test_side_reads_korean_and_english_opinions():
    assert experts.side("매수") == "buy"
    assert experts.side("Strong Buy") == "buy"
    assert experts.side("Outperform") == "buy"
    assert experts.side("중립") == "hold"
    assert experts.side("Trading Buy") == "hold"
    assert experts.side("Market Perform") == "hold"
    assert experts.side("Underperform") == "sell"
    assert experts.side("") is None


def test_day_of_formats():
    assert experts.day_of("2026.12.18") == "2026-12-18"
    assert experts.day_of("20261218") == "2026-12-18"
    assert experts.day_of("2026-12-18T09:00:00") == "2026-12-18"
    assert experts.day_of(1766016000) == "2025-12-18"


def test_counts_use_latest_report_per_firm_and_skip_old():
    reports = [
        {"day": "2026-12-18", "firm": "NH", "opinion": "매수"},
        {"day": "2026-11-01", "firm": "NH", "opinion": "중립"},  # 같은 증권사의 예전 의견은 빼요
        {"day": "2026-12-10", "firm": "KB", "opinion": "중립"},
        {"day": "2026-01-02", "firm": "삼성", "opinion": "매도"},  # 너무 오래됨
    ]
    assert experts.counts_from_reports(reports, TODAY) == {"buy": 1, "hold": 1, "sell": 0}


def naver_handler(req: httpx.Request) -> httpx.Response:
    path = req.url.path
    if path.endswith("/integration"):
        return httpx.Response(200, json={"itemCode": "005930", "consensusInfo": {"priceTargetMean": "130,000", "recommMean": "4.05", "createDate": "2026.12.18"}})
    if "/research/stock/" in path:
        return httpx.Response(200, json={"researches": [
            {"researchId": 101, "title": "HBM 회복이 시작됐다", "brokerName": "NH투자증권", "writeDate": "2026.12.18", "opinion": "매수", "goalPrice": "140,000"},
            {"researchId": 102, "title": "메모리 가격 반등은 아직", "brokerName": "KB증권", "writeDate": "2026.12.10"},
        ]})
    if path.endswith("/research/company/102"):
        return httpx.Response(200, json={"result": {"itemCode": "005930", "opinion": "중립", "goalPrice": 110000}})
    return httpx.Response(404)


def test_naver_views_combines_consensus_list_and_detail():
    data = experts.naver_views("005930", httpx.Client(transport=httpx.MockTransport(naver_handler)), TODAY)
    assert data["rating"] == "매수"
    assert data["target"] == {"mean": 130000.0, "high": 140000.0, "low": 110000.0, "n": 2}
    assert data["counts"] == {"buy": 1, "hold": 1, "sell": 0}
    assert [r["firm"] for r in data["reports"]] == ["NH투자증권", "KB증권"]
    assert data["reports"][1]["opinion"] == "중립"
    assert data["reports"][0]["url"] == "https://m.stock.naver.com/research/company/101"


def test_naver_detail_of_another_stock_is_ignored():
    def handler(req):
        if req.url.path.endswith("/research/company/102"):
            return httpx.Response(200, json={"itemCode": "000660", "opinion": "매도", "goalPrice": 1})
        return naver_handler(req)
    data = experts.naver_views("005930", httpx.Client(transport=httpx.MockTransport(handler)), TODAY)
    assert data["reports"][1]["opinion"] is None


YAHOO = {"quoteSummary": {"result": [{
    "financialData": {"targetMeanPrice": {"raw": 210.5}, "targetHighPrice": {"raw": 260}, "targetLowPrice": {"raw": 150},
                      "numberOfAnalystOpinions": {"raw": 41}, "recommendationKey": "buy"},
    "recommendationTrend": {"trend": [{"period": "-1m", "strongBuy": 1, "buy": 1, "hold": 1, "sell": 0, "strongSell": 0},
                                      {"period": "0m", "strongBuy": 10, "buy": 20, "hold": 6, "sell": 1, "strongSell": 0}]},
    "upgradeDowngradeHistory": {"history": [
        {"epochGradeDate": 1766016000 + 365 * 86400, "firm": "Morgan Stanley", "toGrade": "Overweight", "fromGrade": "Equal-Weight",
         "action": "up", "currentPriceTarget": 250, "priorPriceTarget": 200},
        {"epochGradeDate": 1600000000, "firm": "Old", "toGrade": "Buy", "fromGrade": "Buy", "action": "main"},
    ]},
}]}}


def test_yahoo_parse():
    out = experts.yahoo_parse(YAHOO, TODAY)
    assert out["target"] == {"mean": 210.5, "high": 260.0, "low": 150.0, "n": 41}
    assert out["rating"] == "매수"
    assert out["counts"] == {"buy": 30, "hold": 6, "sell": 1}
    assert len(out["reports"]) == 1
    r = out["reports"][0]
    assert r["firm"] == "Morgan Stanley" and r["action"] == "상향"
    assert r["title"] == "Equal-Weight → Overweight · 목표가 $200 → $250"


def test_finnhub_counts_take_latest_month():
    body = [{"period": "2026-11-01", "strongBuy": 1, "buy": 1, "hold": 1, "sell": 1, "strongSell": 1},
            {"period": "2026-12-01", "strongBuy": 12, "buy": 20, "hold": 8, "sell": 1, "strongSell": 0}]
    assert experts.finnhub_counts(body) == {"buy": 32, "hold": 8, "sell": 1}


def test_parse_ai_and_prompt():
    got = experts.parse_ai(json.dumps({"good": ["HBM 수요 회복 (NH, 12/18)", ""], "worry": "메모리 가격 반등 지연"}))
    assert got == {"good": ["HBM 수요 회복 (NH, 12/18)"], "worry": ["메모리 가격 반등 지연"]}
    data = experts.naver_views("005930", httpx.Client(transport=httpx.MockTransport(naver_handler)), TODAY)
    p = experts.prompt("삼성전자", data, ["삼성, HBM4 공급 계약"])
    assert "매수 1 · 중립 1 · 매도 0" in p and "NH투자증권: HBM 회복이 시작됐다" in p and "HBM4 공급 계약" in p


def test_signature_changes_only_with_material():
    a = {"counts": {"buy": 1}, "target": {"mean": 1}, "reports": [{"day": "d", "firm": "f", "title": "t"}], "at": "x"}
    b = {**a, "at": "y"}
    assert experts.signature(a) == experts.signature(b)
    assert experts.signature(a) != experts.signature({**a, "reports": []})
