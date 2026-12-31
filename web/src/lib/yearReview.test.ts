import { describe, expect, it } from "vitest";
import { buildBooks, type BookEvent, type BookNote } from "./books";
import { sales } from "./losses";
import { yearReview } from "./yearReview";

let n = 0;
const ev = (ticker: string, day: string, side: "buy" | "sell", quantity: number, price: number, over: Partial<BookEvent> = {}): BookEvent => ({
  id: `${ticker}:${day}:${side}:${n++}`, market: ticker === "IONQ" ? "US" : "KR", ticker, name: ticker === "IONQ" ? "아이온큐" : ticker === "005930" ? "삼성전자" : "SK하이닉스",
  day, time: null, side, quantity, price, fee: null, fillKey: null, entryId: null, note: null, ...over,
});

const books = buildBooks([
  ev("IONQ", "2026-10-01", "buy", 10, 40, { entryId: 1 }),
  ev("IONQ", "2026-10-10", "buy", 10, 30, { entryId: 2 }),
  ev("IONQ", "2026-11-20", "sell", 20, 28),
  ev("005930", "2026-11-02", "buy", 10, 50000),
  ev("005930", "2026-11-05", "sell", 10, 55000),
  ev("000660", "2025-12-20", "buy", 1, 100000),
  ev("000660", "2026-12-01", "buy", 1, 120000),
], [{ market: "KR", ticker: "000660", name: "SK하이닉스", quantity: 2, avgPrice: 110000, pnlPct: 5 }], "2026-12-31");

describe("yearReview", () => {
  const list = sales(books, 1400, new Map([[1, 33]]));
  const ionq = books.find((b) => b.ticker === "IONQ")!;
  const notes: BookNote[] = [
    { id: 1, market: "US", ticker: "IONQ", day: "2026-10-05", body: "", edited: "", verdict: "wrong" },
    { id: 2, market: "US", ticker: "IONQ", day: "2026-10-06", body: "", edited: "", verdict: "right" },
    { id: 3, market: "US", ticker: "IONQ", day: "2025-10-06", body: "", edited: "", verdict: "right" },
  ];
  const r = yearReview("2026", books, list, new Map([[ionq.key, { followed_rules: false }]]), notes);

  it("counts this year's trades only", () => {
    expect([r.buys, r.sells, r.stocks]).toEqual([4, 2, 3]);
    expect([r.wins, r.sold]).toEqual([1, 2]);
    expect(r.realized).toBe(50000 - 140 * 1400);
  });
  it("ranks best and worst by realized won", () => {
    expect(r.best.map((x) => x.name)).toEqual(["삼성전자"]);
    expect(r.worst.map((x) => [x.name, x.ret])).toEqual([["아이온큐", -20]]);
  });
  it("lists most bought, habits, rules, water and memo verdicts", () => {
    expect(r.bought[0]).toEqual({ name: "아이온큐", ticker: "IONQ", count: 2 });
    expect(r.habits[0].key).toBe("water");
    expect(r.rules).toEqual({ kept: 0, total: 1 });
    expect(r.water).toEqual({ total: 1, wins: 0 });
    expect(r.memos).toEqual({ right: 1, half: 0, wrong: 1 });
    expect(r.longest).toEqual({ name: "아이온큐", bookKey: ionq.key, days: 50 });
  });
});
