import logging
from datetime import date, datetime, timedelta, timezone

from app import health
from app.market import KST


def test_label_groups_same_kind_of_failure():
    assert health.label("ITNC 일봉 실패: 야후: Client error '404 Not Found'") == "ITNC 일봉 실패"
    assert health.label("우버 테크놀로지스 뉴스 요약 실패, 나중에 다시 해요: x") == "우버 테크놀로지스 뉴스 요약 실패"
    assert health.label("ISA 잔고 동기화 실패(3번째): timeout") == "ISA 잔고 동기화 실패"
    assert health.label("Gemini가 붐비거나… gemini-flash-latest 429, gemini-pro-latest 429") == health.QUOTA
    assert health.label("") == "기타"


def test_counter_counts_warnings_and_redacts():
    c = health.Counter(lambda s: s.replace("SECRETKEY123", "***"))
    logger = logging.getLogger("health-test")
    logger.addHandler(c)
    logger.propagate = False
    logger.warning("인텔 업종 가져오기 실패: key=%s", "SECRETKEY123")
    logger.warning("인텔 업종 가져오기 실패: again")
    logger.info("평범한 줄")
    got = c.take()
    assert len(got) == 1
    (day, name), (n, sample) = next(iter(got.items()))
    assert name == "인텔 업종 가져오기 실패" and n == 2 and "SECRETKEY123" not in sample
    assert c.take() == {}


def test_due_only_sunday_night():
    sun = datetime(2026, 12, 27, 21, 5, tzinfo=KST)
    assert health.due(sun) == date(2026, 12, 21)
    assert health.due(sun.replace(hour=20)) is None
    assert health.due(sun - timedelta(days=1)) is None


def _week(**kw):
    now = datetime(2026, 12, 27, 12, tzinfo=timezone.utc)
    base = dict(start=date(2026, 12, 21), end=date(2026, 12, 27), down=[], estimated=0,
                syncs=[("국내 잔고", now - timedelta(minutes=5)), ("미국 잔고", now - timedelta(minutes=5))],
                fails=[], quota=0)
    base.update(kw)
    return health.Week(**base), now


def test_message_all_good():
    w, now = _week()
    text = health.message(w, now)
    assert "🩺 주간 앱 점검 (12/21~12/27)" in text
    assert "PC가 한 번도 안 꺼졌어요" in text and "없어요 👍" in text and "손볼 게 없어요" in text


def test_message_with_problems_gives_hints():
    now = datetime(2026, 12, 27, 12, tzinfo=timezone.utc)
    off = now - timedelta(days=3)
    w, _ = _week(down=[(off, off + timedelta(hours=30), False), (off + timedelta(days=1), off + timedelta(days=1, hours=2), True)],
                 estimated=1, syncs=[("국내 잔고", now - timedelta(days=2)), ("입출금", None)],
                 fails=[(health.QUOTA, 40, ""), ("ITNC 일봉 실패", 120, "야후 404 Not Found"), ("인텔 업종 가져오기 실패", 50, "")],
                 quota=40)
    text = health.message(w, now)
    assert "PC 꺼짐 2번 · 합계 1일 8시간 (절전 1번 포함)" in text
    assert "추정으로 채운 날 1일" in text
    assert "⚠ 국내 잔고" in text and "⚠ 입출금: 기록 없음" in text
    assert "· ITNC 일봉 실패 120번" in text and "Gemini 한도 초과 40번" in text
    assert text.count(health.QUOTA) == 1  # 실패 목록에는 다시 안 나와요
    assert "키움 키가 만료" in text and "ITNC: 가격을 계속 못 받아요" in text and "Gemini 무료 한도" in text and "하루 넘게 꺼져" in text


def test_send_weekly_once():
    sent_keys, msgs = set(), []
    w, _ = _week()
    health_gather = health.gather
    health.gather = lambda conn, start: w
    try:
        flushes = []
        orig_flush = health.flush
        health.flush = lambda conn: flushes.append(1)
        now = datetime(2026, 12, 27, 13, tzinfo=timezone.utc)  # 일요일 22시 KST
        args = (None, now, lambda t: msgs.append(t) or True, lambda k: k in sent_keys, sent_keys.add)
        assert health.send_weekly(*args) is True
        assert health.send_weekly(*args) is False
        assert len(msgs) == 1 and sent_keys == {"health:2026-12-21"}
    finally:
        health.gather = health_gather
        health.flush = orig_flush
