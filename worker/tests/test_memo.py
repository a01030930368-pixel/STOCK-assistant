from datetime import date

from app import bot, commands, memo
from app.memo import Stock

ION = Stock("US", "IONQ", "아이온큐")
SAM = Stock("KR", "005930", "삼성전자")
SK = Stock("KR", "000660", "SK하이닉스")
STOCKS = [ION, SAM, SK]


def test_parse_memo_command():
    assert commands.parse("/메모 아이온큐 x") == "memo"
    assert commands.parse("/memo@MyBot x") == "memo"
    assert memo.body_of("/메모  아이온큐 1/4 볼 것 ") == "아이온큐 1/4 볼 것"
    assert memo.body_of("/메모") == ""


def test_match_stock_by_name_code_and_spacing():
    assert memo.match_stock("아이온큐 1/4 이후 반응", STOCKS) == (ION, "1/4 이후 반응")
    assert memo.match_stock("ionq 좋다", STOCKS) == (ION, "좋다")
    assert memo.match_stock("SK 하이닉스 HBM 증설", STOCKS) == (SK, "HBM 증설")
    assert memo.match_stock("005930", STOCKS) == (SAM, "")
    assert memo.match_stock("CES에서 새 칩 공개", STOCKS) == (None, "CES에서 새 칩 공개")


def test_find_dates_same_as_web():
    t = "내년 1/4에 펀드 자금이 빠져나간다는데, 1/4 이후 반응. 또 1/6~1/9 CES, 1/4분기 실적"
    assert memo.find_dates(t, date(2026, 12, 31)) == [date(2027, 1, 4), date(2027, 1, 6), date(2027, 1, 9)]
    assert memo.find_dates("3월 5일, 2027-04-30, 2/30", date(2027, 1, 10)) == [date(2027, 3, 5), date(2027, 4, 30)]


def test_saved_text_and_buttons():
    t = memo.saved_text(ION, 33.24, 18.9, [date(2027, 1, 4)])
    assert "📝 <b>아이온큐</b> 일기장에 넣었어요" in t and "지금 $33.24 · 수익률 +18.9%" in t and "다시 볼 날: 1/4" in t
    kb = memo.buttons(STOCKS)
    assert [b["text"] for b in kb[0]] == ["아이온큐", "삼성전자"] and kb[-1][0]["callback_data"] == memo.CANCEL
    assert memo.picked("memo:KR:005930", STOCKS) == SAM
    assert memo.picked(memo.CANCEL, STOCKS) is None


class FakeDb:
    def __init__(self, monkeypatch):
        self.settings, self.notes = {}, []
        monkeypatch.setattr("app.bot.db.memo_stocks", lambda conn: ([("US", "IONQ", "아이온큐")], [("US", "IONQ", "아이온큐"), ("KR", "005930", "삼성전자")]))
        monkeypatch.setattr("app.bot.db.memo_price", lambda conn, t: (33.24, 18.9) if t == "IONQ" else (70000.0, None))
        monkeypatch.setattr("app.bot.db.add_book_note", lambda conn, m, t, d, b, r: self.notes.append((m, t, d, b, r)) or 1)
        monkeypatch.setattr("app.bot.db.get_setting", lambda conn, k: self.settings.get(k))
        monkeypatch.setattr("app.bot.db.set_setting", lambda conn, k, v: self.settings.__setitem__(k, v))


def test_memo_with_name_saves_with_revisit(monkeypatch):
    f = FakeDb(monkeypatch)
    text, kb = bot.memo_reply(None, "/메모 아이온큐 1/4 이후 반응 볼 것", date(2026, 12, 31))
    assert kb is None and "아이온큐" in text and "1/4" in text
    assert f.notes == [("US", "IONQ", date(2026, 12, 31), "1/4 이후 반응 볼 것", [date(2027, 1, 4)])]


def test_memo_without_name_asks_then_button_saves(monkeypatch):
    f = FakeDb(monkeypatch)
    day = date(2026, 12, 31)
    text, kb = bot.memo_reply(None, "/메모 CES 반응 좋음", day)
    assert text.startswith(memo.ASK) and kb[0][0]["callback_data"] == "memo:US:IONQ" and f.notes == []
    out = bot.memo_pick(None, "memo:US:IONQ", day)
    assert "아이온큐" in out and f.notes[0][3] == "CES 반응 좋음"
    assert "맡아 둔 메모가 없어요" in bot.memo_pick(None, "memo:US:IONQ", day)


def test_memo_without_name_then_typed_name(monkeypatch):
    f = FakeDb(monkeypatch)
    day = date(2026, 12, 31)
    bot.memo_reply(None, "/메모 HBM 증설 소식", day)
    assert bot.memo_named(None, "요즘 시장 어때?", day) is None  # 질문은 AI로
    assert "삼성전자" in bot.memo_named(None, "삼성전자", day)
    assert f.notes[0][:2] == ("KR", "005930") and f.notes[0][3] == "HBM 증설 소식"
    assert bot.memo_named(None, "삼성전자", day) is None


def test_cancel_and_help(monkeypatch):
    f = FakeDb(monkeypatch)
    day = date(2026, 12, 31)
    assert bot.memo_reply(None, "/메모", day) == (memo.HELP, None)
    bot.memo_reply(None, "/메모 뭔가", day)
    assert bot.memo_pick(None, memo.CANCEL, day) == "메모를 취소했어요." and f.notes == []
