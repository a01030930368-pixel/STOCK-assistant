from datetime import date, datetime, timedelta

from app import uptime
from app.market import KST


def k(y, m, d, h, mi=0):
    return datetime(y, m, d, h, mi, tzinfo=KST)


def test_duration():
    assert uptime.duration(k(2026, 12, 14, 2, 10), k(2026, 12, 14, 11, 20)) == "약 9시간"
    assert uptime.duration(k(2026, 12, 12, 2, 10), k(2026, 12, 14, 11, 20)) == "약 2일 9시간"
    assert uptime.duration(k(2026, 12, 12, 2, 0), k(2026, 12, 14, 2, 10)) == "약 2일"
    assert uptime.duration(k(2026, 12, 12, 2, 0), k(2026, 12, 12, 3, 0)) == "약 1시간"


def test_missed_mornings_counts_only_fully_passed_windows():
    never = lambda key: False
    # 금 02:10 꺼짐 → 일 11:20 켜짐: 금·토 아침 놓침(일요일은 원래 없음)
    assert uptime.missed_mornings(k(2026, 12, 11, 2, 10), k(2026, 12, 13, 11, 20), never) == [date(2026, 12, 11), date(2026, 12, 12)]
    # 10시에 켜지면 그날 아침은 아직 보낼 수 있어요
    assert uptime.missed_mornings(k(2026, 12, 14, 2, 0), k(2026, 12, 14, 10, 0), never) == []
    # 이미 보낸 날은 빼요
    sent = lambda key: key == "morning:2026-12-11"
    assert uptime.missed_mornings(k(2026, 12, 11, 9, 0), k(2026, 12, 12, 12, 0), sent) == [date(2026, 12, 12)]


def test_missed_weekly():
    never = lambda key: False
    assert uptime.missed_weekly(k(2026, 12, 13, 19, 0), k(2026, 12, 14, 9, 0), never) == [date(2026, 12, 13)]
    assert uptime.missed_weekly(k(2026, 12, 13, 21, 0), k(2026, 12, 14, 9, 0), lambda key: key == "weekly:2026-12-07") == []
    assert uptime.missed_weekly(k(2026, 12, 13, 19, 0), k(2026, 12, 13, 23, 0), never) == []


def test_blank_days():
    assert uptime.blank_days(k(2026, 12, 12, 2, 0), k(2026, 12, 14, 11, 0)) == 1
    assert uptime.blank_days(k(2026, 12, 11, 23, 0), k(2026, 12, 15, 9, 0)) == 3
    assert uptime.blank_days(k(2026, 12, 14, 2, 0), k(2026, 12, 14, 9, 0)) == 0


def test_message():
    off, on = k(2026, 12, 12, 2, 10), k(2026, 12, 14, 11, 20)
    text = uptime.message(off, on, [date(2026, 12, 12)], [date(2026, 12, 13)], 1, on + timedelta(minutes=2), [("삼성전자", "stop")])
    assert "약 2일 9시간 꺼져 있었어요" in text
    assert "12/12(토) 02:10 → 12/14(월) 11:20" in text
    assert "아침 브리핑 1번 (12/12)" in text
    assert "주간 성적표 (12/13)" in text
    assert "수익 달력 1일 → 가격 기록으로 추정해 채워 둘게요" in text
    assert "✅ 키움 잔고 다시 받음 (11:22)" in text
    assert "삼성전자 손절" in text
    stale = uptime.message(off, on, [], [], 0, off, [])
    assert "아직 못 받았어요" in stale and "아침 브리핑" not in stale and "수익 달력" not in stale


class FakeConn:
    def __init__(self):
        self.deleted = []

    def execute(self, sql, args=()):
        if sql.startswith("DELETE"):
            self.deleted.append(args[0])
        return self


def test_on_start_and_flush(monkeypatch):
    store = {}
    monkeypatch.setattr(uptime.db, "get_setting", lambda conn, key: store.get(key))
    monkeypatch.setattr(uptime.db, "set_setting", lambda conn, key, v: store.__setitem__(key, v))
    downs = []
    monkeypatch.setattr(uptime.health, "record_downtime", lambda conn, off, on, woke: downs.append((off, on, woke)))
    conn = FakeConn()
    on = k(2026, 12, 14, 7, 0)
    # 잠깐(30분) 꺼진 건 조용히
    store[uptime.HEART_KEY] = {"at": (on - timedelta(minutes=30)).isoformat()}
    uptime.on_start(conn, on)
    assert uptime.PENDING_KEY not in store
    # 처음 켤 때(기록 없음)도 조용히
    store.clear()
    uptime.on_start(conn, on)
    assert uptime.PENDING_KEY not in store
    store[uptime.HEART_KEY] = {"at": k(2026, 12, 13, 23, 0).isoformat()}
    uptime.on_start(conn, on)
    assert store[uptime.PENDING_KEY]["off"] == k(2026, 12, 13, 23, 0).isoformat()
    assert downs == [(k(2026, 12, 13, 23, 0), on, False)]  # 주간 앱 점검용으로 꺼진 구간도 적어요

    sent = []
    monkeypatch.setattr(uptime, "compose", lambda c, off, on_, woke=False: "글")
    monkeypatch.setattr(uptime.telegram, "deliver", lambda *a, **kw: sent.append(a[2]) or True)

    class Cfg:
        telegram_bot_token = "t"
        telegram_chat_id = "c"
    # 켜진 지 3분이 안 됐으면 기다리고, 그 뒤엔 밤이어도 보내요
    uptime.flush(Cfg, conn, on + timedelta(minutes=1), on)
    assert sent == [] and not conn.deleted
    uptime.flush(Cfg, conn, on + timedelta(minutes=4), on)
    assert sent == ["글"] and conn.deleted == [uptime.PENDING_KEY]


def test_message_after_sleep():
    from datetime import datetime, timezone
    off = datetime(2026, 12, 24, 1, tzinfo=timezone.utc)
    on = datetime(2026, 12, 24, 5, tzinfo=timezone.utc)
    text = uptime.message(off, on, [], [], 0, None, [], woke=True)
    assert text.startswith("💤 PC가 절전에서 깨어났어요\n약 4시간 잠들어 있었어요")
