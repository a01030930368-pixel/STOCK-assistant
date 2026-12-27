import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { entryOf, zones } from "./myEntries";

const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
// 100 → 120으로 오르다 다시 100으로
const candles: Candle[] = Array.from({ length: 80 }, (_, i) => {
  const c = i < 40 ? 100 + i * 0.5 : 120 - (i - 40) * 0.5;
  return { day: day(i), open: c, high: c + 0.2, low: c - 0.2, close: c, volume: 1 };
});

describe("myEntries", () => {
  it("places a buy near the 20-day high and checks 20 days later", () => {
    const e = entryOf(candles, { day: day(39), price: 119.5 });
    expect(e.zone).toBe("high");
    expect(e.after20).not.toBeNull();
    expect(e.after20!).toBeLessThan(0);
  });
  it("too early buys have no position", () => {
    expect(entryOf(candles, { day: day(5), price: 102 }).pos).toBeNull();
  });
  it("groups by zone", () => {
    const z = zones([entryOf(candles, { day: day(39), price: 119.5 }), entryOf(candles, { day: day(59), price: 110 })]);
    expect(z.find((x) => x.zone === "high")!.n).toBe(1);
  });
});
