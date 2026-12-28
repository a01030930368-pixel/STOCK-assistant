// 매수일지 "그날 차트 상태": 산 날까지의 일봉만으로 흐름, 20일 중 위치, 가까운 띠, 손절 위치를 계산해요.
import type { Candle } from "./candles";
import { entryOf, ZONE_LABEL } from "./myEntries";
import { moveRange } from "./moveRange";
import { findLevels, LOOKBACK, trendOf, type SrLevel, type Trend } from "./srLevels";

export type BuyState = {
  trend: Trend;
  pos: number | null; zone: "low" | "mid" | "high" | null;
  band: { kind: "in" | "near"; side: "support" | "resistance"; lo: number; hi: number; pct: number } | null;
  stop: { pct: number; where: "below" | "inside" | "above" | null; gap: number | null; usual: number | null; closer: boolean } | null;
};

export function buyState(candles: Candle[], day: string, price: number, stop: number | null): BuyState | null {
  const past = candles.filter((c) => c.day <= day);
  if (past.length < 60 || !(price > 0)) return null;
  const trend = trendOf(past.slice(-LOOKBACK));
  const e = entryOf(candles, { day, price });
  const lv = findLevels(past, price);
  const inside = lv.find((l) => price >= l.zoneLo && price <= l.zoneHi);
  const below = lv.filter((l) => l.zoneHi < price).sort((a, b) => b.zoneHi - a.zoneHi)[0];
  const above = lv.filter((l) => l.zoneLo > price).sort((a, b) => a.zoneLo - b.zoneLo)[0];
  const pctTo = (l: SrLevel) => ((l.zoneLo + l.zoneHi) / 2 / price - 1) * 100;
  let band: BuyState["band"] = null;
  if (inside) band = { kind: "in", side: past[past.length - 2].close >= inside.zoneLo ? "support" : "resistance", lo: inside.zoneLo, hi: inside.zoneHi, pct: 0 };
  else {
    const near = [below, above].filter((l): l is SrLevel => !!l).sort((a, b) => Math.abs(pctTo(a)) - Math.abs(pctTo(b)))[0];
    if (near) band = { kind: "near", side: near === below ? "support" : "resistance", lo: near.zoneLo, hi: near.zoneHi, pct: pctTo(near) };
  }
  let st: BuyState["stop"] = null;
  if (stop !== null && stop > 0 && stop < price) {
    const ref = inside ?? below;
    const where = ref ? (stop < ref.zoneLo ? "below" : stop <= ref.zoneHi ? "inside" : "above") : null;
    const usual = moveRange(past.map((c) => c.close), 20)?.lo ?? null;
    const pct = (stop / price - 1) * 100;
    st = { pct, where, gap: ref && where === "below" ? (stop / ref.zoneLo - 1) * 100 : null, usual, closer: usual !== null && pct > usual };
  }
  return { trend, pos: e.pos, zone: e.zone, band, stop: st };
}

export function zoneText(s: BuyState): string {
  return s.zone === null ? "기록 부족" : `${ZONE_LABEL[s.zone].replace("(아래 1/3)", "").replace("(위 1/3)", "").replace("20일 중 ", "")}${s.pos !== null ? ` (${s.pos.toFixed(0)}%)` : ""}`;
}

export function stopText(s: NonNullable<BuyState["stop"]>): string {
  const f = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
  const at = s.where === "below" ? (s.gap !== null && s.gap > -1.5 ? "지지 띠 바로 아래" : "지지 띠 아래") : s.where === "inside" ? "지지 띠 안" : s.where === "above" ? "지지 띠보다 위" : "아래 지지 띠 없음";
  const usual = s.usual === null ? "" : s.closer ? ` · 20일 보통 하락 ${f(s.usual)}보다 가까움` : ` · 20일 보통 하락 ${f(s.usual)}보다 멂`;
  return `${at} ${f(s.pct)}${usual}`;
}

export const FAR = 10;

export function bandText(band: BuyState["band"], money: (v: number) => string): string {
  if (!band) return "가까운 띠 없음";
  const side = band.side === "support" ? "지지" : "저항";
  const at = band.kind === "in" ? " 안" : `까지 ${band.pct > 0 ? "+" : ""}${band.pct.toFixed(1)}%`;
  // 10%보다 멀면 '가까운' 띠가 아니에요. 없다고 먼저 말하고, 가장 가까운 걸 덧붙여요.
  if (band.kind === "near" && Math.abs(band.pct) > FAR) return `±${FAR}% 안에 띠 없음 (가장 가까운 ${side} 띠${at})`;
  return `${side} 띠${at} (${money(band.lo)}~${money(band.hi)})`;
}
