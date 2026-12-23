import httpx

from app import news_ai


def test_needs_resolve():
    assert news_ai.needs_resolve("https://finnhub.io/api/news?id=abc")
    assert not news_ai.needs_resolve("https://finance.yahoo.com/news/x.html")


def test_resolve_follows_redirects():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "finnhub.io":
            return httpx.Response(302, headers={"Location": "https://finance.yahoo.com/news/nvda-123.html"})
        return httpx.Response(200, text="<html></html>")
    http = httpx.Client(transport=httpx.MockTransport(handler))
    assert news_ai.resolve("https://finnhub.io/api/news?id=abc", http) == "https://finance.yahoo.com/news/nvda-123.html"


def test_article_text():
    page = """<html><script>var x = "<p>스크립트 안 문단은 빼요 아주 길게 길게 길게 길게 길게 길게</p>";</script>
    <nav><p>Home Markets News Videos Personal Finance Sign in to continue</p></nav>
    <p>Short</p>
    <p>Nvidia said on Tuesday it would pull forward shipments of its next-generation chips to the first quarter.</p>
    <p>The company also raised its data center outlook, citing strong demand from cloud providers &amp; startups.</p>
    <p>Nvidia said on Tuesday it would pull forward shipments of its next-generation chips to the first quarter.</p>
    </html>"""
    text = news_ai.article_text(page)
    assert text.startswith("Nvidia said on Tuesday")
    assert "cloud providers & startups" in text
    assert "스크립트" not in text and "Sign in" not in text and "Short" not in text
    assert text.count("Nvidia said") == 1
    assert len(news_ai.article_text(page, limit=50)) == 50


def test_fetch_body_skips_google_news():
    http = httpx.Client(transport=httpx.MockTransport(lambda r: (_ for _ in ()).throw(AssertionError("불리면 안 돼요"))))
    assert news_ai.fetch_body("https://news.google.com/rss/articles/abc", http) == ""


def test_prompt_and_parse():
    p = news_ai.prompt([("엔비디아", [{"title": "A", "source": "Yahoo", "summary": "s", "body": ""}, {"title": "B", "source": "CNBC", "summary": "", "body": "본문"}]),
                        ("인텔", [{"title": "C", "source": "WSJ", "summary": "", "body": ""}])])
    assert p == "회사: 엔비디아\n[1] A (Yahoo)\n    s\n[2] B (CNBC)\n    본문\n\n회사: 인텔\n[3] C (WSJ)"
    text = """```json
{"items":[{"n":1,"points":["블랙웰 후속 칩 출하를 1분기로 앞당김","데이터센터 가이던스 상향 언급","x","넷째"],"tone":"good","important":true,"why":"출하 앞당김","same":0},
{"n":2,"points":"한 줄","tone":"weird","important":"false","why":"무시","same":1},
{"n":3,"points":[],"tone":"bad","important":true,"same":3},
{"n":9,"points":["범위 밖"]}]}
```"""
    got = news_ai.parse(text, 3)
    assert got[1] == {"points": ["블랙웰 후속 칩 출하를 1분기로 앞당김", "데이터센터 가이던스 상향 언급", "x"], "tone": "good", "important": True, "why": "출하 앞당김", "same": 0}
    assert got[2] == {"points": ["한 줄"], "tone": "neutral", "important": False, "why": "", "same": 1}
    assert got[3]["same"] == 0  # 자기 자신이나 뒤 번호는 같은 사건으로 안 쳐요
    assert 9 not in got
    assert news_ai.parse("모르겠어요", 3) == {}


def test_pick_tickers_rests_failed_ones():
    from datetime import datetime, timedelta, timezone

    class Conn:
        def execute(self, sql, params):
            assert "holdings" in sql and "ASC NULLS FIRST" in sql
            return type("R", (), {"fetchall": lambda self: [("IONQ",), ("UBER",), ("INTC",)]})()

    now = datetime(2026, 12, 21, 13, tzinfo=timezone.utc)
    news_ai._failed.clear()
    news_ai._failed["IONQ"] = now - timedelta(minutes=30)
    news_ai._failed["UBER"] = now - timedelta(hours=3)
    assert news_ai.pick_tickers(Conn(), now, limit=2) == ["UBER", "INTC"]
    news_ai._failed.clear()


class _FakeNewsConn:
    """종목마다 새 기사 1개, 예전 기사 없음. UPDATE는 기록해 둬요."""
    def __init__(self):
        self.updates = []

    def execute(self, sql, params=()):
        rows, one = [], None
        if sql.lstrip().startswith("UPDATE"):
            self.updates.append(params)
        elif "SELECT name" in sql:
            one = (params[0].lower(),)
        elif "ai IS NULL" in sql:
            rows = [(f"https://x/{params[0]}", "", f"{params[0]} news", "Yahoo", "")]
        return type("R", (), {"fetchall": lambda self: rows, "fetchone": lambda self: one})()


def test_summarize_asks_once_for_all_tickers(monkeypatch):
    from datetime import datetime, timezone
    import json

    asked = []

    def ask(system, prompt, key, model, http, max_tokens):
        asked.append(prompt)
        return json.dumps({"items": [{"n": 1, "points": ["a"], "tone": "good", "important": True, "why": "실적", "same": 0},
                                     {"n": 2, "points": ["b"], "tone": "bad", "important": False, "why": "", "same": 1}]})

    monkeypatch.setattr(news_ai, "pick_tickers", lambda conn, now: ["IONQ", "UBER"])
    monkeypatch.setattr(news_ai, "fetch_body", lambda url, http: "")
    monkeypatch.setattr(news_ai, "_busy_until", None)
    conn = _FakeNewsConn()
    assert news_ai.summarize(conn, None, ask, "k", "m", datetime(2026, 12, 23, tzinfo=timezone.utc)) == 2
    assert len(asked) == 1 and "회사: ionq" in asked[0] and "회사: uber" in asked[0]
    by_ticker = {p[1]: p[0].obj for p in conn.updates}
    assert by_ticker["IONQ"]["important"] is True
    assert by_ticker["UBER"]["dup"] is None  # 다른 회사 기사와는 같은 사건으로 묶지 않아요


def test_summarize_stops_for_an_hour_on_quota(monkeypatch):
    from datetime import datetime, timedelta, timezone

    asked = []

    def ask(*a):
        asked.append(1)
        raise RuntimeError("gemini-flash-latest 429, gemini-pro-latest 429")

    now = datetime(2026, 12, 23, 15, tzinfo=timezone.utc)
    monkeypatch.setattr(news_ai, "pick_tickers", lambda conn, now: ["IONQ", "UBER", "INTC"])
    monkeypatch.setattr(news_ai, "fetch_body", lambda url, http: "")
    monkeypatch.setattr(news_ai, "_busy_until", None)
    news_ai._failed.clear()
    assert news_ai.summarize(_FakeNewsConn(), None, ask, "k", "m", now) == 0
    assert len(asked) == 1
    assert news_ai.summarize(_FakeNewsConn(), None, ask, "k", "m", now + timedelta(minutes=30)) == 0
    assert len(asked) == 1  # 한 시간 안에는 묻지 않아요
    news_ai.summarize(_FakeNewsConn(), None, ask, "k", "m", now + timedelta(minutes=61))
    assert len(asked) == 2
    news_ai._failed.clear()
