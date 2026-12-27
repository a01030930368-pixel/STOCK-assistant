import { describe, expect, it } from "vitest";
import { groupOf, verdict } from "./srTournament";

describe("srTournament", () => {
  it("splits tickers the same way every time", () => {
    expect(groupOf("AAPL")).toBe(groupOf("AAPL"));
    const groups = ["AAPL", "IONQ", "UBER", "INTC", "NOK", "005930", "000660", "TSLA"].map(groupOf);
    expect(groups).toContain("a");
    expect(groups).toContain("b");
  });
  it("passes only when both halves win clearly", () => {
    const win = { held: 700, broken: 300, baseHeld: 500, baseBroken: 500 };
    const tie = { held: 520, broken: 480, baseHeld: 500, baseBroken: 500 };
    const few = { held: 70, broken: 30, baseHeld: 50, baseBroken: 50 };
    expect(verdict({ a: win, b: win }).pass).toBe(true);
    expect(verdict({ a: win, b: tie }).pass).toBe(false);
    expect(verdict({ a: few, b: few }).pass).toBe(false);
  });
});
