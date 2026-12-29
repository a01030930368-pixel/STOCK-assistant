// 가격 예상 2차 재료: 차트 모양 대신 연구에서 효과가 보고된 것들로 칸을 나눠요.
// - 12개월 모멘텀, 1주 수익률: 같은 날 같은 시장(국내·미국) 종목들 사이에서 아래·가운데·위 1/3
// - 시장 흐름: 앱에 있는 그 시장 종목들의 하루 수익률 평균으로 만든 지수가 60일 평균 위인지
// - 큰 사건 날 방향(실적 발표 같은 날 대신)
import type { Raw, Stock } from "./forecast";

export type Market = "KR" | "US";
export const marketOfTicker = (t: string): Market => (/^\d{6}$/.test(t) ? "KR" : "US");
export type Cuts = { mom: [number, number]; rev: [number, number] };
export type Ctx = { cuts: Record<Market, Cuts | null>; mkt: Record<Market, "up" | "down"> }; // 가장 최근 날 기준(지금 예보에 써요)

const tri = (v: number, [a, b]: [number, number]) => (v < a ? "low" : v > b ? "high" : "mid");
export const keyV2 = (x: Raw, cuts: Cuts | null, mkt: "up" | "down") =>
  `m:${cuts ? tri(x.mom, cuts.mom) : "mid"}|r:${cuts ? tri(x.rev, cuts.rev) : "mid"}|k:${mkt}|e:${x.ev}`;

export const V2_LABEL = {
  mom: { low: "1년 성적 하위 1/3", mid: "1년 성적 가운데", high: "1년 성적 상위 1/3" },
  rev: { low: "지난 1주 많이 내림", mid: "지난 1주 보통", high: "지난 1주 많이 오름" },
  mkt: { up: "시장 오름 흐름", down: "시장 내림 흐름" },
  ev: { "1": "최근 큰 사건 날 오름", "0": "최근 큰 사건 없음", "-1": "최근 큰 사건 날 내림" },
} as const;
export function labelsV2(key: string): string[] {
  const m = Object.fromEntries(key.split("|").map((p) => p.split(":"))) as Record<string, string>;
  return [V2_LABEL.mom[m.m as "low"], V2_LABEL.rev[m.r as "low"], V2_LABEL.mkt[m.k as "up"], V2_LABEL.ev[m.e as "0"]];
}

function cutsOf(xs: number[]): [number, number] {
  const s = [...xs].sort((a, b) => a - b);
  return [s[Math.floor(s.length / 3)], s[Math.floor((s.length * 2) / 3)]];
}

const MIN_CROSS = 20; // 그날 같은 시장 종목이 이만큼은 있어야 1/3로 나눠요

// 모든 종목의 표본에 2차 칸을 붙인 새 목록과, 가장 최근 날의 기준값을 돌려줘요.
export function withV2(stocks: Stock[]): { stocks: Stock[]; ctx: Ctx } {
  // 1) 시장 지수: 날마다 그 시장 종목들의 하루 로그수익률 평균을 누적
  const daily: Record<Market, Map<string, { s: number; n: number }>> = { KR: new Map(), US: new Map() };
  for (const st of stocks) {
    const m = daily[marketOfTicker(st.ticker)];
    for (let i = 1; i < st.closes.length; i++) {
      const r = Math.log(st.closes[i] / st.closes[i - 1]);
      if (!Number.isFinite(r) || Math.abs(r) > 0.5) continue; // 액면분할 같은 튀는 값은 빼요
      const e = m.get(st.days[i]) ?? { s: 0, n: 0 };
      e.s += r; e.n++; m.set(st.days[i], e);
    }
  }
  const trend: Record<Market, Map<string, "up" | "down">> = { KR: new Map(), US: new Map() };
  const lastMkt: Ctx["mkt"] = { KR: "up", US: "up" };
  for (const mk of ["KR", "US"] as const) {
    const days = [...daily[mk].keys()].sort();
    let lvl = 0; const hist: number[] = [];
    for (const d of days) {
      const e = daily[mk].get(d)!;
      lvl += e.s / e.n; hist.push(lvl);
      const w = hist.slice(-60);
      const st = lvl >= w.reduce((a, b) => a + b, 0) / w.length ? "up" : "down";
      trend[mk].set(d, st); lastMkt[mk] = st;
    }
  }
  // 2) 같은 날 같은 시장 종목들 사이의 1/3 기준
  const byDay: Record<Market, Map<string, { mom: number[]; rev: number[] }>> = { KR: new Map(), US: new Map() };
  for (const st of stocks) {
    const m = byDay[marketOfTicker(st.ticker)];
    for (const s of st.s) {
      const e = m.get(s.day) ?? { mom: [], rev: [] };
      e.mom.push(s.x.mom); e.rev.push(s.x.rev); m.set(s.day, e);
    }
  }
  const cutCache: Record<Market, Map<string, Cuts | null>> = { KR: new Map(), US: new Map() };
  const cutOn = (mk: Market, day: string): Cuts | null => {
    const c = cutCache[mk];
    if (c.has(day)) return c.get(day)!;
    const e = byDay[mk].get(day);
    const v = e && e.mom.length >= MIN_CROSS ? { mom: cutsOf(e.mom), rev: cutsOf(e.rev) } : null;
    c.set(day, v);
    return v;
  };
  const out = stocks.map((st) => {
    const mk = marketOfTicker(st.ticker);
    return { ...st, s: st.s.map((s) => ({ ...s, key: keyV2(s.x, cutOn(mk, s.day), trend[mk].get(s.day) ?? "up") })) };
  });
  // 지금 예보용 기준: 각 시장에서 표본이 가장 최근에 MIN_CROSS개 넘게 모인 날. 표본은 20일 뒤를 알아야 해서
  // 한 달쯤 전 기준이에요. 1/3 기준은 천천히 변하니 그대로 써요.
  const lastCuts = (mk: Market): Cuts | null => {
    const days = [...byDay[mk].keys()].sort().reverse();
    for (const d of days) { const c = cutOn(mk, d); if (c) return c; }
    return null;
  };
  return { stocks: out, ctx: { cuts: { KR: lastCuts("KR"), US: lastCuts("US") }, mkt: lastMkt } };
}
