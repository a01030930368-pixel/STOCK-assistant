"""밤사이 미국 핫이슈 3: 아침 브리핑 바로 뒤에 따로 가는 텔레그램 한 통.

후보 뉴스 = Finnhub 시장 전체 뉴스 + 내 미국 종목 뉴스(stock_news). AI가 3개를 골라 한국어로 줄이고,
대표 종목·내 종목·국내 관련주를 붙여요. 퍼센트는 AI가 아니라 야후 종가로 우리가 계산해요.
원문 링크도 AI가 쓴 주소가 아니라 후보 목록에 있던 주소만 써요."""
import html
import json
import re
from dataclasses import dataclass, field
from datetime import datetime

import httpx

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
    mine: list[str] = field(default_factory=list)  # 내 미국 종목 티커
    kr: list[str] = field(default_factory=list)  # 국내 관련주 이름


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


def candidates(general: list[Candidate], mine: list[Candidate]) -> list[Candidate]:
    """같은 주소는 한 번만. 내 종목 뉴스를 먼저 넣어 잘리지 않게 해요."""
    out, seen = [], set()
    for c in [*mine[:15], *general]:
        if c.url in seen:
            continue
        seen.add(c.url)
        out.append(c)
    return out[:MAX_CANDIDATES]


SYSTEM = """너는 한국 개인 투자자를 위한 미국 증시 편집자야. 밤사이 미국 뉴스 후보에서 오늘 아침 꼭 알아야 할 3개를 골라.
고르는 기준: 시장 전체나 큰 종목을 움직인 일, 그리고 사용자 보유 종목이나 한국 증시와 이어지는 일. 같은 사건은 하나만.
JSON으로만 답해. 형식:
{"today":"오늘 한 줄(20자 안쪽, 예: 반도체는 좋고, 금리는 부담)","items":[{"n":후보번호,"title":"한국어 제목(25자 안쪽)","summary":"한 줄 설명(35자 안쪽, 숫자 위주)","symbol":"가장 크게 관련된 미국 티커 하나(예: NVDA) 또는 ^TNX ^IXIC ^GSPC ^SOX ^VIX CL=F GC=F BTC-USD DX-Y.NYB 중 하나, 없으면 null","mine":["보유 미국 티커 중 직접 관련된 것만"],"kr":["관련 국내 상장사 이름, 최대 3개"]}]}
보유 종목에 없는 티커는 mine에 넣지 마. 확실하지 않으면 비워 둬."""


def prompt(cands: list[Candidate], us_held: list[tuple[str, str]], kr_held: list[str]) -> str:
    lines = [f"보유 미국 종목: {', '.join(f'{t}({n})' for t, n in us_held) or '없음'}",
             f"보유 국내 종목: {', '.join(kr_held) or '없음'}", "", "뉴스 후보:"]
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
        mine = []
        for t in it.get("mine") or []:
            t = str(t).strip().upper()
            if t in held and t not in mine and t != sym:
                mine.append(t)
        kr = [_clip(k, 15) for k in (it.get("kr") or []) if _clip(k, 15)][:3]
        title = _clip(it.get("title"), 40) or c.title[:60]
        picks.append(Pick(title, _clip(it.get("summary"), 60), c.url, sym, mine[:3], kr))
        if len(picks) == 3:
            break
    return _clip(data.get("today"), 30), picks


def symbols(picks: list[Pick]) -> list[str]:
    out = []
    for p in picks:
        for s in [p.symbol, *p.mine]:
            if s and s not in out:
                out.append(s)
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


def message(today: str, picks: list[Pick], moves: dict[str, Move], kr_held: list[str], repeat: bool = False) -> str:
    """텔레그램 HTML. 원문 링크는 buttons()로 메시지 아래 버튼에 붙여요."""
    e = html.escape
    head = "🔥 <b>지난 미국장 핫이슈 3</b>" if repeat else "🔥 <b>밤사이 미국 핫이슈 3</b>"
    out = [head + (f"\n<b>오늘 한 줄: {e(today)}</b>" if today else "")]
    held_kr = set(kr_held)
    for i, p in enumerate(picks, 1):
        lines = [f"<b>{i}. {e(p.title)}</b>" + (f"  {move_text(p.symbol, moves.get(p.symbol))}" if p.symbol else "")]
        if p.summary:
            lines.append(e(p.summary))
        mine = [move_text(t, moves.get(t)) for t in p.mine] + [e(k) for k in p.kr if k in held_kr]
        lines.append(f"→ 내 종목: {', '.join(mine) or '없음'}")
        others = [e(k) for k in p.kr if k not in held_kr]
        if others:
            lines.append(f"→ 국내: {', '.join(others)}")
        out.append("\n".join(lines))
    return "\n\n".join(out)


def buttons(picks: list[Pick]) -> list[tuple[str, str]]:
    return [(f"원문 {i}", p.url) for i, p in enumerate(picks, 1)]
