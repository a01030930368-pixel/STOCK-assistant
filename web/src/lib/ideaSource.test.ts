import { describe, expect, it } from "vitest";
import { bySource } from "./ideaSource";
import type { Book } from "./books";

const book = (ticker: string, end: string | null, returnPct: number | null, start = "2026-03-01") =>
  ({ key: ticker + end, ticker, end, start, returnPct, market: "US", name: ticker, pages: [] } as unknown as Book);

describe("bySource", () => {
  it("끝난 권과 진행 중인 권을 나눠 출처별 평균을 내요", () => {
    const books = [book("A", "2026-05-01", 10), book("A", "2026-08-01", -4), book("B", null, -20), book("C", "2026-06-01", 5), book("D", "2026-06-01", 50)];
    const src = new Map([["A", "reels"], ["B", "reels"], ["C", "self"]] as const);
    const rows = bySource(books, new Map(src));
    expect(rows.map((r) => r.key)).toEqual(["reels", "self"]);
    expect(rows[0]).toMatchObject({ stocks: 2, closed: 2, closedAvg: 3, wins: 1, open: 1, openAvg: -20 });
    expect(rows[1]).toMatchObject({ closed: 1, closedAvg: 5, open: 0, openAvg: null });
  });
  it("연도를 주면 그해에 끝났거나 그해까지 들고 있는 권만 세요", () => {
    const books = [book("A", "2025-05-01", 10), book("A", "2026-02-01", -4), book("A", null, 7, "2027-01-02")];
    const rows = bySource(books, new Map([["A", "news"]]), 2026);
    expect(rows[0]).toMatchObject({ closed: 1, closedAvg: -4, open: 0 });
  });
});
