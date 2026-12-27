import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { calibrate, moveRange } from "./moveRange";

function rw(n: number, seed: number, vol = 0.02): Candle[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    p *= 1 + (r() + r() + r() - 1.5) * 2 * vol;
    return { day: String(i), open: p, high: p, low: p, close: p, volume: 1 };
  });
}

describe("moveRange", () => {
  it("needs enough history", () => {
    expect(moveRange([1, 2, 3], 5)).toBeNull();
  });
  it("wider for longer horizons and shaky stocks", () => {
    const c = rw(600, 7).map((b) => b.close);
    const r5 = moveRange(c, 5)!, r20 = moveRange(c, 20)!;
    expect(r5.lo).toBeLessThan(0);
    expect(r5.hi).toBeGreaterThan(0);
    expect(r20.hi - r20.lo).toBeGreaterThan(r5.hi - r5.lo);
    const calm = moveRange(rw(600, 7, 0.005).map((b) => b.close), 20)!;
    expect(calm.hi - calm.lo).toBeLessThan(r20.hi - r20.lo);
  });
  it("covers about 80% on random prices", () => {
    const cov = calibrate(rw(1500, 11));
    for (let k = 12; k < 30; k++) calibrate(rw(1500, k * 97), cov);
    const rate = cov[20].inside / cov[20].total;
    expect(rate).toBeGreaterThan(0.72);
    expect(rate).toBeLessThan(0.88);
  });
});
