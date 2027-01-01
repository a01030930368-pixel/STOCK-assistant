// 기업 공부 맨 위 '이미 얼마나 올랐나': 최근 상승폭과 1년 범위 안 위치
import type { Candle } from "./candles";

export type RunUp = {
  moves: { label: string; pct: number }[]; // 1주·1달·3달
  lo: number; hi: number; price: number; pos: number; // pos 0=1년 최저, 1=1년 최고
  rangeLabel: string; // '1년' 또는 기록이 짧으면 'N달'
  monthRank: number | null; // 지금 1달 상승이 지난 1년 1달 움직임 중 몇 % 위인지(0~100)
  warn: "hot" | "cold" | null;
};

const pctOf = (from: number, to: number) => Math.round(((to / from) - 1) * 1000) / 10;

export function runUp(candles: Candle[], price: number | null): RunUp | null {
  const bars = candles.filter((c) => c.close > 0).slice(-252);
  if (bars.length < 40) return null;
  const now = price && price > 0 ? price : bars[bars.length - 1].close;
  const ago = (n: number) => (bars.length > n ? bars[bars.length - 1 - n].close : null);
  const moves: RunUp["moves"] = [];
  for (const [n, label] of [[5, "1주"], [21, "1달"], [63, "3달"]] as const) {
    const a = ago(n);
    if (a) moves.push({ label, pct: pctOf(a, now) });
  }
  const lo = Math.min(now, ...bars.map((b) => b.low || b.close));
  const hi = Math.max(now, ...bars.map((b) => b.high || b.close));
  const pos = hi > lo ? (now - lo) / (hi - lo) : 0.5;
  // 이 종목의 평소 1달 움직임(지난 1년, 21거래일 간격)과 비교해요. 변동이 큰 종목은 +30%도 흔해서요.
  const month = ago(21);
  let monthRank: number | null = null;
  if (month && bars.length >= 80) {
    const past: number[] = [];
    for (let i = 21; i < bars.length; i++) past.push(bars[i].close / bars[i - 21].close - 1);
    const cur = now / month - 1;
    monthRank = Math.round((past.filter((x) => x < cur).length / past.length) * 100);
  }
  const monthPct = month ? now / month - 1 : 0;
  const warn = pos >= 0.8 && monthPct > 0 && (monthRank ?? 0) >= 90 ? "hot" : pos <= 0.15 && monthPct < 0 && monthRank !== null && monthRank <= 10 ? "cold" : null;
  const months = Math.round(bars.length / 21);
  return { moves, lo, hi, price: now, pos, rangeLabel: bars.length >= 240 ? "1년" : `${months}달`, monthRank, warn };
}
