import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { buyHabits, gradeBuys } from "./practiceGrade";

const bars = (closes: number[]): Candle[] => closes.map((c, i) => ({
  day: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000,
}));

describe("gradeBuys", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + 10 * Math.sin(i / 6) + i * 0.05);
  const c = bars(closes);
  it("adds state and the 5-bar result", () => {
    const [g] = gradeBuys(c, [{ day: c[80].day, price: c[80].close }]);
    expect(g.state).not.toBeNull();
    expect(g.after).toBeCloseTo((c[85].close / c[80].close - 1) * 100, 6);
    expect(g.hit).toBe(c[85].close > c[80].close);
  });
  it("leaves result empty when 5 bars have not passed, and state empty with too little history", () => {
    const [late] = gradeBuys(c, [{ day: c[117].day, price: c[117].close }]);
    expect(late.after).toBeNull();
    expect(late.hit).toBeNull();
    const [early] = gradeBuys(c, [{ day: c[10].day, price: c[10].close }]);
    expect(early.state).toBeNull();
  });
  it("groups buys and only notes gaps with enough samples", () => {
    const g = gradeBuys(c, Array.from({ length: 40 }, (_, k) => ({ day: c[65 + k].day, price: c[65 + k].close })));
    const h = buyHabits(g);
    expect(h.map((x) => x.title)).toEqual(["지지·저항 띠", "20일 중 위치", "흐름"]);
    const total = h[0].groups.reduce((s, x) => s + x.n, 0);
    expect(total).toBe(g.filter((x) => x.state && x.after !== null).length);
  });
});
