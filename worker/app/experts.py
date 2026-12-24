"""종목 '전문가' 탭: 증권사 투자의견 수, 목표가, 최근 리포트, AI '좋게 보는 이유 vs 걱정하는 이유'.

- 국내: 네이버 증권 모바일 JSON. integration의 consensusInfo(목표가 평균·투자의견 평균)와
  research 목록(/api/research/stock/{code}), 의견·목표가가 목록에 없으면 리포트 상세(/api/research/company/{id}).
  항목 이름이 바뀌어도 버티도록 여러 이름을 찾아봐요. 의견 수는 증권사마다 가장 최근 리포트 하나로 세요.
- 미국: Finnhub 추천 수(무료 키) + 야후 quoteSummary(목표가 평균·최고·최저, 최근 등급 변경).
- AI는 모은 리포트 제목·등급 변경·최근 뉴스만 보고 양쪽 이유를 2~3개씩 써요. 사라/팔라는 말은 하지 않아요.
- 결과는 analyst_views(ticker, data, ai). 하루에 한 번 정도 새로 받아요(한 번에 몇 종목씩).
"""
import hashlib
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone

import httpx
import psycopg
from psycopg.types.json import Jsonb

from .study import _json, _s

log = logging.getLogger("worker")

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
NAVER = "https://m.stock.naver.com/api"
FINNHUB = "https://finnhub.io/api/v1"
YAHOO_SUMMARY = "https://query2.finance.yahoo.com/v10/finance/quoteSummary/"
STALE = timedelta(hours=20)
PER_RUN = 5
REPORTS = 10
DETAILS = 5  # 의견·목표가가 목록에 없을 때 상세를 열어 볼 리포트 수
FIRM_WINDOW = timedelta(days=120)  # 의견 수를 셀 때 이보다 오래된 리포트는 빼요

BUY_WORDS = ("strong buy", "buy", "outperform", "overweight", "accumulate", "add", "positive", "매수", "비중확대", "적극")
SELL_WORDS = ("sell", "underperform", "underweight", "reduce", "negative", "매도", "비중축소")
HOLD_WORDS = ("hold", "neutral", "market perform", "marketperform", "equal", "in-line", "inline", "peer perform",
              "sector perform", "중립", "보유", "trading buy")


# ---------------------------------------------------------------- 공통 도우미

def num(v) -> float | None:
    if isinstance(v, dict):  # 야후 {raw, fmt}
        v = v.get("raw")
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if v == v else None
    s = re.sub(r"[^\d.\-]", "", str(v))
    try:
        return float(s) if s not in ("", "-", ".") else None
    except ValueError:
        return None


def day_of(v) -> str | None:
    """'2026.12.18', '20261218', '2026-12-18T..', 초 단위 시각 → 'YYYY-MM-DD'."""
    if v is None:
        return None
    if isinstance(v, (int, float)) and v > 10**8:
        return datetime.fromtimestamp(v / 1000 if v > 10**11 else v, tz=timezone.utc).date().isoformat()
    m = re.search(r"(20\d{2})[.\-/]?(\d{1,2})[.\-/]?(\d{1,2})", str(v))
    if not m:
        return None
    try:
        return date(int(m[1]), int(m[2]), int(m[3])).isoformat()
    except ValueError:
        return None


def pick(d: dict, *names):
    for n in names:
        v = d.get(n)
        if v not in (None, "", [], {}):
            return v
    return None


def deep(obj, *names, depth: int = 4):
    """중첩된 응답 어디에 있든 처음 나오는 이름의 값."""
    if depth < 0:
        return None
    if isinstance(obj, dict):
        got = pick(obj, *names)
        if got is not None:
            return got
        children = obj.values()
    elif isinstance(obj, list):
        children = obj
    else:
        return None
    for c in children:
        got = deep(c, *names, depth=depth - 1)
        if got is not None:
            return got
    return None


