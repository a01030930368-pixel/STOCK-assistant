import { describe, expect, it } from "vitest";
import { findDates, parseRevisit, shortRevisit } from "./revisit";

describe("findDates", () => {
  it("finds the user's memo dates in the next year", () => {
    const t = "내년 1/4에 의무적으로 들어간 펀드 자금이 빠져나간다는데, 1/4 이후에도 어떻게 반응하는지 봐야겠다. 또 1/6~1/9까지 CES";
    expect(findDates(t, "2026-12-31")).toEqual(["2027-01-04", "2027-01-06", "2027-01-09"]);
  });
  it("reads 월 일, full dates and ranges across months", () => {
    expect(findDates("3월 5일 실적, 2027-04-30 마감, 1/30~2/2", "2027-01-10")).toEqual(["2027-03-05", "2027-04-30", "2027-01-30", "2027-02-02"]);
  });
  it("skips quarters, fractions inside numbers and past full dates", () => {
    expect(findDates("1/4분기 실적 좋음, 2026-12-01에 샀음, 12/20/30", "2026-12-31")).toEqual([]);
  });
  it("drops impossible days", () => {
    expect(findDates("2/30 그리고 13/1", "2027-01-01")).toEqual([]);
  });
});

describe("parseRevisit", () => {
  it("keeps valid later days once, sorted", () => {
    expect(parseRevisit("2027-01-09,2027-01-04,2027-01-04,2026-12-01,2027-02-30,x", "2026-12-31")).toEqual(["2027-01-04", "2027-01-09"]);
  });
});

describe("shortRevisit", () => {
  it("adds the year only when far away or in a past year", () => {
    expect(shortRevisit("2027-01-04", "2027-01-01")).toBe("1/4");
    expect(shortRevisit("2027-01-04", "2026-12-31")).toBe("1/4");
    expect(shortRevisit("2028-03-01", "2026-12-31")).toBe("2028.3/1");
    expect(shortRevisit("2026-12-20", "2027-01-05")).toBe("2026.12/20");
  });
});
