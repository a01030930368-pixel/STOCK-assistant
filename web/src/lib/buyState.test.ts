import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { buyState, stopText, zoneText } from "./buyState";

// 100 근처에서 오르내리다 98에서 여러 번 꺾인 차트
function chart(): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < 200; i++) {
    const c = 104 + 6 * Math.sin(i / 6);
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    out.push({ day: d, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1000 });
  }
  return out;
}

describe("buyState", () => {
  const cs = chart();
  const day = cs[150].day;
  it("finds the band the buy was in and where the stop sits", () => {
    const low = Math.min(...cs.slice(0, 151).map((c) => c.low));
    const s = buyState(cs, day, low + 0.1, low * 0.97)!;
    expect(s).not.toBeNull();
    expect(s.band?.kind).toBe("in");
    expect(s.stop?.where).toBe("below");
    expect(stopText(s.stop!)).toContain("띠");
    expect(zoneText(s)).toMatch(/싼 쪽|가운데|비싼 쪽/);
  });
  it("needs 60 bars and a sane stop", () => {
    expect(buyState(cs.slice(0, 30), cs[29].day, 100, 95)).toBeNull();
    expect(buyState(cs, day, 104, null)?.stop).toBeNull();
    expect(buyState(cs, day, 104, 120)?.stop).toBeNull();
  });
});
