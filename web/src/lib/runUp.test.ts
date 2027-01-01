import { describe, expect, it } from "vitest";
import { runUp } from "./runUp";
import type { Candle } from "./candles";

const series = (closes: number[]): Candle[] => closes.map((close, i) => ({ day: `d${i}`, open: close, high: close, low: close, close, volume: 1 }));

describe("runUp", () => {
  it("기록이 짧으면 안 보여요", () => {
    expect(runUp(series(Array(30).fill(10)), null)).toBeNull();
  });
  it("조용하다가 최근 한 달에 크게 오르면 hot", () => {
    const flat = Array.from({ length: 230 }, (_, i) => 10 + (i % 5) * 0.1);
    const jump = Array.from({ length: 22 }, (_, i) => 10 + i * 0.5);
    const r = runUp(series([...flat, ...jump]), null)!;
    expect(r.rangeLabel).toBe("1년");
    expect(r.moves.map((m) => m.label)).toEqual(["1주", "1달", "3달"]);
    expect(r.moves[1].pct).toBeGreaterThan(90);
    expect(r.pos).toBe(1);
    expect(r.monthRank).toBe(100);
    expect(r.warn).toBe("hot");
  });
  it("범위 가운데면 경고 없음, 지금 가격을 주면 그걸로 계산", () => {
    const wave = Array.from({ length: 120 }, (_, i) => 10 + 2 * Math.sin(i / 8));
    const r = runUp(series(wave), 10)!;
    expect(r.rangeLabel).toBe("6달");
    expect(r.price).toBe(10);
    expect(r.pos).toBeGreaterThan(0.3);
    expect(r.pos).toBeLessThan(0.7);
    expect(r.warn).toBeNull();
  });
});
