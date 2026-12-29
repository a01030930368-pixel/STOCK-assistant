import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { evaluate, passes, skill, stockOf } from "./forecast";
import { keyV2, labelsV2, withV2 } from "./forecast2";

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
// 무작위 차트. plant면 1년 성적이 좋았던 종목이 계속 조금씩 오르는 '모멘텀' 버릇을 심어요.
function walk(seed: number, plant: boolean): Candle[] {
  const r = rng(seed); let c = 100, v = 0.02; const bars: Candle[] = [];
  for (let i = 0; i < 1000; i++) {
    let ret = v * gauss(r);
    v = Math.sqrt(0.00002 + 0.1 * ret * ret + 0.85 * v * v);
    if (plant && bars.length > 250) ret += 0.004 * Math.sign(bars[bars.length - 21].close / bars[bars.length - 250].close - 1);
    const o = c; c = c * Math.exp(ret);
    bars.push({ day: new Date(Date.UTC(2022, 0, 1) + i * 86400000).toISOString().slice(0, 10), open: o,
      high: Math.max(o, c) * 1.004, low: Math.min(o, c) * 0.996, close: c, volume: 1000 * (1 + r()) });
  }
  return bars;
}
const market = (plant: boolean) => withV2(Array.from({ length: 120 }, (_, k) => stockOf(`S${k}`, walk(k + 1, plant)))).stocks;

describe("forecast v2", () => {
  it("does not pass on random charts", () => {
    const st = market(false);
    const e = evaluate(st, st[0].days[600], 5);
    expect(passes(e)).toBe(false);
    for (const h of e.halves) expect(Math.abs(skill(h, "model", "vol"))).toBeLessThan(0.3);
  }, 60000);
  it("passes when momentum is planted", () => {
    const st = market(true);
    expect(passes(evaluate(st, st[0].days[600], 5))).toBe(true);
  }, 60000);
  it("labels keys", () => {
    const k = keyV2({ mom: 0.5, rev: -0.1, ev: 1 }, { mom: [0, 0.2], rev: [-0.02, 0.02] }, "down");
    expect(labelsV2(k)).toEqual(["1년 성적 상위 1/3", "지난 1주 많이 내림", "시장 내림 흐름", "최근 큰 사건 날 오름"]);
  });
});
