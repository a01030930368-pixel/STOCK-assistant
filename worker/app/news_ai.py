"""종목 뉴스 다듬기: 진짜 기사 주소 찾기, 한국어 3줄 요약, 중요 뉴스 고르기.

- Finnhub 뉴스 주소는 finnhub.io를 한 번 거치는 중간 주소라 구글 번역 창에서 열리지 않아요. 따라가서 진짜 주소(real_url)를 적어 둬요.
- 새 뉴스는 여러 종목을 한 번에 묶어 AI에게 보내요(무료 한도 아끼기): 기사마다 3줄 요약, 호재/악재/중립, 주가에 영향이 큰 '중요' 뉴스인지,
  앞 기사와 같은 사건인지. 기사 본문은 받을 수 있으면 앞부분만 같이 보내고, 못 받으면 제목·요약만 봐요.
- 결과는 stock_news.ai {points, tone, important, why, dup}. 화면 '중요' 탭은 important이면서 dup이 아닌 것만 보여 줘요.
"""
import html as htmllib
import ipaddress
import logging
import re
import socket
from datetime import datetime, timedelta, timezone

import httpx
import psycopg
from psycopg.types.json import Jsonb

from .study import _json, _s

log = logging.getLogger("worker")

BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
REDIRECTORS = ("finnhub.io/api/news",)
RECENT = timedelta(days=3)  # 이만큼 지난 기사는 요약하지 않아요
PER_TICKER = 4  # 한 종목에서 한 번에 보내는 새 기사 수
TICKERS_PER_RUN = 6  # 한 시간에 요약하는 종목 수. 여러 종목을 AI에게 한 번에 묶어 물어요(무료 한도: 하루 24번)
BODY_MAX = 600
TONES = ("good", "bad", "neutral")

SYSTEM = """너는 한국 개인투자자에게 종목 뉴스를 정리해 주는 도우미야.
기사는 회사별로 묶여 있고, 번호는 전체에서 이어진다. 각 기사는 그 묶음의 회사 기준으로 본다.
기사마다:
- points: 한국어 요약 1~3줄. 줄마다 25~45자, 숫자·회사명·날짜는 살린다. 기사에 없는 내용은 쓰지 않는다. 제목만 있으면 1줄만.
- tone: 이 회사 주가에 "good"(호재) / "bad"(악재) / "neutral".
- important: 이 회사 자체의 의미 있는 소식이면 true. 예: 실적·가이던스, 계약·수주·제휴, 신제품·기술 발표, M&A, 소송·규제,
  경영진 교체, 증권사 투자의견·목표가 변경, 대주주·내부자 대량 매매, 증자·자사주.
  여러 종목을 나열한 시황 기사, 홍보성 기사, 이유 없이 주가 등락만 전하는 기사, '살 만한 주식 n선' 같은 글은 false.
- why: important가 true면 이유를 4~10자로(예: "실적 발표", "대형 수주"), 아니면 "".
- same: 같은 회사 묶음 안의 앞 번호 기사와 같은 사건을 다룬 기사면 그 번호, 아니면 0.
사세요/파세요 같은 권유는 하지 않는다.
답은 JSON 하나만: {"items":[{"n":1,"points":["…"],"tone":"good|bad|neutral","important":true,"why":"…","same":0}]}"""


# ---------------------------------------------------------------- 주소

def needs_resolve(url: str) -> bool:
    return any(r in url for r in REDIRECTORS)


