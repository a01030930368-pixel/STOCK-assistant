import { describe, expect, it } from "vitest";
import { hasExpert, opinionTone, rangePos, shares, upside } from "./experts";

describe("experts", () => {
  it("upside", () => {
    expect(upside(130000, 100000)).toBe(30);
    expect(upside(90, 100)).toBe(-10);
    expect(upside(null, 100)).toBeNull();
  });
  it("rangePos clamps", () => {
    expect(rangePos(150, 100, 200)).toBe(50);
    expect(rangePos(50, 100, 200)).toBe(0);
    expect(rangePos(300, 100, 200)).toBe(100);
    expect(rangePos(5, 5, 5)).toBe(50);
  });
  it("shares", () => {
    expect(shares({ buy: 3, hold: 1, sell: 0 })).toEqual({ buy: 75, hold: 25, sell: 0, total: 4 });
  });
  it("opinionTone", () => {
    expect(opinionTone("매수")).toBe("buy");
    expect(opinionTone("Trading Buy")).toBe("");
    expect(opinionTone("Underperform")).toBe("sell");
    expect(opinionTone("Outperform")).toBe("buy");
  });
  it("hasExpert", () => {
    expect(hasExpert(null)).toBe(false);
    expect(hasExpert({ source: "naver", counts: null, target: null, rating: null, reports: [] })).toBe(false);
  });
});
