import { describe, expect, it } from "vitest";
import { buildBooks, type BookEvent } from "./books";
import { analyze, fromDay, prevAvg, sales, since, waterPages, waterStats } from "./losses";

let n = 0;
const ev = (ticker: string, day: string, side: "buy" | "sell", quantity: number, price: number, over: Partial<BookEvent> = {}): BookEvent => ({
  id: `${ticker}:${day}:${side}:${n++}`, market: ticker === "IONQ" ? "US" : "KR", ticker, name: ticker === "IONQ" ? "아이온큐" : "삼성전자",
  day, time: null, side, quantity, price, fee: null, fillKey: null, entryId: null, note: null, ...over,
});

const books = buildBooks([
  // 아이온큐: 40에 사서 30에 물타기, 손절선(33) 아래인 28에 다 팜 → 손실
  ev("IONQ", "2026-10-01", "buy", 10, 40, { entryId: 1 }),
  ev("IONQ", "2026-10-10", "buy", 10, 30, { entryId: 2 }),
  ev("IONQ", "2026-11-20", "sell", 20, 28),
  // 삼성전자: 일지 없이 사서 3일 만에 이익
  ev("005930", "2026-11-02", "buy", 10, 50000),
  ev("005930", "2026-11-05", "sell", 10, 55000),
], [], "2026-12-15");

describe("waterPages", () => {
  it("finds an add-on buy below the previous average", () => {
    const ionq = books.find((b) => b.ticker === "IONQ")!;
    const water = waterPages(ionq);
    expect(water.size).toBe(1);
    const id = [...water][0];
    expect(prevAvg(ionq, id)).toBe(40);
    expect(waterPages(books.find((b) => b.ticker === "005930")!).size).toBe(0);
  });
});

describe("sales and analyze", () => {
  const list = sales(books, 1400, new Map([[1, 33], [2, 26]]));

  it("tags each realized sale with its habits in won", () => {
    expect(list.map((s) => s.day)).toEqual(["2026-11-05", "2026-11-20"]);
    const i = list.find((s) => s.ticker === "IONQ")!;
    // 평단 35, 28에 20주 → −140달러 × 1400원
    expect(i.pnl).toBe(-140 * 1400);
    expect(i.ret).toBe(-20);
    // 마지막 매수 일지의 손절가(26)보다 위에서 팔았으니 손절선 넘김이 아니에요.
    expect(i.tags).toEqual({ water: true, overStop: false, quick: false, noJournal: false });
    expect(list.find((s) => s.ticker === "005930")!.tags).toEqual({ water: false, overStop: false, quick: true, noJournal: true });
  });

  it("marks selling below the stop written in the buy journal", () => {
    const tagged = sales(books, 1400, new Map([[1, 33]]));
    expect(tagged.find((s) => s.ticker === "IONQ")!.tags.overStop).toBe(true);
  });

  it("builds the headline, habit table, stock map and months", () => {
    const m = analyze(list, "2026-12-15");
    expect(m.loss).toBe(-196000);
    expect(m.gain).toBe(50000);
    expect(m.headline?.text).toBe("손실의 100%는 물타기한 1종목에서 나왔어요");
    expect(m.headline?.names).toEqual(["아이온큐"]);
    const water = m.habits.find((h) => h.key === "water")!;
    expect([water.yes, water.no]).toEqual([{ count: 1, avg: -20 }, { count: 1, avg: 10 }]);
    expect(m.stocks.map((s) => s.name)).toEqual(["아이온큐"]);
    expect(m.months.map((x) => x.month)).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(m.months[4]).toMatchObject({ count: 2, pnl: -146000, cause: "물타기" });
    expect(m.periods[0]).toMatchObject({ label: "1주 안", count: 1, loss: 0 });
    expect(m.markets).toEqual([{ label: "국내", loss: 0, count: 1 }, { label: "미국", loss: -196000, count: 1 }]);
  });

  it("filters by range and has no headline without losses", () => {
    expect(since(list, fromDay("2026-12-15", 1)).map((s) => s.ticker)).toEqual(["IONQ"]);
    expect(analyze(list.filter((s) => s.pnl > 0), "2026-12-15").headline).toBeNull();
  });
});

describe("waterStats", () => {
  it("compares closed books with and without averaging down", () => {
    const s = waterStats(books);
    expect([s.total, s.wins, s.otherCount, s.otherAvg]).toEqual([1, 0, 1, 10]);
    expect(s.recent).toEqual([{ key: "US:IONQ:2026-11-20", name: "아이온큐", returnPct: -20 }]);
  });
});
