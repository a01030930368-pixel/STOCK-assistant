"""텔레그램 /메모: 한 줄로 종목 일기장에 메모를 넣어요.

'/메모 아이온큐 1/4 이후 반응 볼 것' → 아이온큐 일기장에 오늘 날짜로 넣고, 글 속 날짜(1/4)는 '다시 볼 날'로 잡아요.
종목 이름이 없으면 보유 종목 버튼을 띄워 고르게 해요. 글을 만드는 함수는 DB 없이 값만 받아요.
"""
import html
import re
from dataclasses import dataclass
from datetime import date

REVISIT_MAX = 8
BUTTONS_MAX = 8
PENDING_KEY = "telegram_memo_pending"
CANCEL = "memo:cancel"


@dataclass(frozen=True)
class Stock:
    market: str
    ticker: str
    name: str


def _upcoming(m: int, d: int, start: date) -> date | None:
    """월·일만 적었으면 메모 날 이후 처음 오는 그날(12월 메모의 1/4는 다음 해)."""
    for y in (start.year, start.year + 1):
        try:
            day = date(y, m, d)
        except ValueError:
            continue
        if day > start:
            return day
    return None


_DATE = re.compile(
    r"(?<![\d./-])(?:(\d{4})[-./](\d{1,2})[-./](\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일|"
    r"(\d{1,2})/(\d{1,2})(?:\s*[~\-]\s*(?:(\d{1,2})/)?(\d{1,2}))?)(?![\d/])(?!\s*분기)"
)


def find_dates(text: str, start: date) -> list[date]:
    """글 속 날짜 중 메모 날보다 뒤인 것만, 나온 순서대로(웹 lib/revisit.ts와 같은 규칙)."""
    out: list[date] = []

    def add(day: date | None) -> None:
        if day and day > start and day not in out:
            out.append(day)

    for m in _DATE.finditer(text):
        if m.group(1):
            try:
                add(date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
            except ValueError:
                pass
        elif m.group(4):
            add(_upcoming(int(m.group(4)), int(m.group(5)), start))
        else:
            mo = int(m.group(6))
            first = _upcoming(mo, int(m.group(7)), start)
            add(first)
            if m.group(9) and first:
                add(_upcoming(int(m.group(8) or mo), int(m.group(9)), start))
    return out[:REVISIT_MAX]


def _key(s: str) -> str:
    return re.sub(r"\s+", "", s).lower()


def match_stock(text: str, stocks: list[Stock]) -> tuple[Stock | None, str]:
    """글 앞머리의 종목 이름·코드(띄어쓰기 달라도 됨, 세 단어까지)를 찾아 (종목, 나머지 글). 없으면 (None, 글 전체)."""
    words = text.split()
    names: dict[str, Stock] = {}
    for s in stocks:
        names.setdefault(_key(s.ticker), s)
        if s.name:
            names.setdefault(_key(s.name), s)
    for n in range(min(3, len(words)), 0, -1):
        hit = names.get(_key("".join(words[:n])))
        if hit:
            return hit, " ".join(words[n:])
    return None, text.strip()


def body_of(text: str) -> str:
    """'/메모 …', '/memo@MyBot …'에서 명령 말을 뺀 나머지."""
    parts = (text or "").strip().split(maxsplit=1)
    return parts[1].strip() if len(parts) > 1 else ""


def _money(market: str, v: float) -> str:
    return f"{v:,.0f}원" if market == "KR" else f"${v:,.2f}"


def saved_text(s: Stock, price: float | None, pnl_pct: float | None, revisit: list[date]) -> str:
    lines = [f"📝 <b>{html.escape(s.name)}</b> 일기장에 넣었어요"]
    if price is not None:
        lines.append(f"지금 {_money(s.market, price)}" + (f" · 수익률 {pnl_pct:+.1f}%" if pnl_pct is not None else ""))
    if revisit:
        lines.append("📅 다시 볼 날: " + ", ".join(f"{d.month}/{d.day}" for d in revisit) + " (글에서 찾았어요)")
    lines += ["", "빼거나 고치려면 LODESTAR → 매매일지 → 일기장"]
    return "\n".join(lines)


HELP = "\n".join([
    "📝 메모 쓰는 법",
    "/메모 아이온큐 1/4 이후 반응 볼 것",
    "",
    "종목 이름(또는 코드) 다음에 적으면 그 종목 일기장에 들어가요.",
    "글에 날짜를 적으면 그날 아침 다시 알려 드려요.",
])

ASK = "어느 종목 메모예요?"
NOT_FOUND = "일기장에 그 종목이 없어요. 사거나 판 적이 있는 종목만 메모할 수 있어요.\n다시 보내려면 /메모 종목이름 내용"


def buttons(stocks: list[Stock]) -> list[list[dict]]:
    """보유 종목 버튼(두 개씩 한 줄) + 취소."""
    rows: list[list[dict]] = []
    for i, s in enumerate(stocks[:BUTTONS_MAX]):
        btn = {"text": s.name, "callback_data": f"memo:{s.market}:{s.ticker}"[:64]}
        if i % 2 == 0:
            rows.append([btn])
        else:
            rows[-1].append(btn)
    rows.append([{"text": "취소", "callback_data": CANCEL}])
    return rows


def picked(data: str, stocks: list[Stock]) -> Stock | None:
    if not data.startswith("memo:") or data == CANCEL:
        return None
    parts = data.split(":", 2)
    if len(parts) != 3:
        return None
    return next((s for s in stocks if s.market == parts[1] and s.ticker == parts[2]), None)