def public_url(url: str) -> bool:
    """공용 인터넷 주소만 열어요. 기사 주소가 집 안 주소(공유기·PC·Tailscale)로 넘어가면 따라가지 않아요."""
    try:
        u = httpx.URL(url)
        if u.scheme not in ("http", "https") or not u.host or u.host == "localhost":
            return False
        infos = socket.getaddrinfo(u.host, u.port or (443 if u.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except (OSError, ValueError, httpx.InvalidURL):
        return False
    return bool(infos) and all(ipaddress.ip_address(i[4][0].split("%")[0]).is_global for i in infos)


def get_public(url: str, http: httpx.Client, headers: dict, hops: int = 5, body: bool = True) -> httpx.Response:
    """다른 주소로 넘기면 한 번씩 공용 주소인지 보고 따라가요. body=False면 본문은 받지 않아요."""
    for _ in range(hops + 1):
        if not public_url(url):
            raise ValueError("집 안(내부) 주소는 열지 않아요")
        res = http.send(http.build_request("GET", url, headers=headers, timeout=10), stream=True, follow_redirects=False)
        try:
            if res.is_redirect and res.headers.get("location"):
                url = str(res.url.join(res.headers["location"]))
                continue
            if body:
                res.read()
            return res
        finally:
            res.close()
    raise ValueError("다른 주소로 너무 많이 넘겨요")


def resolve(url: str, http: httpx.Client) -> str:
    """중간 주소를 따라가 진짜 기사 주소를 돌려줘요. 본문은 받지 않아요."""
    return str(get_public(url, http, {"User-Agent": BROWSER_UA}, body=False).url)


# ---------------------------------------------------------------- 본문

_DROP = re.compile(r"<(script|style|noscript|svg|header|footer|nav|aside|form)\b.*?</\1>", re.S | re.I)
_P = re.compile(r"<p\b[^>]*>(.*?)</p>", re.S | re.I)
_TAG = re.compile(r"<[^>]+>")


def article_text(page: str, limit: int = BODY_MAX) -> str:
    """기사 HTML에서 문단(<p>) 글만 모아 앞부분을 돌려줘요. 짧은 문단(메뉴·저작권)은 빼요."""
    page = _DROP.sub(" ", page or "")
    out, size = [], 0
    for m in _P.finditer(page):
        t = re.sub(r"\s+", " ", htmllib.unescape(_TAG.sub(" ", m.group(1)))).strip()
        if len(t) < 40 or t in out:
            continue
        out.append(t)
        size += len(t)
        if size >= limit:
            break
    return " ".join(out)[:limit]


def fetch_body(url: str, http: httpx.Client) -> str:
    if "news.google.com" in url:
        return ""  # 구글 뉴스 주소는 화면(자바스크립트)으로만 넘어가요
    res = get_public(url, http, {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9,ko;q=0.8"})
    if res.status_code != 200 or "html" not in res.headers.get("content-type", "html"):
        return ""
    return article_text(res.text)


# ---------------------------------------------------------------- AI

def prompt(groups: list[tuple[str, list[dict]]]) -> str:
    """groups: [(회사 이름, [{title, source, summary, body}])]. 번호는 전체에서 이어져요."""
    lines: list[str] = []
    n = 0
    for name, items in groups:
        lines += ["", f"회사: {name}"] if lines else [f"회사: {name}"]
        for it in items:
            n += 1
            lines.append(f"[{n}] {it['title']} ({it['source']})")
            text = it.get("body") or it.get("summary") or ""
            if text:
                lines.append(f"    {_s(text, BODY_MAX)}")
    return "\n".join(lines)


def parse(text: str, count: int) -> dict[int, dict]:
    try:
        d = _json(text)
    except ValueError:
        return {}
    out: dict[int, dict] = {}
    for x in d.get("items") or []:
        if not isinstance(x, dict):
            continue
        try:
            n = int(x.get("n"))
        except (TypeError, ValueError):
            continue
        if not 1 <= n <= count or n in out:
            continue
        pts = x.get("points")
        pts = [_s(p, 90) for p in (pts if isinstance(pts, list) else [pts]) if _s(p, 90)][:3]
        try:
            same = int(x.get("same") or 0)
        except (TypeError, ValueError):
            same = 0
        important = x.get("important") is True or str(x.get("important")).lower() == "true"
        out[n] = {
            "points": pts,
            "tone": x.get("tone") if x.get("tone") in TONES else "neutral",
            "important": important,
            "why": _s(x.get("why"), 20) if important else "",
            "same": same if 0 < same < n else 0,
        }
    return out


# ---------------------------------------------------------------- 일

def resolve_urls(conn: psycopg.Connection, http: httpx.Client, limit: int = 30) -> int:
    rows = conn.execute(
        """SELECT ticker, url FROM stock_news WHERE real_url IS NULL AND url LIKE '%%finnhub.io/api/news%%'
           AND published_at > now() - interval '14 days' ORDER BY published_at DESC LIMIT %s""", (limit,)).fetchall()
    done = 0
    for ticker, url in rows:
        try:
            real = resolve(url, http)
        except Exception as e:
            log.info("뉴스 진짜 주소 찾기 실패(%s): %s", ticker, e)
            real = ""  # 다시 시도하지 않게 빈 값으로 둬요(화면은 원래 주소를 써요)
        conn.execute("UPDATE stock_news SET real_url = %s WHERE ticker = %s AND url = %s", (real, ticker, url))
        done += 1
    return done


FAIL_WAIT = timedelta(hours=2)  # 요약이 실패한 종목은 잠깐 쉬고 다른 종목 먼저
_failed: dict[str, datetime] = {}
BUSY_WAIT = timedelta(hours=1)  # Gemini가 429(사용 한도)면 남은 종목도 똑같이 실패하니 한 시간 쉬어요
_busy_until: datetime | None = None
MAX_TOKENS = 16384  # 생각하는 모델은 생각도 이 안에 들어가요. 모자라면 답이 잘려 통째로 실패해요
_batch = TICKERS_PER_RUN  # 답이 깨지면(잘림 등) 다음엔 종목 수를 반으로 줄여 물어요. 잘 되면 하나씩 다시 늘려요


def pick_tickers(conn: psycopg.Connection, now: datetime, limit: int = TICKERS_PER_RUN) -> list[str]:
    """요약할 종목 차례: 들고 있는 종목 먼저, 그 안에서는 가장 오래 요약 안 한 종목부터.
    예전엔 '가장 최근 기사' 순이라 국내 기사가 계속 쏟아지는 몇 종목만 매번 뽑히고 나머지는 차례가 안 왔어요."""
    rows = conn.execute(
        """SELECT n.ticker FROM stock_news n
           LEFT JOIN (SELECT ticker, max((ai->>'at')::timestamptz) AS last FROM stock_news
                      WHERE ai IS NOT NULL AND ai ? 'at' GROUP BY ticker) d ON d.ticker = n.ticker
           WHERE n.ai IS NULL AND n.published_at > %s
           GROUP BY n.ticker, d.last
           ORDER BY n.ticker IN (SELECT ticker FROM holdings UNION SELECT ticker FROM isa_holdings
                                 UNION SELECT ticker FROM positions WHERE status = 'open') DESC,
                    d.last ASC NULLS FIRST, max(n.published_at) DESC
           LIMIT %s""", (now - RECENT, limit * 4)).fetchall()
    out = [t for (t,) in rows if not (t in _failed and now - _failed[t] < FAIL_WAIT)]
    return out[:limit]


def summarize(conn: psycopg.Connection, http: httpx.Client, ask, key, model, now: datetime | None = None) -> int:
    """요약 안 된 최근 기사가 있는 종목부터 몇 종목만. 여러 종목의 새 기사를 AI에게 한 번에 묶어 물어요(한 시간에 한 번)."""
    global _busy_until, _batch
    if not ask:
        return 0
    now = now or datetime.now(timezone.utc)
    if _busy_until and now < _busy_until:
        return 0
    groups: list[tuple[str, str, list[dict]]] = []
    for ticker in pick_tickers(conn, now, _batch):
        name = (conn.execute(
            """SELECT name FROM (SELECT name FROM holdings WHERE ticker = %s UNION ALL SELECT name FROM watchlist WHERE ticker = %s
                 UNION ALL SELECT name FROM study_notes WHERE ticker = %s UNION ALL SELECT name FROM isa_holdings WHERE ticker = %s) x LIMIT 1""",
            (ticker, ticker, ticker, ticker)).fetchone() or [ticker])[0]
        # 같은 사건 묶기는 이미 요약한 앞 기사와도 비교해야 해서, 새 기사 앞에 최근 요약된 기사 몇 개를 같이 보내요.
        new = conn.execute(
            """SELECT url, COALESCE(real_url, ''), title, source, summary FROM stock_news
               WHERE ticker = %s AND ai IS NULL AND published_at > %s ORDER BY published_at DESC LIMIT %s""",
            (ticker, now - RECENT, PER_TICKER)).fetchall()
        if not new:
            continue
        old = conn.execute(
            """SELECT url, title, source FROM stock_news WHERE ticker = %s AND ai IS NOT NULL AND published_at > %s
               ORDER BY published_at DESC LIMIT 2""", (ticker, now - RECENT)).fetchall()
        items = [{"url": u, "title": t, "source": s, "summary": "", "old": True} for u, t, s in reversed(old)]
        for url, real, title, source, summary in reversed(new):  # 오래된 것부터: '앞 기사'가 먼저 나온 기사
            body = ""
            try:
                body = fetch_body(real or url, http)
            except Exception as e:
                log.info("기사 본문 받기 실패(%s): %s", ticker, e)
            items.append({"url": url, "title": title, "source": source, "summary": summary, "body": body})
        groups.append((ticker, name, items))
    if not groups:
        return 0
    flat = [(ticker, it) for ticker, _, items in groups for it in items]
    try:
        got = parse(ask(SYSTEM, prompt([(name, items) for _, name, items in groups]), key, model, http, MAX_TOKENS), len(flat))
        if not got:
            raise ValueError("AI 답이 비었거나 잘렸어요")
    except Exception as e:
        for ticker, _, _ in groups:
            _failed[ticker] = now
        if "429" in str(e):
            # 한도가 찼으면 다시 물어도 같은 답이라, 다른 AI 기능이 쓸 수 있게 한 시간 쉬어요.
            _busy_until = now + BUSY_WAIT
            log.warning("Gemini 사용 한도가 차서 뉴스 요약을 한 시간 쉬어요")
        else:
            _batch = max(1, _batch // 2)
            log.warning("뉴스 요약 실패, 다음엔 %d종목씩 다시 해요: %s", _batch, e)
        return 0
    _batch = min(TICKERS_PER_RUN, _batch + 1)
    for n, (ticker, it) in enumerate(flat, 1):
        if it.get("old"):
            continue
        g = got.get(n)
        if g is None:
            continue  # AI가 빠뜨린 기사는 비워 두고 다음에 다시 물어요(빈 요약으로 막아 두지 않게)
        same = g.pop("same", 0)
        # 같은 사건은 같은 회사 기사끼리만
        dup = flat[same - 1][1]["url"] if same and flat[same - 1][0] == ticker else None
        conn.execute("UPDATE stock_news SET ai = %s WHERE ticker = %s AND url = %s",
                     (Jsonb({**g, "dup": dup, "at": now.isoformat()}), ticker, it["url"]))
    return len(groups)
