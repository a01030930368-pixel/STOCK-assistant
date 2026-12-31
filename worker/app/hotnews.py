"""밤사이 미국 핫이슈 3: 아침 브리핑 바로 뒤에 따로 가는 텔레그램 한 통.

후보 뉴스 = Finnhub 시장 전체 뉴스(모자라면 내 미국 종목 뉴스로 채워요). AI가 미국장 전체에서 가장 큰 이슈 3개를
골라 한국어로 줄여요. 내 종목·국내 관련주를 억지로 잇지 않고, 대표 종목이 내 보유 종목일 때만 ⭐ 표시를 해요. 퍼센트는 AI가 아니라 야후 종가로 우리가 계산해요.
원문 링크도 AI가 쓴 주소가 아니라 후보 목록에 있던 주소만 써요."""
import html
import json
import re
from dataclasses import dataclass
from datetime import datetime

import httpx

from .briefing import banner

FINNHUB = "https://finnhub.io/api/v1"
MAX_CANDIDATES = 40

# 종목이 아닌 대표 값. 금리는 % 대신 몇 %p 움직였는지로 보여 줘요.
MACRO = {"^TNX": "10년물", "^IXIC": "나스닥", "^GSPC": "S&P 500", "^SOX": "반도체", "^VIX": "VIX", "CL=F": "유가", "GC=F": "금",
         "BTC-USD": "비트코인", "DX-Y.NYB": "달러지수"}
RATE = {"^TNX"}
_TICKER = re.compile(r"^[A-Z]{1,5}(\.[A-Z])?$")


@dataclass(frozen=True)
class Candidate:
    title: str
    summary: str
    url: str
    source: str
    ticker: str | None = None  # 내 종목 뉴스면 그 티커


@dataclass(frozen=True)
class Pick:
    title: str
    summary: str
    url: str
    symbol: str | None
    held: bool = False  # 대표 종목이 내 보유 종목인가


@dataclass(frozen=True)
class Move:
    last: float
    prev: float


def finnhub_general(key: str, since: datetime, http: httpx.Client) -> list[Candidate]:
    res = http.get(f"{FINNHUB}/news", params={"category": "general", "token": key})
    res.raise_for_status()
    floor = since.timestamp()
    items = sorted(res.json(), key=lambda i: i.get("datetime", 0), reverse=True)
    return [Candidate(i["headline"].strip(), (i.get("summary") or "").strip()[:300], i["url"], i.get("source") or "")
            for i in items if i.get("headline") and str(i.get("url", "")).startswith("http") and i.get("datetime", 0) >= floor]


MIN_GENERAL = 8  # 시장 뉴스가 이보다 적을 때만 내 종목 뉴스로 채워요


def candidates(general: list[Candidate], mine: list[Candidate]) -> list[Candidate]:
    """시장 전체 뉴스가 먼저. 같은 주소는 한 번만."""
    out, seen = [], set()
    for c in [*general, *(mine if len(general) < MIN_GENERAL else [])]:
        if c.url in seen:
            continue
        seen.add(c.url)
        out.append(c)
    return out[:MAX_CANDIDATES]


SYSTEM = """너는 미국 증시 편집자야. 밤사이 미국 뉴스 후보에서 미국장 전체에서 가장 크게 화제가 된 3개를 골라.
고르는 기준: 지수·금리·환율을 움직인 일, 시가총액 큰 기업의 큰 소식(실적, 인수, 규제, 신제품), 많은 매체가 다룬 일 순서.
누구의 보유 종목과 이어지는지는 따지지 마. 작은 회사 소식, 광고성 기사, 같은 사건 중복은 빼.
JSON으로만 답해. 형식:
{"today":"오늘 장을 한 줄로(20자 안쪽, 예: 반도체는 좋고, 금리는 부담)","items":[{"n":후보번호,"title":"한국어 제목(25자 안쪽)","summary":"무슨 일이고 시장이 어떻게 반응했는지 한 줄(40자 안쪽, 숫자 위주)","symbol":"가장 크게 관련된 미국 티커 하나(예: NVDA) 또는 ^TNX ^IXIC ^GSPC ^SOX ^VIX CL=F GC=F BTC-USD DX-Y.NYB 중 하나, 없으면 null"}]}"""


def prompt(cands: list[Candidate]) -> str:
    lines = ["뉴스 후보:"]
    for i, c in enumerate(cands, 1):
        tag = f"[{c.ticker}] " if c.ticker else ""
        lines.append(f"{i}. {tag}{c.title}" + (f" — {c.summary[:160]}" if c.summary else ""))
    return "\n".join(lines)


def _clip(v, n: int) -> str:
    return re.sub(r"\s+", " ", str(v or "")).strip()[:n]


def parse(text: str, cands: list[Candidate], us_tickers: list[str]) -> tuple[str, list[Pick]]:
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        raise ValueError("AI 답에서 핫이슈를 못 찾았어요")
    data = json.loads(m.group(0))
    held = {t.upper() for t in us_tickers}
    picks, used = [], set()
    for it in data.get("items") or []:
        if not isinstance(it, dict):
            continue
        try:
            n = int(it.get("n"))
        except (TypeError, ValueError):
            continue
        if not 1 <= n <= len(cands) or n in used:
            continue
        used.add(n)
        c = cands[n - 1]
        sym = str(it.get("symbol") or "").strip().upper()
        sym = sym if sym in MACRO or _TICKER.match(sym) else None
        title = _clip(it.get("title"), 40) or c.title[:60]
        picks.append(Pick(title, _clip(it.get("summary"), 60), c.url, sym, sym in held))
        if len(picks) == 3:
            break
    return _clip(data.get("today"), 30), picks


def symbols(picks: list[Pick]) -> list[str]:
    out = []
    for p in picks:
        if p.symbol and p.symbol not in out:
            out.append(p.symbol)
    return out


def _label(sym: str) -> str:
    return MACRO.get(sym, sym)


def move_text(sym: str, mv: Move | None) -> str:
    """'NVDA +6.2%' 또는 '10년물 4.50% (+0.08)'. 값을 못 받았으면 이름만."""
    e = html.escape
    if mv is None or not mv.prev:
        return e(_label(sym))
    if sym in RATE:
        diff = mv.last - mv.prev
        return f"{e(_label(sym))} {mv.last:.2f}% ({diff:+.2f})"
    return f"{e(_label(sym))} {(mv.last / mv.prev - 1) * 100:+.1f}%"


def message(today: str, picks: list[Pick], moves: dict[str, Move], repeat: bool = False,
            seq: tuple[int, int] | None = None) -> str:
    """텔레그램 HTML. 원문 링크는 buttons()로 메시지 아래 버튼에 붙여요. seq=(몇 번째, 모두 몇 통)."""
    e = html.escape
    title = "🔥 지난 미국장 핫이슈 3" if repeat else "🔥 밤사이 미국 핫이슈 3"
    head = "\n".join(banner(title, seq))
    out = [head + (f"\n<b>오늘 한 줄: {e(today)}</b>" if today else "")]
    for i, p in enumerate(picks, 1):
        lines = [f"<b>{i}. {e(p.title)}</b>" + (f"  {move_text(p.symbol, moves.get(p.symbol))}" if p.symbol else "")
                 + ("  ⭐ 내 종목" if p.held else "")]
        if p.summary:
            lines.append(e(p.summary))
        out.append("\n".join(lines))
    return "\n\n".join(out)


def buttons(picks: list[Pick]) -> list[tuple[str, str]]:
    return [(f"원문 {i}", p.url) for i, p in enumerate(picks, 1)]
