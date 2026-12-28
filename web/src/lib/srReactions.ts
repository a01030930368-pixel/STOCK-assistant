// 띠 반응 기록: 값이 지지·저항 띠에 들어올 때마다 그날 어떻게 마감했는지, 3일 뒤 어디 있었는지 적어요.
// 앞으로를 맞히는 숫자가 아니라, 책에서 말하는 "그 자리에서 어떻게 반응하는지"를 지난 기록으로 보여 주는 거예요.
import type { Candle } from "./candles";
import type { SrLevel } from "./srLevels";

export type Reaction = {
  day: string;
  from: "above" | "below"; // 위에서 내려와 닿음(지지 시험) / 아래에서 올라와 닿음(저항 시험)
  close: "beyond" | "inside" | "back"; // 띠 너머로 마감(뚫림·돌파) / 띠 안에서 마감 / 원래 쪽으로 마감
  wick: boolean; // 원래 쪽으로 마감하면서 띠 쪽 꼬리가 몸통보다 길었나
  after3: "back" | "inside" | "beyond" | null; // 3일 뒤 종가 위치(같은 기준), 아직 안 지났으면 null
  text: string;
  afterText: string | null;
};

const inBand = (b: Candle, lo: number, hi: number) => b.low <= hi && b.high >= lo;

function where(close: number, lo: number, hi: number, from: "above" | "below"): "back" | "inside" | "beyond" {
  if (close >= lo && close <= hi) return "inside";
  const above = close > hi;
  return (from === "above") === above ? "back" : "beyond";
}

export function reactionText(r: Pick<Reaction, "from" | "close" | "wick">): string {
  const up = r.from === "above";
  if (r.close === "beyond") return up ? "종가로 띠 아래 마감(뚫림)" : "종가로 띠 위 마감(돌파)";
  if (r.close === "inside") return "띠 안에서 마감";
  if (r.wick) return up ? "아래꼬리 달고 띠 위에서 마감" : "윗꼬리 달고 띠 아래에서 마감";
  return up ? "띠 위에서 마감" : "띠 아래에서 마감";
}

export function afterText(r: Pick<Reaction, "from" | "after3">): string | null {
  if (r.after3 === null) return null;
  const up = r.from === "above";
  if (r.after3 === "back") return up ? "3일 뒤 띠 위" : "3일 뒤 띠 아래";
  if (r.after3 === "inside") return "3일 뒤 띠 안";
  return up ? "3일 뒤 띠 아래" : "3일 뒤 띠 위";
}

// 최근 bars에서 띠에 새로 들어온 날마다(전날은 띠 밖) 기록. 최근 것부터.
export function reactions(bars: Candle[], lo: number, hi: number, limit = Infinity): Reaction[] {
  const out: Reaction[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], prev = bars[i - 1];
    if (!inBand(b, lo, hi) || inBand(prev, lo, hi)) continue;
    const from = prev.close > hi ? "above" : "below";
    const close = where(b.close, lo, hi, from);
    const body = Math.abs(b.close - b.open);
    const wick = close === "back" && (from === "above" ? Math.min(b.open, b.close) - b.low : b.high - Math.max(b.open, b.close)) > body;
    const after3 = i + 3 < bars.length ? where(bars[i + 3].close, lo, hi, from) : null;
    const r = { day: b.day, from, close, wick, after3 } as const;
    out.push({ ...r, text: reactionText(r), afterText: afterText(r) });
  }
  return out.reverse().slice(0, limit);
}

// 지난 기록 요약: 띠에 들어온 날 중 원래 쪽으로 마감한 날, 3일 뒤 원래 쪽에 있던 날
export function reactionSummary(rs: Reaction[]): { n: number; back: number; back3: number; n3: number } {
  const done = rs.filter((r) => r.after3 !== null);
  return { n: rs.length, back: rs.filter((r) => r.close === "back").length, back3: done.filter((r) => r.after3 === "back").length, n3: done.length };
}

// 오늘(마지막 봉 또는 지금 값)이 띠 안에 있는 줄
export function bandNow(levels: SrLevel[], last: Candle | undefined, current: number): SrLevel | null {
  return levels.find((l) => (current >= l.zoneLo && current <= l.zoneHi) || (last ? inBand(last, l.zoneLo, l.zoneHi) : false)) ?? null;
}

// 닿은 횟수만큼 진하게
export function bandOpacity(touches: number): number {
  return Math.min(0.36, 0.06 + 0.06 * touches);
}
