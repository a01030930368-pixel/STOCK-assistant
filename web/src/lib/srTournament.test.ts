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

import { candidates, cluster, compete, emptyTournament, longWicks, RULES } from "./srTournament";
import type { Candle } from "./candles";

function walk(seed: number, n = 700): Candle[] {
  let x = seed, p = 100;
  const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const o = p;
    p = p * Math.exp((rnd() - 0.5) * 0.04);
    const hi = Math.max(o, p) * (1 + rnd() * 0.015), lo = Math.min(o, p) * (1 - rnd() * 0.015);
    const d = new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    out.push({ day: d, open: o, high: hi, low: lo, close: p, volume: 1000 + rnd() * 1000 });
  }
  return out;
}

describe("srTournament v2 rules", () => {
  it("clusters nearby prices and drops lonely ones", () => {
    expect(cluster([100, 100.5, 101, 120], 0.02)).toEqual([100.5]);
    expect(cluster([100, 120], 0.02, 1)).toEqual([100, 120]);
  });
  it("finds long wick tips only", () => {
    const c = (o: number, h: number, l: number, cl: number): Candle => ({ day: "2026-01-01", open: o, high: h, low: l, close: cl, volume: 1 });
    expect(longWicks([c(100, 101, 90, 101)], 0.01)).toEqual([90]);
    expect(longWicks([c(100, 112, 99.5, 100.5)], 0.01)).toEqual([112]);
    expect(longWicks([c(100, 106, 94, 105)], 0.01)).toEqual([]);
  });
  it("every rule gives finite candidates", () => {
    const w = walk(7);
    for (const r of RULES) for (const v of candidates(r.key, w)) expect(Number.isFinite(v)).toBe(true);
    expect(candidates("avgCost", w)).toHaveLength(1);
  });
  it("shows no edge on random walks, also in the 3-day test", () => {
    const t = emptyTournament(), f = emptyTournament();
    for (let k = 1; k <= 24; k++) compete(`R${k}`, walk(k * 97), t, 10, 60, f);
    for (const x of [t, f]) for (const r of RULES) expect(verdict(x[r.key]).pass).toBe(false);
    expect(f.closePivot.a.held + f.closePivot.a.broken + f.closePivot.b.held + f.closePivot.b.broken).toBeGreaterThan(0);
  });
});
