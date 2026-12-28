// 연습하기 채점: 산 날마다 그날 차트 상태(흐름·20일 중 위치·띠)와 5봉 뒤 결과를 붙이고, 판이 쌓이면 묶어서 비교해요.
// 숫자는 전부 이 파일이 계산해요. AI는 쓰지 않아요.
import { buyState, type BuyState } from "./buyState";
import type { Candle } from "./candles";
import { JUDGE } from "./practice";

export type GradedBuy = { day: string; price: number; state: BuyState | null; after: number | null; hit: boolean | null };

// 산 날 종가로 산 걸로 봐요. JUDGE봉 뒤 종가가 산 값보다 높으면 맞힘.
export function gradeBuys(candles: Candle[], buys: { day: string; price: number }[]): GradedBuy[] {
  return buys.map((b) => {
    const i = candles.findIndex((c) => c.day === b.day);
    const later = i >= 0 ? candles[i + JUDGE] : undefined;
    const after = later ? (later.close / b.price - 1) * 100 : null;
    return { day: b.day, price: b.price, state: i >= 0 ? buyState(candles, b.day, b.price, null) : null, after, hit: after === null ? null : after > 0 };
  });
}

export type Group = { label: string; n: number; hits: number; hitPct: number | null; avg: number | null };
export type BuyHabit = { title: string; groups: Group[]; note: string };

export const MIN_GROUP = 5; // 한 묶음에 이만큼은 있어야 맞힘률을 보여 줘요

function group(label: string, xs: GradedBuy[]): Group {
  const done = xs.filter((x) => x.after !== null);
  const hits = done.filter((x) => x.hit).length;
  return {
    label, n: done.length, hits,
    hitPct: done.length ? Math.round((hits / done.length) * 100) : null,
    avg: done.length ? done.reduce((s, x) => s + x.after!, 0) / done.length : null,
  };
}

function noteOf(gs: Group[]): string {
  const ok = gs.filter((g) => g.n >= MIN_GROUP && g.hitPct !== null);
  if (ok.length < 2) return "";
  const best = ok.reduce((a, b) => (b.hitPct! > a.hitPct! ? b : a));
  const worst = ok.reduce((a, b) => (b.hitPct! < a.hitPct! ? b : a));
  return best.hitPct! - worst.hitPct! >= 15 ? `${best.label}에서 샀을 때 맞힘률이 ${best.hitPct! - worst.hitPct!}%p 높아요.` : "";
}

// 띠 안 vs 밖, 20일 중 위치 3칸, 오름세 vs 내림세
export function buyHabits(buys: GradedBuy[]): BuyHabit[] {
  const s = buys.filter((b) => b.state);
  const by = (title: string, parts: [string, (b: GradedBuy) => boolean][]): BuyHabit => {
    const groups = parts.map(([label, f]) => group(label, s.filter(f)));
    return { title, groups, note: noteOf(groups) };
  };
  return [
    by("지지·저항 띠", [["띠 안", (b) => b.state!.band?.kind === "in"], ["띠 밖", (b) => b.state!.band?.kind !== "in"]]),
    by("20일 중 위치", [["싼 쪽", (b) => b.state!.zone === "low"], ["가운데", (b) => b.state!.zone === "mid"], ["비싼 쪽", (b) => b.state!.zone === "high"]]),
    by("흐름", [["오름세", (b) => b.state!.trend.dir === "up"], ["옆걸음", (b) => b.state!.trend.dir === "side"], ["내림세", (b) => b.state!.trend.dir === "down"]]),
  ];
}
