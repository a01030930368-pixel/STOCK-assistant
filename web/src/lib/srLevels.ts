// 지지·저항을 AI가 아니라 정해진 규칙으로 찾아요. AI는 여기서 나온 숫자를 풀어 말해 주기만 해요.
//
// 1) 꼭짓점: 앞뒤 5봉 중 가장 높은 고가(고점) / 가장 낮은 저가(저점).
// 2) 묶기: 값이 서로 2% 안에 있는 꼭짓점을 한 줄로 묶어요. 두 번 넘게 닿아야 줄이 돼요.
// 3) 세기: 닿은 횟수, 최근에 닿았는지, 닿을 때 거래량이 많았는지, 저항이 지지로(또는 반대로) 바뀐 적 있는지로 점수를 매겨요.
// 4) 버팀: 줄에 닿은 뒤 5봉 동안 종가가 줄을 2% 넘게 뚫지 않으면 "버팀", 뚫으면 "뚫림".
import type { Candle } from "./candles";
import { sma } from "./candles";

export type Strength = "강" | "중" | "약";
export type Touch = { i: number; day: string; price: number; held: boolean | null };
export type SrLevel = {
  price: number; low: number; high: number;
  zoneLo: number; zoneHi: number; // 띠(범위): 닿은 값들의 중앙값 ± 하루 흔들림의 1/4(0.3~0.8%)
  side: "support" | "resistance" | "at"; // 지금 값보다 아래 / 위 / 지금 닿아 있음
  strength: Strength; score: number; touches: Touch[]; held: number; broken: number;
  flipped: boolean; // 고점과 저점이 같이 모인 줄(역할이 바뀐 줄)
  pct: number; // 지금 값에서 줄까지(%)
};
export type Trend = { dir: "up" | "down" | "side"; label: string; arrow: string; why: string };
export type Analysis = {
  current: number; trend: Trend; levels: SrLevel[];
  support: SrLevel | null; resistance: SrLevel | null; summary: string; bars: number;
};

export const LOOKBACK = 250; // 약 1년 일봉
const K = 5, AFTER = 20, FAR = 0.35;

// 종목마다 흔들림이 달라서, "같은 값대"로 보는 폭을 하루 평균 변동폭(ATR)의 절반으로 잡아요(1%~4%).
export function tolOf(bars: Candle[], n = 14): number {
  const xs = bars.slice(-n - 1);
  if (xs.length < 2) return 0.02;
  let sum = 0;
  for (let i = 1; i < xs.length; i++) {
    const p = xs[i - 1].close, b = xs[i];
    sum += Math.max(b.high - b.low, Math.abs(b.high - p), Math.abs(b.low - p)) / b.close;
  }
  return Math.min(0.04, Math.max(0.01, (sum / (xs.length - 1)) * 0.5));
}

export function pivots(bars: Candle[], k = K): { i: number; price: number; kind: "high" | "low" }[] {
  const out: { i: number; price: number; kind: "high" | "low" }[] = [];
  for (let i = k; i < bars.length - k; i++) {
    let hi = true, lo = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high && (j < i || bars[j].high > bars[i].high)) hi = false;
      if (bars[j].low <= bars[i].low && (j < i || bars[j].low < bars[i].low)) lo = false;
    }
    if (hi) out.push({ i, price: bars[i].high, kind: "high" });
    if (lo) out.push({ i, price: bars[i].low, kind: "low" });
  }
  return out;
}

// 줄에 닿은 뒤(i봉) 무엇이 먼저 왔는지: 줄에서 폭의 2배만큼 튕겨 나가면 "버팀"(true),
// 그 전에 종가가 줄을 폭만큼 뚫으면 "뚫림"(false). 20봉 안에 둘 다 없거나 아직 모르면 null.
export function heldAfter(bars: Candle[], i: number, price: number, kind: "high" | "low", tol: number, after = AFTER): boolean | null {
  for (let j = i; j < bars.length && j <= i + after; j++) {
    const b = bars[j];
    if (kind === "low" && b.close < price * (1 - tol)) return false;
    if (kind === "high" && b.close > price * (1 + tol)) return false;
    if (j > i && kind === "low" && b.high >= price * (1 + 2 * tol)) return true;
    if (j > i && kind === "high" && b.low <= price * (1 - 2 * tol)) return true;
  }
  return null;
}