def first_list(obj, depth: int = 3) -> list[dict]:
    """응답에서 dict가 든 첫 목록(리포트 목록)."""
    if isinstance(obj, list) and obj and all(isinstance(x, dict) for x in obj):
        return obj
    if depth and isinstance(obj, dict):
        for key in ("researches", "researchList", "list", "items", "result", "data", "content"):
            if key in obj:
                got = first_list(obj[key], depth - 1)
                if got:
                    return got
        for v in obj.values():
            got = first_list(v, depth - 1)
            if got:
                return got
    return []


def side(opinion: str | None) -> str | None:
    """투자의견 글자 → buy | hold | sell."""
    if not opinion:
        return None
    o = str(opinion).strip().lower()
    if any(w in o for w in SELL_WORDS):
        return "sell"
    if any(w in o for w in HOLD_WORDS):
        return "hold"
    if any(w in o for w in BUY_WORDS):
        return "buy"
    return None


def rating_word(mean: float | None) -> str | None:
    """네이버(에프앤가이드) 투자의견 평균: 5 강력매수 · 4 매수 · 3 중립 · 2 매도 쪽."""
    if mean is None or mean <= 0:
        return None
    if mean >= 4.5:
        return "강력 매수"
    if mean >= 3.5:
        return "매수"
    if mean >= 2.5:
        return "중립"
    return "매도 쪽"


YAHOO_KEY_WORD = {"strong_buy": "강력 매수", "buy": "매수", "hold": "중립", "underperform": "매도 쪽", "sell": "매도"}


def counts_from_reports(reports: list[dict], today: date) -> dict | None:
    """증권사마다 가장 최근 리포트의 의견 하나씩."""
    seen: set[str] = set()
    out = {"buy": 0, "hold": 0, "sell": 0}
    for r in sorted(reports, key=lambda r: r.get("day") or "", reverse=True):
        firm = (r.get("firm") or "").strip()
        if not firm or firm in seen:
            continue
        if r.get("day") and date.fromisoformat(r["day"]) < today - FIRM_WINDOW:
            continue
        s = side(r.get("opinion"))
        if s:
            seen.add(firm)
            out[s] += 1
    return out if sum(out.values()) else None


def target_from_reports(reports: list[dict], today: date) -> dict | None:
    seen: set[str] = set()
    vals = []
    for r in sorted(reports, key=lambda r: r.get("day") or "", reverse=True):
        firm = (r.get("firm") or "").strip()
        if firm in seen or not r.get("target"):
            continue
        if r.get("day") and date.fromisoformat(r["day"]) < today - FIRM_WINDOW:
            continue
        seen.add(firm)
        vals.append(r["target"])
    if not vals:
        return None
    return {"mean": round(sum(vals) / len(vals), 2), "high": max(vals), "low": min(vals), "n": len(vals)}


# ---------------------------------------------------------------- 국내(네이버)

def naver_get(path: str, http: httpx.Client):
    res = http.get(f"{NAVER}{path}", headers={"User-Agent": UA, "Referer": "https://m.stock.naver.com/"})
    res.raise_for_status()
    return res.json()


def naver_report(item: dict) -> dict:
    rid = pick(item, "researchId", "id", "nid", "researchNo")
    pdf = next((v for v in item.values() if isinstance(v, str) and v.lower().split("?")[0].endswith(".pdf")), None)
    return {
        "id": str(rid) if rid is not None else None,
        "day": day_of(pick(item, "writeDate", "wdt", "date", "registerDate", "createDate", "regDate", "publishDate")),
        "firm": _s(pick(item, "brokerName", "officeName", "bnm", "broker", "firmName", "securitiesName", "provider") or "", 30),
        "title": _s(pick(item, "title", "tit", "researchTitle", "subject") or "", 120),
        "opinion": _s(pick(item, "opinion", "investOpinion", "recommend", "opinionName", "rating") or "", 20) or None,
        "target": num(pick(item, "goalPrice", "targetPrice", "priceTarget", "goal_price")),
        "url": pdf or (f"https://m.stock.naver.com/research/company/{rid}" if rid is not None else None),
    }


