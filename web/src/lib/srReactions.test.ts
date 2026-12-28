import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { bandNow, bandOpacity, reactions, reactionSummary } from "./srReactions";

const c = (day: string, o: number, h: number, l: number, cl: number): Candle => ({ day, open: o, high: h, low: l, close: cl, volume: 1 });

describe("srReactions", () => {
  // 지지 띠 98~102
  const bars = [
    c("2026-01-01", 110, 111, 108, 109),
    c("2026-01-02", 109, 109.5, 99, 106), // 위에서 내려와 아래꼬리 달고 띠 위 마감
    c("2026-01-03", 106, 108, 105, 107),
    c("2026-01-04", 107, 108, 104, 105),
    c("2026-01-05", 105, 106, 103, 104),
    c("2026-01-06", 104, 104.5, 96, 97), // 종가로 띠 아래(뚫림)
    c("2026-01-07", 97, 97.5, 95, 96),
    c("2026-01-08", 96, 97, 94, 95),
  ];
  it("records each entry into the band, newest first", () => {
    const rs = reactions(bars, 98, 102);
    expect(rs.map((r) => r.day)).toEqual(["2026-01-06", "2026-01-02"]);
    expect(rs[1]).toMatchObject({ from: "above", close: "back", wick: true, after3: "back", text: "아래꼬리 달고 띠 위에서 마감", afterText: "3일 뒤 띠 위" });
    expect(rs[0]).toMatchObject({ from: "above", close: "beyond", text: "종가로 띠 아래 마감(뚫림)", after3: null, afterText: null });
    expect(reactionSummary(rs)).toEqual({ n: 2, back: 1, back3: 1, n3: 1 });
  });
  it("reads entries from below as resistance tests", () => {
    const up = [c("2026-01-01", 90, 92, 89, 91), c("2026-01-02", 91, 101, 90, 93), c("2026-01-03", 93, 94, 92, 93)];
    expect(reactions(up, 98, 102)[0]).toMatchObject({ from: "below", close: "back", wick: true, text: "윗꼬리 달고 띠 아래에서 마감" });
  });
  it("finds the band we are in and darkens with touches", () => {
    const lv = [{ zoneLo: 98, zoneHi: 102 }, { zoneLo: 118, zoneHi: 122 }] as never;
    expect(bandNow(lv, bars[7], 120)).toEqual({ zoneLo: 118, zoneHi: 122 });
    expect(bandNow(lv, bars[7], 110)).toBeNull();
    expect(bandOpacity(6)).toBeGreaterThan(bandOpacity(2));
    expect(bandOpacity(50)).toBeLessThanOrEqual(0.36);
  });
});
