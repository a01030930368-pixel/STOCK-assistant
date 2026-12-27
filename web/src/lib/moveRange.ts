// 흔들림 범위: 이 종목이 지난 2년 동안 N일 사이에 보통 얼마나 움직였는지(종가 기준).
// "10번 중 8번은 이 범위 안"을 노리고 위아래 10%씩 잘라 내요. 예측이 아니라 지난 움직임의 폭이에요.
// 실제로 맞는지는 calibrate로 검증해요: 예전 어느 날까지의 기록만으로 범위를 정하고, N일 뒤 종가가 그 안에 들어왔는지 세요.
import type { Candle } from "./candles";

export const HORIZONS = [5, 20] as const;
export type Horizon = (typeof HORIZONS)[number];
const LOOK = 500, MIN = 250, Q = 0.1;

export type Range = { h: Horizon; lo: number; hi: number; n: number }; // lo·hi는 %(예: -8.2, +9.5)

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q, i = Math.floor(pos), f = pos - i;
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * f;
}

// closes 끝까지의 기록으로 h일 범위를 정해요. 기록이 MIN봉보다 짧으면 null.
export function moveRange(closes: number[], h: Horizon): Range | null {
  const xs = closes.slice(-LOOK);
  if (xs.length < MIN) return null;
  const rets: number[] = [];
  for (let i = 0; i + h < xs.length; i++) if (xs[i] > 0) rets.push(xs[i + h] / xs[i] - 1);
  if (rets.length < 50) return null;
  rets.sort((a, b) => a - b);
  return { h, lo: quantile(rets, Q) * 100, hi: quantile(rets, 1 - Q) * 100, n: rets.length };
}

export type Coverage = Record<Horizon, { inside: number; total: number }>;
export function emptyCoverage(): Coverage {
  return { 5: { inside: 0, total: 0 }, 20: { inside: 0, total: 0 } };
}

export function calibrate(all: Candle[], out: Coverage = emptyCoverage(), step = 5): Coverage {
  const closes = all.map((b) => b.close);
  for (const h of HORIZONS) {
    for (let t = MIN; t + h < closes.length; t += step) {
      const r = moveRange(closes.slice(0, t + 1), h);
      if (!r) continue;
      const real = (closes[t + h] / closes[t] - 1) * 100;
      out[h].total++;
      if (real >= r.lo && real <= r.hi) out[h].inside++;
    }
  }
  return out;
}