def naver_views(code: str, http: httpx.Client, today: date) -> dict:
    data: dict = {"source": "naver", "counts": None, "target": None, "rating": None, "reports": []}
    try:
        ci = deep(naver_get(f"/stock/{code}/integration", http), "consensusInfo") or {}
        mean = num(ci.get("priceTargetMean"))
        rm = num(ci.get("recommMean"))
        if mean:
            data["target"] = {"mean": mean, "high": None, "low": None, "n": None}
        data["rating"] = rating_word(rm)
        data["recomm_mean"] = rm
    except Exception as e:
        log.info("%s 컨센서스 받기 실패: %s", code, e)
    try:
        reports = [naver_report(i) for i in first_list(naver_get(f"/research/stock/{code}?page=1&pageSize={REPORTS}", http))]
    except Exception as e:
        if not data["target"]:
            raise
        log.info("%s 리포트 목록 받기 실패: %s", code, e)
        reports = []
    reports = [r for r in reports if r["title"]][:REPORTS]
    opened = 0
    for r in reports:
        if (r["opinion"] and r["target"]) or not r["id"] or opened >= DETAILS:
            continue
        opened += 1
        try:
            d = naver_get(f"/research/company/{r['id']}", http)
        except Exception as e:
            log.info("리포트 상세 실패(%s): %s", r["id"], e)
            continue
        # 상세가 다른 종목 리포트면 쓰지 않아요.
        item_code = deep(d, "itemCode", "stockCode", "code")
        if item_code and str(item_code) != code:
            continue
        r["opinion"] = r["opinion"] or (_s(deep(d, "opinion", "investOpinion", "recommend", "opinionName") or "", 20) or None)
        r["target"] = r["target"] or num(deep(d, "goalPrice", "targetPrice", "priceTarget"))
        r["firm"] = r["firm"] or _s(deep(d, "brokerName", "officeName", "bnm") or "", 30)
    data["reports"] = reports
    data["counts"] = counts_from_reports(reports, today)
    by_report = target_from_reports(reports, today)
    if by_report:
        if data["target"]:
            data["target"].update(high=by_report["high"], low=by_report["low"], n=by_report["n"])
        else:
            data["target"] = by_report
    return data


# ---------------------------------------------------------------- 미국(Finnhub + 야후)

def finnhub_counts(body: list) -> dict | None:
    rows = sorted((r for r in body or [] if isinstance(r, dict)), key=lambda r: r.get("period") or "", reverse=True)
    if not rows:
        return None
    r = rows[0]
    out = {"buy": int(r.get("strongBuy") or 0) + int(r.get("buy") or 0), "hold": int(r.get("hold") or 0),
           "sell": int(r.get("sell") or 0) + int(r.get("strongSell") or 0)}
    return out if sum(out.values()) else None


GRADE_ACTION = {"up": "상향", "down": "하향", "init": "신규", "main": "유지", "reit": "유지"}


def yahoo_parse(body: dict, today: date) -> dict:
    res = ((body.get("quoteSummary") or {}).get("result") or [{}])[0] or {}
    fd = res.get("financialData") or {}
    out: dict = {"target": None, "rating": None, "counts": None, "reports": []}
    mean = num(fd.get("targetMeanPrice"))
    if mean:
        out["target"] = {"mean": mean, "high": num(fd.get("targetHighPrice")), "low": num(fd.get("targetLowPrice")),
                         "n": int(num(fd.get("numberOfAnalystOpinions")) or 0) or None}
    out["rating"] = YAHOO_KEY_WORD.get(str(fd.get("recommendationKey") or "").lower())
    trend = sorted(((res.get("recommendationTrend") or {}).get("trend") or []), key=lambda t: t.get("period") != "0m")
    if trend:
        t = trend[0]
        c = {"buy": int(num(t.get("strongBuy")) or 0) + int(num(t.get("buy")) or 0), "hold": int(num(t.get("hold")) or 0),
             "sell": int(num(t.get("sell")) or 0) + int(num(t.get("strongSell")) or 0)}
        out["counts"] = c if sum(c.values()) else None
    hist = (res.get("upgradeDowngradeHistory") or {}).get("history") or []
    for h in sorted(hist, key=lambda h: num(h.get("epochGradeDate")) or 0, reverse=True)[:REPORTS]:
        day = day_of(num(h.get("epochGradeDate")))
        if not day or date.fromisoformat(day) < today - timedelta(days=365):
            continue
        frm, to = (h.get("fromGrade") or "").strip(), (h.get("toGrade") or "").strip()
        act = GRADE_ACTION.get(str(h.get("action") or "").lower(), "")
        tgt, prev = num(h.get("currentPriceTarget")), num(h.get("priorPriceTarget"))
        title = f"{frm} → {to}" if frm and frm != to else to
        if tgt:
            title += f" · 목표가 ${prev:g} → ${tgt:g}" if prev and prev != tgt else f" · 목표가 ${tgt:g}"
        out["reports"].append({"id": None, "day": day, "firm": _s(h.get("firm") or "", 30), "title": title.strip(" ·"),
                               "opinion": to or None, "target": tgt or None, "prev": prev or None, "action": act, "url": None})
    return out


