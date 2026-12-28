// 선의 다른 쓸모 시험: "튕김"은 못 맞혔으니, 선이 다른 걸 맞히는지 같은 방식(과거만 보고 선을 찾고, 그 뒤를 셈)으로 시험해요.
// 1) 돌파: 위 선을 거래량과 함께 종가로 넘은 날 → 20일 뒤 올라 있었나 (비교: 선 없이 거래량 많이 오른 날)
// 2) 이탈: 아래 선을 거래량과 함께 종가로 깬 날 → 20일 뒤 내려 있었나 (비교: 선 없이 거래량 많이 내린 날)
// 3) 멈칫: 선에 닿은 뒤 5일 동안 움직인 폭이 그 종목 보통 폭보다 작았나 (비교: 같은 거리의 아무 값에 닿았을 때)
// 4) 손절 털림: 선 바로 아래(위)에 손절을 두면 20일 안에 걸렸나 (비교: 같은 거리의 아무 값에 둔 손절) — 덜 걸려야 이김
// 종목은 두 무리로 나눠, 두 무리 모두에서 이긴 것만 통과예요.
import type { Candle } from "./candles";
import { findLevels, LOOKBACK, tolOf } from "./srLevels";
import { groupOf } from "./srTournament";

export type SignalKey = "breakUp" | "breakDown" | "pause" | "stop" | "nearHigh";
export const SIGNALS: { key: SignalKey; name: string; text: string; lowerWins?: boolean; mean?: boolean }[] = [
  { key: "breakUp", name: "위 선 돌파", text: "여러 번 닿았던 위 선을 거래량 1.5배 이상과 함께 종가로 넘은 날, 20일 뒤 평균 수익률", mean: true },
  { key: "breakDown", name: "아래 선 이탈", text: "여러 번 닿았던 아래 선을 거래량 1.5배 이상과 함께 종가로 깬 날, 20일 뒤 평균 수익률(더 내려야 맞힌 것)", mean: true, lowerWins: true },
  { key: "pause", name: "선 근처 멈칫", text: "선에 닿은 뒤 5일 동안 움직인 폭이 그 종목 보통 폭보다 작았던 비율" },
  { key: "stop", name: "선 아래 손절", text: "선 바로 너머에 손절을 두었을 때 20일 안에 걸린 비율(낮을수록 좋아요)", lowerWins: true },
  { key: "nearHigh", name: "52주 고점 근처", text: "종가가 1년 최고가의 95% 이상인 날, 20일 뒤 평균 수익률(비교: 그 밖의 날)", mean: true },
];

export type Tally = { hit: number; n: number; baseHit: number; baseN: number; sum?: number; sq?: number; baseSum?: number; baseSq?: number };
export type Signals = Record<SignalKey, { a: Tally; b: Tally }>;
export function emptySignals(): Signals {
  const z = (): Tally => ({ hit: 0, n: 0, baseHit: 0, baseN: 0, sum: 0, sq: 0, baseSum: 0, baseSq: 0 });
  return Object.fromEntries(SIGNALS.map((s) => [s.key, { a: z(), b: z() }])) as Signals;
}

