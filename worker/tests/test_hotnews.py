import json
from datetime import datetime, timezone

import httpx

from app import hotnews, telegram
from app.briefing_job import BriefingJob
from app.hotnews import Candidate, Move, Pick
from tests.test_briefing import cfg

CANDS = [
    Candidate("Nvidia beats estimates", "Data center revenue up 40%", "https://ex.com/nvda", "Reuters"),
    Candidate("Powell says no rush to cut", "", "https://ex.com/fed", "CNBC"),
    Candidate("마이크론 목표가 상향", "", "https://ex.com/mu", "", "MU"),
]


def test_candidates_dedupes_and_puts_mine_first():
    out = hotnews.candidates(CANDS[:2], [CANDS[2], Candidate("dup", "", "https://ex.com/nvda", "")])
    assert [c.url for c in out] == ["https://ex.com/mu", "https://ex.com/nvda", "https://ex.com/fed"]


def test_parse_keeps_only_safe_values():
    answer = json.dumps({"today": "반도체는 좋고, 금리는 부담", "items": [
        {"n": 1, "title": "엔비디아 실적 예상 상회", "summary": "데이터센터 매출 +40%", "symbol": "nvda", "mine": ["MU", "AAPL", "NVDA"], "kr": ["SK하이닉스", "한미반도체", "", "삼성전자", "리노공업"]},
        {"n": 1, "title": "중복", "symbol": "X"},
        {"n": 99, "title": "없는 번호"},
        {"n": 2, "title": "파월 \"인하 서두르지 않아\"", "summary": "10년물 4.5%", "symbol": "^TNX", "mine": [], "kr": []},
        {"n": 3, "title": "<b>마이크론</b>", "symbol": "https://evil", "mine": ["mu"]},
    ]})
    today, picks = hotnews.parse("앞말 " + answer, CANDS, ["MU", "IONQ"])
    assert today == "반도체는 좋고, 금리는 부담"
    assert [p.url for p in picks] == ["https://ex.com/nvda", "https://ex.com/fed", "https://ex.com/mu"]
    assert picks[0].symbol == "NVDA" and picks[0].mine == ["MU"] and picks[0].kr == ["SK하이닉스", "한미반도체", "삼성전자"]
    assert picks[1].symbol == "^TNX"
    assert picks[2].symbol is None and picks[2].mine == ["MU"]


def test_message_shape():
    picks = [
        Pick("엔비디아 실적 예상 상회", "데이터센터 매출 +40%", "https://ex.com/nvda", "NVDA", ["MU"], ["SK하이닉스", "한미반도체"]),
        Pick("파월 \"인하 서두르지 않아\"", "", "https://ex.com/fed", "^TNX", ["IONQ"], []),
        Pick("테슬라 <유럽> 판매 감소", "3달째", "https://ex.com/tsla", "TSLA", [], ["LG에너지솔루션"]),
    ]
    moves = {"NVDA": Move(106.2, 100.0), "MU": Move(104.1, 100.0), "^TNX": Move(4.50, 4.42), "IONQ": Move(94.7, 100.0)}
    text = hotnews.message("반도체는 좋고, 금리는 부담", picks, moves, ["SK하이닉스"])
    assert text.startswith("🔥 <b>밤사이 미국 핫이슈 3</b>\n<b>오늘 한 줄: 반도체는 좋고, 금리는 부담</b>")
    assert "<b>1. 엔비디아 실적 예상 상회</b>  NVDA +6.2%\n데이터센터 매출 +40%\n→ 내 종목: MU +4.1%, SK하이닉스\n→ 국내: 한미반도체" in text
    assert "10년물 4.50% (+0.08)\n→ 내 종목: IONQ -5.3%" in text
    assert "테슬라 &lt;유럽&gt; 판매 감소</b>  TSLA\n3달째\n→ 내 종목: 없음\n→ 국내: LG에너지솔루션" in text
    assert hotnews.buttons(picks)[0] == ("원문 1", "https://ex.com/nvda")


def test_send_puts_link_buttons_under_message():
    bodies = []

    def ok(request):
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True})

    client = httpx.Client(transport=httpx.MockTransport(ok))
    assert telegram.deliver("t", "c", "<b>hi</b>", client, html=True, buttons=[("원문 1", "https://ex.com/a")])
    assert bodies[0]["reply_markup"] == {"inline_keyboard": [[{"text": "원문 1", "url": "https://ex.com/a"}]]}
    assert bodies[0]["parse_mode"] == "HTML"


def _job(monkeypatch, settings, marked, sent):
    monkeypatch.setattr("app.briefing_job.db.notice_sent", lambda conn, key: key in marked)
    monkeypatch.setattr("app.briefing_job.db.mark_notice", lambda conn, key: marked.add(key))
    monkeypatch.setattr("app.briefing_job.db.get_setting", lambda conn, key: settings.get(key))
    monkeypatch.setattr("app.briefing_job.db.set_setting", lambda conn, key, v: settings.__setitem__(key, v))
    monkeypatch.setattr("app.briefing_job.db.held_news_since", lambda conn, since: [("MU", "마이크론 목표가 상향", "", "https://ex.com/mu")])
    monkeypatch.setattr("app.briefing_job.db.briefing_us", lambda conn: [("MU", "마이크론", 1.0, 90.0, 100.0)])
    monkeypatch.setattr("app.briefing_job.db.kr_held_names", lambda conn: [])
    monkeypatch.setattr("app.briefing_job.telegram.deliver",
                        lambda token, chat, text, http, html=False, buttons=None: sent.append((text, buttons)) or True)

    class Bar:
        def __init__(self, c):
            self.close = c

    monkeypatch.setattr("app.briefing_job.prices.yahoo_daily", lambda s, http, span: [Bar(100.0), Bar(104.1)])
    job = BriefingJob(cfg(), None)
    job.ask = lambda system, prompt, key, model, http, n: json.dumps(
        {"today": "반도체 강세", "items": [{"n": 1, "title": "마이크론 목표가 상향", "summary": "", "symbol": "MU", "mine": [], "kr": []}]})
    return job


def test_hotnews_after_morning_once(monkeypatch):
    settings, marked, sent = {"briefing_us_day": "2026-11-27"}, set(), []
    job = _job(monkeypatch, settings, marked, sent)
    now = datetime(2026, 11, 27, 23, 5, tzinfo=timezone.utc)  # 토 08:05 KST
    job._hotnews(None, now)
    assert sent == []  # 아침 브리핑 전에는 안 가요
    marked.add("morning:2026-11-28")
    job._hotnews(None, now)
    job._hotnews(None, now)
    assert len(sent) == 1 and "MU +4.1%" in sent[0][0] and sent[0][1] == [("원문 1", "https://ex.com/mu")]
    assert settings["hotnews_us_day"] == "2026-11-27"
    # 월요일 아침에는 같은 금요일 장이라 다시 보내지 않아요.
    marked.add("morning:2026-11-30")
    job._hotnews(None, datetime(2026, 11, 29, 23, 5, tzinfo=timezone.utc))
    assert len(sent) == 1 and "hotnews:2026-11-30" in marked