def yahoo_summary(ticker: str, http: httpx.Client) -> dict:
    """야후는 쿠키 + crumb가 있어야 quoteSummary를 줘요."""
    http.get("https://fc.yahoo.com", headers={"User-Agent": UA}, follow_redirects=True)
    crumb = http.get("https://query2.finance.yahoo.com/v1/test/getcrumb", headers={"User-Agent": UA}).text.strip()
    if not crumb or "<" in crumb or len(crumb) > 40:
        raise ValueError("야후 crumb를 못 받았어요")
    res = http.get(YAHOO_SUMMARY + ticker.upper(), headers={"User-Agent": UA}, params={
        "modules": "financialData,recommendationTrend,upgradeDowngradeHistory", "crumb": crumb})
    res.raise_for_status()
    return res.json()


def us_views(ticker: str, finnhub_key: str, http: httpx.Client, today: date) -> dict:
    data: dict = {"source": "yahoo", "counts": None, "target": None, "rating": None, "reports": []}
    try:
        data.update(yahoo_parse(yahoo_summary(ticker, http), today))
    except Exception as e:
        log.info("%s 야후 목표가 받기 실패: %s", ticker, e)
    if finnhub_key:
        try:
            res = http.get(f"{FINNHUB}/stock/recommendation", params={"symbol": ticker, "token": finnhub_key})
            res.raise_for_status()
            data["counts"] = finnhub_counts(res.json()) or data["counts"]
        except Exception as e:
            log.info("%s Finnhub 추천 받기 실패: %s", ticker, e)
    return data


# ---------------------------------------------------------------- AI 찬성 vs 걱정

SYSTEM = """너는 한국 개인투자자에게 증권사들의 시각을 정리해 주는 도우미야.
주어진 리포트 제목, 투자의견·목표가 변화, 최근 뉴스만 근거로:
- good: 좋게 보는 쪽의 이유 2~3개
- worry: 걱정하는 쪽의 이유 2~3개
줄마다 20~45자 한국어, 근거가 된 증권사나 뉴스가 있으면 괄호로(예: "(NH, 12/18)"). 자료에 없는 내용은 지어내지 않는다.
한쪽 근거가 없으면 그쪽은 ["자료에서 뚜렷한 이유를 찾지 못했어요"].
사세요/파세요, 목표가를 믿으라는 말은 하지 않는다.
답은 JSON 하나만: {"good":["…"],"worry":["…"]}"""


def prompt(name: str, data: dict, news: list[str]) -> str:
    lines = [f"종목: {name}"]
    c, t = data.get("counts"), data.get("target")
    if c:
        lines.append(f"투자의견 수: 매수 {c['buy']} · 중립 {c['hold']} · 매도 {c['sell']}")
    if t and t.get("mean"):
        lines.append(f"목표가 평균 {t['mean']:g}" + (f" (최고 {t['high']:g}, 최저 {t['low']:g})" if t.get("high") and t.get("low") else ""))
    lines.append("최근 리포트·등급 변경:")
    for r in data.get("reports") or []:
        extra = " / ".join(x for x in (r.get("opinion"), f"목표가 {r['target']:g}" if r.get("target") else None) if x)
        lines.append(f"- {r.get('day') or ''} {r.get('firm') or ''}: {r.get('title') or ''}" + (f" [{extra}]" if extra else ""))
    if news:
        lines.append("최근 뉴스:")
        lines += [f"- {n}" for n in news]
    return "\n".join(lines)