const H = 20, P = 5;
export function noise(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// 5일 동안 움직인 폭(고가-저가)/종가
function span(all: Candle[], t: number): number {
  let hi = -Infinity, lo = Infinity;
  for (let j = t + 1; j <= t + P; j++) { hi = Math.max(hi, all[j].high); lo = Math.min(lo, all[j].low); }
  return (hi - lo) / all[t].close;
}
function touchedAt(all: Candle[], t: number, price: number, kind: "low" | "high", tol: number, within: number): number {
  for (let j = t + 1; j <= t + within && j < all.length; j++) {
    if (kind === "low" ? all[j].low <= price * (1 + tol / 2) : all[j].high >= price * (1 - tol / 2)) return j;
  }
  return -1;
}

// 평균 수익률을 비교해요(오른 비율로 세면 흔들림이 큰 날일수록 불리하게 나와서요).
function add(t: Tally, r: number, base: boolean) {
  if (base) { t.baseN++; t.baseSum = (t.baseSum ?? 0) + r; t.baseSq = (t.baseSq ?? 0) + r * r; if (r > 0) t.baseHit++; }
  else { t.n++; t.sum = (t.sum ?? 0) + r; t.sq = (t.sq ?? 0) + r * r; if (r > 0) t.hit++; }
}

export function testSignals(ticker: string, all: Candle[], out: Signals = emptySignals(), step = 5): Signals {
  const g = groupOf(ticker);
  const vols = all.map((b) => b.volume ?? 0);
  // 멈칫 기준: 닿기 직전 60일 동안의 5일 폭 가운데 값(그때 그 종목이 보통 얼마나 흔들렸는지)
  const spans = all.map((_, i) => (i + P < all.length ? span(all, i) : 0));
  const usual = (j: number) => {
    const xs = spans.slice(Math.max(0, j - 65), j - P).sort((x, y) => x - y);
    return xs.length ? xs[Math.floor(xs.length / 2)] : Infinity;
  };

  for (let t = LOOKBACK; t < all.length - H - 1; t += step) {
    const past = all.slice(0, t + 1);
    const tol = tolOf(past.slice(-LOOKBACK));
    const cur = all[t].close;
    const lv = findLevels(past, cur).filter((l) => l.touches.length >= 2);
    const avgVol = vols.slice(t - 20, t).reduce((s, v) => s + v, 0) / 20;
    const fwd = all[t + H].close / cur - 1;
    const heavy = avgVol > 0 && vols[t] >= avgVol * 1.5;

    // 돌파·이탈: 이 날 종가가 처음으로 선을 넘거나 깸(어제까진 반대편), 거래량 1.5배.
    // 비교: 선을 넘지 않았지만 똑같이 거래량 1.5배로 오른(내린) 날. 그래야 "선" 때문인지 "큰 거래량 날"이라 그런지 갈라져요.
    if (heavy) {
      const prev = all[t - 1].close;
      const up = lv.find((l) => prev <= l.price * (1 + tol) && cur > l.price * (1 + tol));
      const down = lv.find((l) => prev >= l.price * (1 - tol) && cur < l.price * (1 - tol));
      if (up) add(out.breakUp[g], fwd, false);
      else if (cur > prev) add(out.breakUp[g], fwd, true);
      if (down) add(out.breakDown[g], fwd, false);
      else if (cur < prev) add(out.breakDown[g], fwd, true);
    }

    // 52주 고점 근처: 20봉마다(창이 겹치지 않게) 1년 최고가 대비 위치로 나눠요.
    if ((t - LOOKBACK) % 20 === 0) {
      let hi = -Infinity;
      for (let k = t - LOOKBACK + 1; k <= t; k++) hi = Math.max(hi, all[k].high);
      add(out.nearHigh[g], fwd, !(cur >= hi * 0.95));
    }

    // 멈칫·손절: 20봉마다(창이 겹치지 않게) 가장 가까운 아래 선 / 위 선 하나씩.
    // 비교: 같은 거리(지금 값 대비 같은 %)의 가짜 선을 이 종목의 다른 아무 날에 놓고 똑같이 세요.
    // 그러면 거리는 같고 "선"이라는 성질만 빠져서, 무작위 가격에서는 둘이 같게 나와요.
    if ((t - LOOKBACK) % 20 === 0) {
      const below = lv.filter((l) => l.price < cur * (1 - tol) && l.price > cur * 0.85).sort((x, y) => y.price - x.price)[0];
      const above = lv.filter((l) => l.price > cur * (1 + tol) && l.price < cur * 1.15).sort((x, y) => x.price - y.price)[0];
      for (const [l, kind] of [[below, "low"], [above, "high"]] as const) {
        if (!l) continue;
        const ratio = l.price / cur;
        const t2 = LOOKBACK + Math.floor(noise(t * 17 + ratio * 1000) * (all.length - H - 61 - LOOKBACK));
        const tol2 = tolOf(all.slice(Math.max(0, t2 - LOOKBACK + 1), t2 + 1));
        for (const [tt, price, tl, isBase] of [[t, l.price, tol, false], [t2, all[t2].close * ratio, tol2, true]] as [number, number, number, boolean][]) {
          const p = out.pause[g], st = out.stop[g];
          const j = touchedAt(all, tt, price, kind, tl, 60);
          if (j > 0 && j + P < all.length) {
            const calm = spans[j] < usual(j);
            if (isBase) { p.baseN++; if (calm) p.baseHit++; } else { p.n++; if (calm) p.hit++; }
          }
          const stopAt = kind === "low" ? price * (1 - tl) : price * (1 + tl);
          let hitStop = false;
          for (let k = tt + 1; k <= tt + H; k++) if (kind === "low" ? all[k].low <= stopAt : all[k].high >= stopAt) { hitStop = true; break; }
          if (isBase) { st.baseN++; if (hitStop) st.baseHit++; } else { st.n++; if (hitStop) st.hit++; }
        }
      }
    }
  }
  return out;
}

export type SigHalf = { rate: number | null; base: number | null; gap: number | null; n: number; z: number };
export function sigHalf(t: Tally, lowerWins = false, mean = false): SigHalf {
  if (mean) {
    const m = t.n ? (t.sum ?? 0) / t.n : null, mb = t.baseN ? (t.baseSum ?? 0) / t.baseN : null;
    let z = 0;
    if (m !== null && mb !== null && t.n > 1 && t.baseN > 1) {
      const v = Math.max(0, (t.sq ?? 0) / t.n - m * m), vb = Math.max(0, (t.baseSq ?? 0) / t.baseN - mb * mb);
      const se = Math.sqrt(v / t.n + vb / t.baseN);
      z = se ? (m - mb) / se : 0;
    }
    const gap = m === null || mb === null ? null : (m - mb) * 100;
    return { rate: m === null ? null : m * 100, base: mb === null ? null : mb * 100, gap: gap === null ? null : lowerWins ? -gap : gap, n: t.n, z: lowerWins ? -z : z };
  }
  const rate = t.n ? (t.hit / t.n) * 100 : null, base = t.baseN ? (t.baseHit / t.baseN) * 100 : null;
  let z = 0;
  if (t.n && t.baseN) {
    const p = (t.hit + t.baseHit) / (t.n + t.baseN);
    const se = Math.sqrt(p * (1 - p) * (1 / t.n + 1 / t.baseN));
    z = se ? (t.hit / t.n - t.baseHit / t.baseN) / se : 0;
  }
  const gap = rate === null || base === null ? null : rate - base;
  return { rate, base, gap: gap === null ? null : lowerWins ? -gap : gap, n: t.n, z: lowerWins ? -z : z };
}
export const SIG_N = 100, SIG_GAP = 3;
// 통과: 두 무리 모두 100번 넘고, 비율은 3%p·평균 수익률은 1%p 넘게 낫고, z ≥ 2
export function sigVerdict(x: { a: Tally; b: Tally }, lowerWins = false, mean = false): { pass: boolean; a: SigHalf; b: SigHalf } {
  const a = sigHalf(x.a, lowerWins, mean), b = sigHalf(x.b, lowerWins, mean);
  const ok = (h: SigHalf) => h.n >= SIG_N && (h.gap ?? 0) > (mean ? 1 : SIG_GAP) && h.z >= 2;
  return { pass: ok(a) && ok(b), a, b };
}
