import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { analyze, findLevels, gradeMark, pivots, trendOf } from "./srLevels";

// 100 근처에서 세 번 바닥을 찍고 120 근처에서 두 번 막힌 가짜 차트
function wave(points: number[], step = 10): Candle[] {
  const out: Candle[] = [];
  let d = new Date("2025-01-01");
  for (let k = 0; k < points.length - 1; k++) {
    for (let s = 0; s < step; s++) {
      const c = points[k] + ((points[k + 1] - points[k]) * s) / step;
      out.push({ day: d.toISOString().slice(0, 10), open: c, high: c * 1.01, low: c * 0.99, close: c, volume: 1000 });
      d = new Date(d.getTime() + 86400000);
    }
  }
  return out;
}

describe("srLevels", () => {
  const bars = wave([110, 100, 120, 100.5, 119, 99.8, 112]);

  it("finds pivots", () => {
    const p = pivots(bars);
    expect(p.filter((x) => x.kind === "low").length).toBe(3);
    expect(p.filter((x) => x.kind === "high").length).toBe(2);
  });

  it("clusters the 100 lows and the 120 highs", () => {
    const lv = findLevels(bars);
    const sup = lv.find((l) => Math.abs(l.price - 100) < 2)!;
    const res = lv.find((l) => Math.abs(l.price - 120) < 2)!;
    expect(sup.touches.length).toBe(3);
    expect(sup.side).toBe("support");
    expect(res.touches.length).toBe(2);
    expect(res.side).toBe("resistance");
    expect(sup.held).toBe(3);
    expect(sup.score).toBeGreaterThan(res.score);
  });

  it("summarises nearest levels", () => {
    const a = analyze(bars)!;
    expect(Math.abs(a.support!.price / 99 - 1)).toBeLessThan(0.01);
    expect(Math.abs(a.resistance!.price / 121 - 1)).toBeLessThan(0.01);
    expect(a.summary).toContain("지지");
  });

  it("trend", () => {
    expect(trendOf(wave([100, 200], 100)).dir).toBe("up");
    expect(trendOf(wave([200, 100], 100)).dir).toBe("down");
  });

  it("grades a drawn line", () => {
    const lv = findLevels(bars);
    const g = gradeMark(bars, "support", 99, null, lv);
    expect(g.touches).toBe(3);
    expect(g.match).not.toBeNull();
    expect(gradeMark(bars, "support", 80, null, lv).touches).toBe(0);
  });
});
