import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { candleOf, cdf, edgeOf, evaluate, forecast, modelBins, passes, rps, skill, stockOf, emptyTable, addSample, samples, type Stock } from "./forecast";

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
// 흔들림이 몰렸다 풀렸다 하는 무작위 차트. plant면 20일 중 싼 쪽에서 오르는 버릇을 일부러 심어요.
function walk(seed: number, plant: boolean, drift = 0): Candle[] {
  const r = rng(seed); let c = 100, v = 0.02; const bars: Candle[] = [];
  for (let i = 0; i < 1000; i++) {
    let ret = v * gauss(r) + (i < 600 ? drift : 0);
    v = Math.sqrt(0.00002 + 0.1 * ret * ret + 0.85 * v * v);
    if (plant && bars.length >= 20) {
      const w = bars.slice(-20); const hi = Math.max(...w.map((b) => b.high)), lo = Math.min(...w.map((b) => b.low));
      ret += 0.006 * (0.5 - (c - lo) / (hi - lo));
    }
    const o = c; c = c * Math.exp(ret);
    bars.push({ day: new Date(Date.UTC(2022, 0, 1) + i * 86400000).toISOString().slice(0, 10), open: o,
      high: Math.max(o, c) * (1 + Math.abs(gauss(r)) * 0.005), low: Math.min(o, c) * (1 - Math.abs(gauss(r)) * 0.005), close: c, volume: 1 });
  }
  return bars;
}
const market = (plant: boolean, n = 120): Stock[] => Array.from({ length: n }, (_, k) => stockOf(`S${k}`, walk(k + 1, plant)));

describe("evaluate", () => {
  it("does not pass on random charts: situation adds nothing over volatility alone", () => {
    const st = market(false);
    const e = evaluate(st, st[0].days[600], 5);
    expect(passes(e)).toBe(false);
    for (const h of e.halves) expect(Math.abs(skill(h, "model", "vol"))).toBeLessThan(0.3);
    // '평소' 예보는 맞아야 해요: 4칸 각각 말한 확률과 실제 비율이 3%p 안
    for (let j = 0; j < 4; j++) expect(Math.abs(e.volBins.said[j] - e.volBins.real[j]) / e.volBins.n).toBeLessThan(0.03);
    expect(Math.abs(e.volStop.said - e.volStop.real) / e.volStop.n).toBeLessThan(0.05);
  }, 60000);
  it("passes when a real habit is planted, and stays calibrated", () => {
    const st = market(true);
    const e = evaluate(st, st[0].days[600], 5);
    expect(passes(e)).toBe(true);
    for (const b of e.up.filter((x) => x.n > 500)) expect(Math.abs(b.real / b.n - b.said / b.n)).toBeLessThan(0.05);
  }, 60000);
});

describe("drift", () => {
  it("does not carry a rising market in the table into the forecast", () => {
    // 표를 만드는 앞 기간엔 꾸준히 오르고, 시험하는 뒤 기간엔 그냥 무작위
    const st = Array.from({ length: 120 }, (_, k) => stockOf(`S${k}`, walk(k + 1, false, 0.003)));
    const e = evaluate(st, st[0].days[620], 5);
    const said = (e.volBins.said[0] + e.volBins.said[1]) / e.volBins.n, real = (e.volBins.real[0] + e.volBins.real[1]) / e.volBins.n;
    expect(Math.abs(said - real)).toBeLessThan(0.06);
  }, 60000);
});

describe("pieces", () => {
  it("rps is 0 for a sure right answer and grows when wrong", () => {
    expect(rps([1, 0, 0, 0], 0)).toBe(0);
    expect(rps([0, 0, 0, 1], 0)).toBe(1);
  });
  it("bins sum to 1 and cdf is monotone", () => {
    const p = new Array(102).fill(1 / 102);
    const b = modelBins(p, 0.1, 10);
    expect(b.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 9);
    expect(cdf(p, -1)).toBeLessThan(cdf(p, 1));
  });
  it("edge rounds to a nice number", () => {
    expect(edgeOf(5.4)).toBe(5);
    expect(edgeOf(8.6)).toBe(10);
  });
  it("finds textbook candles", () => {
    const prev = { day: "a", open: 10, high: 10.2, low: 9.4, close: 9.5, volume: 1 };
    expect(candleOf(prev, { day: "b", open: 9.4, high: 10.3, low: 9.3, close: 10.2, volume: 1 })).toBe("bull"); // 상승 장악형
    expect(candleOf(prev, { day: "b", open: 10, high: 10.025, low: 9, close: 10.02, volume: 1 })).toBe("bull"); // 망치형
    expect(candleOf(prev, { day: "b", open: 10, high: 11, low: 9.995, close: 10.03, volume: 1 })).toBe("bear"); // 유성형
  });
  it("forecast gives 4 bins, a stop chance and a cloud", () => {
    const bars = walk(7, false);
    const t = emptyTable();
    for (let k = 0; k < 20; k++) for (const s of samples(walk(100 + k, false))) addSample(t, s);
    const f = forecast(bars, t)!;
    expect(f.model).toHaveLength(4);
    expect(f.model.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 6);
    expect(f.stop(-f.k)).toBeGreaterThan(f.stop(-3 * f.k));
    expect(f.cloud.reduce((s, x) => s + x.p, 0)).toBeGreaterThan(0.75);
  });
});