def parse_ai(text: str) -> dict:
    d = _json(text)
    out = {}
    for k in ("good", "worry"):
        v = d.get(k)
        out[k] = [_s(x, 80) for x in (v if isinstance(v, list) else [v]) if isinstance(x, str) and x.strip()][:3]
    if not out["good"] and not out["worry"]:
        raise ValueError("이유가 비었어요")
    return out


def signature(data: dict) -> str:
    keep = {"c": data.get("counts"), "t": (data.get("target") or {}).get("mean"),
            "r": [(r.get("day"), r.get("firm"), r.get("title")) for r in data.get("reports") or []]}
    return hashlib.sha1(json.dumps(keep, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:16]


# ---------------------------------------------------------------- 저장

def refresh(conn: psycopg.Connection, http: httpx.Client, finnhub_key: str, ask, key, model, now: datetime | None = None) -> int:
    """오래된 종목부터 PER_RUN개. 리포트가 바뀌었을 때만 AI를 다시 불러요."""
    now = now or datetime.now(timezone.utc)
    today = now.date()
    rows = conn.execute(
        """SELECT s.ticker, s.name, s.market FROM (
             SELECT ticker, name, market FROM holdings UNION SELECT ticker, name, 'KR' FROM isa_holdings
             UNION SELECT ticker, name, market FROM watchlist UNION SELECT ticker, name, market FROM study_notes WHERE status <> '탈락'
           ) s LEFT JOIN analyst_views v ON v.ticker = s.ticker
           WHERE v.updated_at IS NULL OR v.updated_at < %s
           ORDER BY v.updated_at NULLS FIRST, s.ticker LIMIT %s""", (now - STALE, PER_RUN)).fetchall()
    done = 0
    for ticker, name, market in rows:
        try:
            if market == "KR":
                data = naver_views(ticker, http, today)
            else:
                data = us_views(ticker, finnhub_key, http, today)
        except Exception as e:
            log.warning("%s 전문가 의견 받기 실패: %s", name, e)
            # 실패해도 시각은 남겨서 다른 종목 차례가 밀리지 않게 해요.
            conn.execute("""INSERT INTO analyst_views (ticker, market, data, updated_at) VALUES (%s, %s, %s, %s)
                            ON CONFLICT (ticker) DO UPDATE SET updated_at = EXCLUDED.updated_at""",
                         (ticker, market, Jsonb({"source": None, "reports": []}), now))
            continue
        data["at"] = now.isoformat()
        sig = signature(data)
        old = conn.execute("SELECT sig, ai FROM analyst_views WHERE ticker = %s", (ticker,)).fetchone()
        ai = old[1] if old and old[0] == sig else None
        has_material = data.get("reports") or data.get("counts") or data.get("target")
        if ai is None and ask and has_material:
            news = [r[0] for r in conn.execute(
                """SELECT COALESCE(title_ko, title) FROM stock_news WHERE ticker = %s AND published_at > %s
                   ORDER BY (ai->>'important')::boolean IS TRUE DESC, published_at DESC LIMIT 6""",
                (ticker, now - timedelta(days=21))).fetchall()]
            try:
                ai = {**parse_ai(ask(SYSTEM, prompt(name, data, news), key, model, http, 1500)), "at": now.isoformat()}
            except Exception as e:
                log.warning("%s 찬성·걱정 정리 실패: %s", name, e)
                sig = None  # 다음에 다시 시도
                ai = old[1] if old else None  # 그동안은 예전 정리를 그대로 보여 줘요(지우지 않게)
        conn.execute(
            """INSERT INTO analyst_views (ticker, market, data, ai, sig, updated_at) VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (ticker) DO UPDATE SET market = EXCLUDED.market, data = EXCLUDED.data, ai = EXCLUDED.ai,
                 sig = EXCLUDED.sig, updated_at = EXCLUDED.updated_at""",
            (ticker, market, Jsonb(data), Jsonb(ai) if ai else None, sig, now))
        done += 1
    return done