export function trendOf(bars: Candle[]): Trend {
  const closes = bars.map((b) => b.close);
  const n = closes.length - 1;
  const m20 = sma(closes, 20)[n], m60 = sma(closes, 60)[n], m60ago = n >= 20 ? sma(closes, 60)[n - 20] : null;
  const c = closes[n];
  if (m20 === null || m60 === null || m20 === undefined || m60 === undefined) return { dir: "side", label: "판단 보류", arrow: "·", why: "가격 기록이 60일보다 짧아요" };
  const slope = m60ago ? (m60 / m60ago - 1) * 100 : 0;
  if (c > m20 && m20 > m60 && slope > 1) return { dir: "up", label: "오름세", arrow: "↗", why: `값이 20일선·60일선 위, 60일선이 20일 동안 ${slope.toFixed(1)}% 올랐어요` };
  if (c < m20 && m20 < m60 && slope < -1) return { dir: "down", label: "내림세", arrow: "↘", why: `값이 20일선·60일선 아래, 60일선이 20일 동안 ${slope.toFixed(1)}% 내렸어요` };
  return { dir: "side", label: "옆걸음", arrow: "→", why: `이평선이 엉켜 있어요(60일선 20일 변화 ${slope >= 0 ? "+" : ""}${slope.toFixed(1)}%)` };
}

export function findLevels(all: Candle[], current?: number | null, lookback = LOOKBACK): SrLevel[] {
  const bars = all.slice(-lookback);
  if (bars.length < K * 2 + 5) return [];
  const cur = current ?? bars[bars.length - 1].close;
  const tol = tolOf(bars);
  const ps = pivots(bars).sort((a, b) => a.price - b.price);
  // 값 순서로 훑으며 묶음의 평균에서 폭(tol) 안이면 같은 줄로.
  const groups: (typeof ps)[] = [];
  for (const p of ps) {
    const g = groups[groups.length - 1];
    const mean = g ? g.reduce((s, x) => s + x.price, 0) / g.length : 0;
    if (g && Math.abs(p.price / mean - 1) <= tol) g.push(p);
    else groups.push([p]);
  }
  const vols = bars.map((b) => b.volume ?? 0);
  const avgVol = vols.reduce((s, v) => s + v, 0) / bars.length;
  const out: SrLevel[] = [];
  for (const g0 of groups) {
    // 3봉 안에 붙어 있는 꼭짓점은 한 번 닿은 걸로 쳐요.
    const g = g0.sort((a, b) => a.i - b.i).filter((p, k, arr) => k === 0 || p.i - arr[k - 1].i > 3);
    if (g.length < 2) continue;
    const price = g.reduce((s, x) => s + x.price, 0) / g.length;
    if (Math.abs(cur / price - 1) > FAR) continue;
    const touches: Touch[] = g.map((p) => ({ i: p.i, day: bars[p.i].day, price: p.price, held: heldAfter(bars, p.i, price, p.kind, tol) }));
    const held = touches.filter((t) => t.held === true).length, broken = touches.filter((t) => t.held === false).length;
    const flipped = g.some((p) => p.kind === "high") && g.some((p) => p.kind === "low");
    const recent = bars.length - 1 - g[g.length - 1].i <= 60;
    const heavy = avgVol > 0 && g.reduce((s, p) => s + (bars[p.i].volume ?? 0), 0) / g.length >= avgVol * 1.3;
    const score = Math.min(g.length, 4) + (recent ? 1 : 0) + (heavy ? 1 : 0) + (flipped ? 1 : 0)
      + (held >= 2 && broken === 0 ? 1 : 0) - (broken > held ? 1 : 0);
    const strength: Strength = score >= 5 ? "강" : score >= 3 ? "중" : "약";
    const low = Math.min(...g.map((p) => p.price)), high = Math.max(...g.map((p) => p.price));
    // 띠: 닿은 값들의 가운데(중앙값)에서 하루 흔들림의 1/4만큼(0.3~0.8%) 위아래. 30달러 종목이면 약 0.5달러 폭이에요.
    const ps = g.map((p) => p.price).sort((x, y) => x - y);
    const mid = ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2;
    const half = Math.min(0.008, Math.max(0.003, tol / 4));
    const zoneLo = mid * (1 - half), zoneHi = mid * (1 + half);
    const side = cur >= zoneLo && cur <= zoneHi ? "at" : mid < cur ? "support" : "resistance";
    out.push({ price, low, high, zoneLo, zoneHi, side, strength, score, touches, held, broken, flipped, pct: (mid / cur - 1) * 100 });
  }
  return out.sort((a, b) => b.price - a.price);
}

