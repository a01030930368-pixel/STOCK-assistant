import { describe, expect, it } from "vitest";
import { cellColor, dailyChanges, monthCells, monthSummary, shiftMonth, shortWon, validDay, validMonth, yearSummary } from "./daily";

const rows = [
  { day: "2026-09-30", total: 10_000_000 },
  { day: "2026-10-20", total: 10_200_000 },
  { day: "2026-10-21", total: 10_098_000 },
  { day: "2026-10-22", total: 10_400_940 },
];

describe("daily calendar", () => {
  it("compares each day with the previous record", () => {
    const c = dailyChanges(rows);
    expect(c.get("2026-09-30")?.change).toBeNull();
    expect([c.get("2026-10-21")?.change, c.get("2026-10-21")?.pct]).toEqual([-102_000, -1]);
    expect(c.get("2026-10-22")?.pct).toBe(3);
  });

  it("takes deposits and withdrawals out of the change", () => {
    // 21일에 300만원 출금(친구 몫): 총액은 줄었지만 손익은 아니에요. 22일에 100만원 입금.
    const withFlows = [
      { day: "2026-10-20", total: 10_000_000 },
      { day: "2026-10-21", total: 7_100_000 },
      { day: "2026-10-22", total: 8_171_000 },
    ];
    const flows = new Map([["2026-10-21", -3_000_000], ["2026-10-22", 1_000_000]]);
    const c = dailyChanges(withFlows, flows);
    expect([c.get("2026-10-21")?.change, c.get("2026-10-21")?.pct, c.get("2026-10-21")?.flow]).toEqual([100_000, 1, -3_000_000]);
    expect([c.get("2026-10-22")?.change, c.get("2026-10-22")?.pct]).toEqual([71_000, 1]);
    // 기록이 없는 날(주말)에 뺀 돈도 다음 기록 날에 빼요.
    const gap = [{ day: "2026-10-23", total: 10_000_000 }, { day: "2026-10-26", total: 7_050_000 }];
    expect(dailyChanges(gap, new Map([["2026-10-24", -3_000_000]])).get("2026-10-26")?.change).toBe(50_000);
    expect(monthSummary(withFlows, c, "2026-10", flows)).toMatchObject({ change: 171_000, from: "2026-10-20" });
  });

  it("starts the month on Sunday and shifts months across years", () => {
    const cells = monthCells("2026-10");
    expect(cells.slice(0, 5)).toEqual([null, null, null, null, "2026-10-01"]); // 10월 1일은 목요일
    expect(cells.at(-1)).toBe("2026-10-31");
    expect([shiftMonth("2026-12", 1), shiftMonth("2026-01", -1)]).toEqual(["2027-01", "2025-12"]);
  });

  it("sums the month against last month's final record", () => {
    const c = dailyChanges(rows);
    expect(monthSummary(rows, c, "2026-10")).toEqual({ change: 400_940, pct: 4.01, ups: 2, downs: 1, from: null });
    const fresh = rows.slice(1);
    expect(monthSummary(fresh, dailyChanges(fresh), "2026-10")).toMatchObject({ change: 200_940, from: "2026-10-20" });
    expect(monthSummary(rows, c, "2026-08").change).toBeNull();
  });

  it("colors and shortens", () => {
    expect(cellColor(null)).toBeUndefined();
    expect(cellColor(5)).toBe("rgba(232, 128, 111, 0.76)");
    expect(cellColor(-1.25)).toBe("rgba(134, 168, 230, 0.45)");
    expect([shortWon(250_000), shortWon(-12_345_678), shortWon(8_500)]).toEqual(["+25만", "−1,235만", "+8,500"]);
  });
  it("ignores broken addresses", () => {
    expect(validDay("2026-10-21")).toBe("2026-10-21");
    expect([validDay("abc"), validDay("2026-02-31"), validDay("2026-13-01"), validDay(undefined)]).toEqual([null, null, null, null]);
    expect([validMonth("2026-10"), validMonth("2026-00"), validMonth("2026-1"), validMonth("x")]).toEqual(["2026-10", null, null, null]);
  });
});

describe("yearSummary", () => {
  it("adds month changes, chains month returns and ignores deposits", () => {
    const rows = [
      { day: "2026-10-29", total: 1000 }, { day: "2026-10-31", total: 1100 },
      { day: "2026-11-30", total: 1650 }, { day: "2026-12-31", total: 1485 },
    ];
    const flows = new Map([["2026-11-15", 500]]); // 11월에 500 넣음 → 11월 수익 +50
    const y = yearSummary(rows, dailyChanges(rows, flows), "2026", flows);
    expect(y.change).toBe(100 + 50 - 165);
    expect(y.months.find((m) => m.month === "2026-11")!.pct).toBeCloseTo(4.55, 2);
    expect(y.pct).toBeCloseTo((1.1 * 1.0455 * 0.9 - 1) * 100, 1);
    expect(y.from).toBe("2026-10-29");
    expect(y.months[0].change).toBeNull();
  });
});
