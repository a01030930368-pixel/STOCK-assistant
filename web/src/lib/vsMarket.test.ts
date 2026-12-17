import { describe, expect, it } from "vitest";
import { blend, dayPct, marketDay, marketMonth, shiftDay, spanPct, type Closes } from "./vsMarket";

const kospi: Closes = [["2026-11-30", 100], ["2026-12-01", 101], ["2026-12-02", 99.99], ["2026-12-04", 102]];
const nasdaq: Closes = [["2026-11-27", 200], ["2026-11-30", 202], ["2026-12-01", 200], ["2026-12-03", 210]];

describe("vsMarket", () => {
  it("shiftDay", () => {
    expect(shiftDay("2026-12-01", -1)).toBe("2026-11-30");
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("dayPct: 그날 종가가 없으면 null", () => {
    expect(dayPct(kospi, "2026-12-01")).toBe(1);
    expect(dayPct(kospi, "2026-12-02")).toBe(-1);
    expect(dayPct(kospi, "2026-12-03")).toBeNull();
    expect(dayPct(kospi, "2026-11-30")).toBeNull();
  });

  it("blend", () => {
    expect(blend(1, -1, 0.75)).toBe(0.5);
    expect(blend(null, 2, 0.5)).toBe(1);
    expect(blend(null, null, 0.5)).toBeNull();
  });

  it("marketDay: 나스닥은 하루 전 뉴욕 장", () => {
    // 12/1 한국 → 나스닥 11/30(+1%)
    expect(marketDay(kospi, nasdaq, "2026-12-01", 0.5)).toEqual({ kospi: 1, nasdaq: 1, market: 1 });
    // 12/2 한국 → 나스닥 12/1(−0.99%)
    expect(marketDay(kospi, nasdaq, "2026-12-02", 1).market).toBe(-1);
  });

  it("spanPct", () => {
    expect(spanPct(kospi, "2026-12-01", "2026-12-31")).toBe(2);
    expect(spanPct(kospi, "2027-01-01", "2027-01-31")).toBeNull();
  });

  it("marketMonth", () => {
    const m = marketMonth(kospi, nasdaq, "2026-12-01", "2026-12-31", 0.5, 3, [["2026-12-01", 2], ["2026-12-02", -2], ["2026-12-03", 0.1]]);
    // 코스피 +2%, 나스닥은 뉴욕 11/30~12/30: 11/27 종가 200 → 210 = +5%
    expect(m.kospi).toBe(2);
    expect(m.nasdaq).toBe(5);
    expect(m.market).toBe(3.5);
    expect(m.gap).toBe(-0.5);
    // 12/1 이김(2 > 1), 12/2 짐, 12/3은 코스피 휴장 + 나스닥 12/2 없음 → 비교 안 함
    expect(m).toMatchObject({ wins: 1, days: 2 });
  });
});