const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

export function analyze(all: Candle[], current?: number | null, fmt: (v: number) => string = (v) => v.toLocaleString("ko-KR")): Analysis | null {
  if (all.length < 30) return null;
  const bars = all.slice(-LOOKBACK);
  const cur = current ?? bars[bars.length - 1].close;
  // 너무 많으면 읽기 어려워서, 지금 닿아 있는 줄 + 위아래로 가까운 3개씩만 보여 줘요.
  const found = findLevels(all, cur);
  const levels = [
    ...found.filter((l) => l.side === "resistance").sort((a, b) => a.price - b.price).slice(0, 3),
    ...found.filter((l) => l.side === "at"),
    ...found.filter((l) => l.side === "support").sort((a, b) => b.price - a.price).slice(0, 3),
  ].sort((a, b) => b.price - a.price);
  const below = levels.filter((l) => l.side !== "resistance" && l.price <= cur * 1.005).sort((a, b) => b.price - a.price);
  const above = levels.filter((l) => l.side !== "support" && l.price >= cur * 0.995).sort((a, b) => a.price - b.price);
  const support = below[0] ?? null, resistance = above[0] ?? null;
  const trend = trendOf(bars);
  const parts = [`${trend.arrow} ${trend.label}`];
  if (support) parts.push(`지지 ${fmt(support.price)}(${signed(support.pct)})`);
  if (resistance && resistance !== support) parts.push(`저항 ${fmt(resistance.price)}(${signed(resistance.pct)})`);
  if (!support && !resistance) parts.push("가까운 지지·저항 없음");
  return { current: cur, trend, levels, support, resistance, summary: parts.join(" · "), bars: bars.length };
}

// 내가 그은 선 평가: 최근 1년 동안 그 값대에 몇 번 닿았고 몇 번 버텼는지, 앱이 찾은 줄과 겹치는지.
export type MarkGrade = { touches: number; held: number; broken: number; match: SrLevel | null; verdict: string };
export function gradeMark(all: Candle[], kind: "support" | "resistance", low: number, high: number | null, levels: SrLevel[]): MarkGrade {
  const bars = all.slice(-LOOKBACK);
  const tol = tolOf(bars);
  const top = Math.max(low, high ?? low), bottom = Math.min(low, high ?? low);
  const line = kind === "support" ? bottom : top;
  let touches = 0, held = 0, broken = 0, last = -10;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    // 꼬리가 선 근처(폭 안)까지 왔으면 닿은 걸로 봐요. 이미 선 반대편에서 노는 봉은 빼요.
    const hit = kind === "support"
      ? b.low <= top * (1 + tol / 2) && b.low >= bottom * (1 - tol) && i > 0 && bars[i - 1].close > bottom * (1 - tol)
      : b.high >= bottom * (1 - tol / 2) && b.high <= top * (1 + tol) && i > 0 && bars[i - 1].close < top * (1 + tol);
    if (!hit || i - last <= 3) continue;
    last = i;
    touches++;
    const h = heldAfter(bars, i, line, kind === "support" ? "low" : "high", tol);
    if (h === true) held++;
    else if (h === false) broken++;
  }
  const mid = (low + (high ?? low)) / 2;
  const match = levels.find((l) => Math.abs(l.price / mid - 1) <= tol) ?? null;
  let verdict: string;
  if (touches === 0) verdict = "최근 1년 동안 이 값대에 닿은 적이 없어요. 근거가 약한 선이에요.";
  else if (touches === 1) verdict = `한 번 닿았어요(${held ? "버팀" : broken ? "뚫림" : "아직 모름"}). 한 번으로는 믿기 어려워요.`;
  else verdict = `최근 1년 동안 ${touches}번 닿았어요(그 뒤 튕긴 ${held}번, 뚫린 ${broken}번). 값이 자주 오간 자리라는 뜻이지, 다음에도 버틴다는 뜻은 아니에요.`;
  if (match) verdict += " 앱이 찾은 줄과 거의 같은 값이에요.";
  return { touches, held, broken, match, verdict };
}

