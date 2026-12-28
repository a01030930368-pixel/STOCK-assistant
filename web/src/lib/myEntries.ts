// 내가 산 자리: 산 날까지의 차트만 보고, 그 값이 지난 20일 고점·저점 사이 어디쯤이었는지, 가장 가까운 선과 얼마나 떨어졌는지,
// 그리고 20일 뒤에 어떻게 됐는지를 봐요. 맞히기가 아니라 내 버릇을 보는 거예요.
import type { Candle } from "./candles";
import { findLevels } from "./srLevels";

export type Buy = { day: string; price: number };
export type Entry = {
  day: string; price: number;
  pos: number | null; // 지난 20일 최저 0 ~ 최고 100
  zone: "low" | "mid" | "high" | null;
  support: number | null; resistance: number | null; // 산 값에서 가장 가까운 아래·위 선까지(%)
  after20: number | null; // 20봉 뒤 종가 수익률(%)
  inBand?: boolean | null; // 산 값이 지지·저항 띠 안이었나
};

export function entryOf(candles: Candle[], buy: Buy): Entry {
  const i = candles.findIndex((c) => c.day > buy.day) - 1;
  const at = i === -2 ? candles.length - 1 : i; // 산 날(또는 그 직전 거래일)
  const base: Entry = { day: buy.day, price: buy.price, pos: null, zone: null, support: null, resistance: null, after20: null, inBand: null };
  if (at < 20) return base;
  const past = candles.slice(0, at + 1);
  const w = past.slice(-20);
  const hi = Math.max(...w.map((c) => c.high)), lo = Math.min(...w.map((c) => c.low));
  const pos = hi > lo ? Math.max(0, Math.min(100, ((buy.price - lo) / (hi - lo)) * 100)) : null;
  const lv = findLevels(past, buy.price);
  const below = lv.filter((l) => l.price < buy.price).sort((a, b) => b.price - a.price)[0];
  const above = lv.filter((l) => l.price > buy.price).sort((a, b) => a.price - b.price)[0];
  const later = candles[at + 20];
  return {
    ...base, pos,
    zone: pos === null ? null : pos < 33.4 ? "low" : pos > 66.6 ? "high" : "mid",
    support: below ? (below.price / buy.price - 1) * 100 : null,
    resistance: above ? (above.price / buy.price - 1) * 100 : null,
    after20: later ? (later.close / buy.price - 1) * 100 : null,
    inBand: lv.some((l) => buy.price >= l.zoneLo && buy.price <= l.zoneHi),
  };
}

export type Zone = { zone: "low" | "mid" | "high"; n: number; up: number; avg: number | null };
export function zones(entries: Entry[]): Zone[] {
  return (["low", "mid", "high"] as const).map((zone) => {
    const xs = entries.filter((e) => e.zone === zone && e.after20 !== null).map((e) => e.after20!);
    return { zone, n: xs.length, up: xs.filter((x) => x > 0).length, avg: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null };
  });
}
export const ZONE_LABEL = { low: "20일 중 싼 쪽(아래 1/3)", mid: "가운데", high: "20일 중 비싼 쪽(위 1/3)" } as const;

// 띠 안에서 산 것 vs 띠 밖에서 산 것: 20일 뒤 결과
export type BandSplit = { inside: Omit<Zone, "zone">; outside: Omit<Zone, "zone"> };
export function bandSplit(entries: Entry[]): BandSplit {
  const of = (want: boolean) => {
    const xs = entries.filter((e) => e.inBand === want && e.after20 !== null).map((e) => e.after20!);
    return { n: xs.length, up: xs.filter((x) => x > 0).length, avg: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null };
  };
  return { inside: of(true), outside: of(false) };
}
