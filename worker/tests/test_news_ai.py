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
    p = news_ai.prompt("엔비디아", [{"title": "A", "source": "Yahoo", "summary": "s", "body": ""}, {"title": "B", "source": "CNBC", "summary": "", "body": "본문"}])
    assert "[1] A (Yahoo)\n    s" in p and "[2] B (CNBC)\n    본문" in p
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


def test_summarize_stops_for_an_hour_on_quota(monkeypatch):
    from datetime import datetime, timedelta, timezone

    class Conn:
        def execute(self, sql, params=()):
            return type("R", (), {"fetchall": lambda self: [], "fetchone": lambda self: None})()

    asked = []

    def ask(*a):
        asked.append(1)
        raise RuntimeError("gemini-flash-latest 429, gemini-pro-latest 429")

    now = datetime(2026, 12, 23, 15, tzinfo=timezone.utc)
    monkeypatch.setattr(news_ai, "pick_tickers", lambda conn, now: ["IONQ", "UBER", "INTC"])
    monkeypatch.setattr(news_ai, "_busy_until", None)
    news_ai._failed.clear()
    assert news_ai.summarize(Conn(), None, ask, "k", "m", now) == 0
    assert len(asked) == 1  # 첫 종목에서 한도를 보고 멈춰요
    assert news_ai.summarize(Conn(), None, ask, "k", "m", now + timedelta(minutes=30)) == 0
    assert len(asked) == 1  # 한 시간 안에는 묻지 않아요
    news_ai.summarize(Conn(), None, ask, "k", "m", now + timedelta(minutes=61))
    assert len(asked) == 2
    news_ai._failed.clear()