// AI에 넘길 사실 목록(숫자는 앱이 계산한 것만).
export function factsOf(name: string, a: Analysis, fmt: (v: number) => string, marks: { kind: string; low: number; grade: MarkGrade }[] = []): string {
  const lines = [`종목: ${name}`, `지금 값: ${fmt(a.current)}`, `흐름: ${a.trend.label} (${a.trend.why})`];
  for (const l of a.levels) {
    const where = l.side === "at" ? "지금 닿아 있음" : l.side === "support" ? "아래 지지" : "위 저항";
    lines.push(`- ${where} ${fmt(l.price)} (${signed(l.pct)}), 최근 1년 닿은 ${l.touches.length}번, 마지막으로 닿은 날 ${l.touches[l.touches.length - 1].day}`);
  }
  for (const m of marks) lines.push(`- 사용자가 그은 ${m.kind === "support" ? "지지" : "저항"}선 ${fmt(m.low)}: ${m.grade.verdict}`);
  return lines.join("\n");
}

// 과거 검증: 예전 어느 날까지의 차트만 보고 줄을 찾은 뒤, 그 뒤 60봉 안에 값이 그 줄에 왔을 때
// 버텼는지 뚫렸는지를 세요(미래 데이터는 줄 찾기에 안 써요). 비교용으로 줄이 아닌 아무 값(지금 값과 줄의 한가운데)도 같은 방법으로 세요.
export type CheckKey = Strength | "아무 값";
export type CheckStats = Record<CheckKey, { held: number; broken: number }>;
export function emptyStats(): CheckStats {
  return { 강: { held: 0, broken: 0 }, 중: { held: 0, broken: 0 }, 약: { held: 0, broken: 0 }, "아무 값": { held: 0, broken: 0 } };
}
export function backtest(all: Candle[], stats: CheckStats = emptyStats(), step = 10, horizon = 60): CheckStats {
  const seen = new Set<string>();
  for (let t = LOOKBACK; t < all.length - horizon - AFTER; t += step) {
    const past = all.slice(0, t + 1);
    const tol = tolOf(past.slice(-LOOKBACK));
    const cur = all[t].close;
    const lv = findLevels(past, cur);
    const sup = lv.filter((l) => l.side === "support" && l.pct > -15).sort((a, b) => b.price - a.price)[0];
    const res = lv.filter((l) => l.side === "resistance" && l.pct < 15).sort((a, b) => a.price - b.price)[0];
    const tests: { key: CheckKey; price: number; kind: "low" | "high" }[] = [];
    for (const [l, kind] of [[sup, "low"], [res, "high"]] as const) {
      if (!l) continue;
      tests.push({ key: l.strength, price: l.price, kind });
      const mid = (cur + l.price) / 2;
      if (Math.abs(mid / cur - 1) > tol && !lv.some((x) => Math.abs(x.price / mid - 1) <= tol)) tests.push({ key: "아무 값", price: mid, kind });
    }
    for (const x of tests) {
      for (let j = t + 1; j <= t + horizon; j++) {
        const b = all[j];
        const touched = x.kind === "low" ? b.low <= x.price * (1 + tol / 2) : b.high >= x.price * (1 - tol / 2);
        if (!touched) continue;
        const id = `${x.key}:${x.kind}:${j}`;
        if (!seen.has(id)) {
          seen.add(id);
          const h = heldAfter(all, j, x.price, x.kind, tol);
          if (h === true) stats[x.key].held++;
          else if (h === false) stats[x.key].broken++;
        }
        break;
      }
    }
  }
  return stats;
}

// 맨 위 한 문장(AI 아님, 앱 숫자로 바로 만들어요).
export function plainSentence(a: Analysis, fmt: (v: number) => string): string {
  const flow = a.trend.dir === "up" ? "오르는 중" : a.trend.dir === "down" ? "내리는 중" : "옆으로 움직이는 중";
  const rec = (l: SrLevel) => `과거 ${l.touches.length}번 닿았던 값`;
  const parts = [`지금 ${flow}이에요.`];
  const r = a.resistance && a.resistance !== a.support ? a.resistance : null;
  const band = (l: SrLevel) => `${fmt(l.zoneLo)}~${fmt(l.zoneHi)}`;
  if (a.support?.side === "at") parts.push(`지금 ${band(a.support)} 띠 안에 있어요(${rec(a.support)}).`);
  else {
    parts.push(r ? `위로는 ${band(r)}(${signed(r.pct)}), ${rec(r)}이 가장 가까워요.` : "위로는 1년 안에 여러 번 닿은 값이 없어요.");
    parts.push(a.support ? `아래로는 ${band(a.support)}(${signed(a.support.pct)}), ${rec(a.support)}이 가장 가까워요.` : "아래로는 1년 안에 여러 번 닿은 값이 없어요.");
  }
  return parts.join(" ");
}
