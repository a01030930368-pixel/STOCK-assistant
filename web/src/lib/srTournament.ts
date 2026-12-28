// 지지·저항 규칙 겨루기: 후보 규칙마다 "예전 어느 날까지의 차트만 보고 줄을 고른 뒤, 그 뒤에 값이 오면 버텼나"를 세고,
// 같은 거리의 아무 값(줄이 아닌 값)과 비교해요. 우연히 이긴 규칙을 뽑지 않으려고 종목을 두 무리로 나눠
// 한 무리(고르기)와 다른 무리(확인) 모두에서 이긴 규칙만 통과시켜요.
import { aggregate, sma, type Candle } from "./candles";
import { volumeProfile } from "./indicators";
import { findLevels, heldAfter, LOOKBACK, pivots, tolOf, type SrLevel } from "./srLevels";

export type RuleKey = "pivot" | "pivot6m" | "pivot2y" | "pivotRecent" | "pivot3" | "strong" | "high52" | "ma60" | "ma120" | "volume" | "weekly" | "round" | "box20"
  | "closePivot" | "bodyPivot" | "wickZone" | "vp6m" | "avgCost";
export const RULES: { key: RuleKey; name: string; text: string }[] = [
  { key: "pivot", name: "꼭짓점 줄(지금 규칙)", text: "두 번 넘게 닿은 꼭짓점 묶음" },
  { key: "pivot6m", name: "꼭짓점 줄 · 6개월", text: "최근 6개월(125봉)에서만 찾은 꼭짓점 줄" },
  { key: "pivot2y", name: "꼭짓점 줄 · 2년", text: "최근 2년(500봉)에서 찾은 꼭짓점 줄" },
  { key: "pivotRecent", name: "최근에 닿은 줄", text: "꼭짓점 줄 중 최근 60봉 안에 닿은 줄" },
  { key: "pivot3", name: "3번 넘게 닿은 줄", text: "꼭짓점이 세 번 넘게 모인 값대" },
  { key: "strong", name: "'강' 줄", text: "지금 규칙에서 '강'으로 매긴 줄" },
  { key: "high52", name: "52주 최고·최저가", text: "1년 동안 가장 높았던 값과 가장 낮았던 값" },
  { key: "ma60", name: "60일 이동평균선", text: "오늘의 60일선 값" },
  { key: "ma120", name: "120일 이동평균선", text: "오늘의 120일선 값" },
  { key: "volume", name: "거래량 몰린 값대", text: "1년 거래량을 24칸으로 나눴을 때 가장 많이 거래된 3칸" },
  { key: "weekly", name: "주봉 꼭짓점", text: "주봉에서 앞뒤 3주 중 가장 높은·낮은 값" },
  { key: "round", name: "딱 떨어지는 가격", text: "100, 150, 50,000원처럼 끝자리가 0인 가격" },
  { key: "box20", name: "20일 최고·최저가", text: "최근 20일 동안 가장 높았던 값과 낮았던 값" },
  { key: "closePivot", name: "종가 꼭짓점 줄", text: "꼬리 말고 종가로만 찾은 꼭짓점이 두 번 넘게 모인 값대" },
  { key: "bodyPivot", name: "몸통 끝 줄", text: "캔들 몸통 위끝·아래끝(시가·종가 중 높은·낮은 값) 꼭짓점이 두 번 넘게 모인 값대" },
  { key: "wickZone", name: "긴 꼬리 모인 값대", text: "꼬리가 몸통의 2배 넘게 길었던 날의 꼬리 끝이 두 번 넘게 모인 값대" },
  { key: "vp6m", name: "6개월 매물대", text: "최근 6개월 거래량을 24칸으로 나눴을 때 가장 많이 거래된 3칸" },
  { key: "avgCost", name: "추정 평균 매입가", text: "최근 120일 거래량으로 가중한 평균 가격(사람들이 평균적으로 산 값)" },
];

export type Score = { held: number; broken: number; baseHeld: number; baseBroken: number };
export type Tournament = Record<RuleKey, { a: Score; b: Score }>;
export function emptyTournament(): Tournament {
  const z = (): Score => ({ held: 0, broken: 0, baseHeld: 0, baseBroken: 0 });
  return Object.fromEntries(RULES.map((r) => [r.key, { a: z(), b: z() }])) as Tournament;
}

// 종목을 이름으로 두 무리로 나눠요(매주 같은 무리가 되게 정해진 방법으로).
export function groupOf(ticker: string): "a" | "b" {
  let h = 0;
  for (const ch of ticker) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 2 ? "b" : "a";
}

function roundStep(p: number): number {
  return Math.pow(10, Math.floor(Math.log10(p)) - 1) * 5;
}

// 값들을 가까운 것끼리(폭 tol 안) 묶어, min개 넘게 모인 묶음의 평균값만 줄로 써요.
export function cluster(prices: number[], tol: number, min = 2): number[] {
  const groups: number[][] = [];
  for (const p of [...prices].sort((x, y) => x - y)) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(p / (g.reduce((s, x) => s + x, 0) / g.length) - 1) <= tol) g.push(p);
    else groups.push([p]);
  }
  return groups.filter((g) => g.length >= min).map((g) => g.reduce((s, x) => s + x, 0) / g.length);
}

// 꼬리가 몸통의 2배 넘고 폭(tol)보다 긴 날의 꼬리 끝
export function longWicks(bars: Candle[], tol: number): number[] {
  const out: number[] = [];
  for (const b of bars) {
    const body = Math.abs(b.close - b.open), top = Math.max(b.open, b.close), bottom = Math.min(b.open, b.close);
    const need = Math.max(2 * body, tol * b.close);
    if (bottom - b.low >= need) out.push(b.low);
    if (b.high - top >= need) out.push(b.high);
  }
  return out;
}

// 규칙마다 t봉까지의 차트로 후보 값들을 내요.
export function candidates(rule: RuleKey, past: Candle[], found?: SrLevel[]): number[] {
  const bars = past.slice(-LOOKBACK);
  const cur = bars[bars.length - 1].close;
  const lv = () => found ?? findLevels(past, cur);
  switch (rule) {
    case "pivot": return lv().map((l) => l.price);
    case "pivot6m": return findLevels(past, cur, 125).map((l) => l.price);
    case "pivot2y": return findLevels(past, cur, 500).map((l) => l.price);
    case "pivotRecent": {
      const last = Math.min(past.length, LOOKBACK) - 1;
      return lv().filter((l) => last - l.touches[l.touches.length - 1].i <= 60).map((l) => l.price);
    }
    case "pivot3": return lv().filter((l) => l.touches.length >= 3).map((l) => l.price);
    case "strong": return lv().filter((l) => l.strength === "강").map((l) => l.price);
    case "high52": return [Math.max(...bars.map((b) => b.high)), Math.min(...bars.map((b) => b.low))];
    case "ma60": case "ma120": {
      const n = rule === "ma60" ? 60 : 120;
      const v = sma(bars.map((b) => b.close), n).at(-1);
      return v ? [v] : [];
    }
    case "volume": return volumeProfile(bars, 24).sort((x, y) => y.volume - x.volume).slice(0, 3).map((x) => (x.low + x.high) / 2);
    case "weekly": return pivots(aggregate(bars, "W"), 3).map((p) => p.price);
    case "round": {
      const s = roundStep(cur);
      return [Math.floor(cur / s) * s, Math.ceil(cur / s) * s];
    }
    case "box20": {
      const x = bars.slice(-21, -1);
      return x.length ? [Math.max(...x.map((b) => b.high)), Math.min(...x.map((b) => b.low))] : [];
    }
    case "closePivot": return cluster(pivots(bars.map((b) => ({ ...b, high: b.close, low: b.close }))).map((p) => p.price), tolOf(bars));
    case "bodyPivot": return cluster(pivots(bars.map((b) => ({ ...b, high: Math.max(b.open, b.close), low: Math.min(b.open, b.close) }))).map((p) => p.price), tolOf(bars));
    case "wickZone": { const tol = tolOf(bars); return cluster(longWicks(bars, tol), tol); }
    case "vp6m": return volumeProfile(bars.slice(-125), 24).sort((x, y) => y.volume - x.volume).slice(0, 3).map((x) => (x.low + x.high) / 2);
    case "avgCost": {
      const x = bars.slice(-120);
      const v = x.reduce((s, b) => s + (b.volume ?? 0), 0);
      return v > 0 ? [x.reduce((s, b) => s + ((b.high + b.low + b.close) / 3) * (b.volume ?? 0), 0) / v] : [];
    }
  }
}

// 0~1 사이의 정해진 난수(같은 종목·같은 날이면 같은 값)
function noise(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// 값이 오면(60봉 안) 버텼는지: true/false, 안 오거나 모르면 null
function outcome(all: Candle[], t: number, price: number, kind: "low" | "high", tol: number, horizon: number, after?: number): boolean | null {
  for (let j = t + 1; j <= t + horizon && j < all.length; j++) {
    const b = all[j];
    const touched = kind === "low" ? b.low <= price * (1 + tol / 2) : b.high >= price * (1 - tol / 2);
    if (touched) return heldAfter(all, j, price, kind, tol, after);
  }
  return null;
}

// 짧게 보기(fast): 10봉 안에 닿은 줄만, 닿은 뒤 3봉 안에 튕겼나로 세요. 일봉 마감 기준의 "바로 다음 며칠" 반응이에요.
export const FAST = { horizon: 10, after: 3 };
export function compete(ticker: string, all: Candle[], out: Tournament = emptyTournament(), step = 10, horizon = 60, fast?: Tournament): Tournament {
  const g = groupOf(ticker);
  for (let t = LOOKBACK; t < all.length - horizon - 20; t += step) {
    const past = all.slice(0, t + 1);
    const tol = tolOf(past.slice(-LOOKBACK));
    const cur = all[t].close;
    const found = findLevels(past, cur);
    for (const r of RULES) {
      const vals = candidates(r.key, past, found);
      // 지금 값에서 폭보다 멀고 15% 안에 있는, 아래쪽·위쪽 가장 가까운 줄 하나씩
      const below = vals.filter((v) => v < cur * (1 - tol) && v > cur * 0.85).sort((x, y) => y - x)[0];
      const above = vals.filter((v) => v > cur * (1 + tol) && v < cur * 1.15).sort((x, y) => x - y)[0];
      for (const [v, kind] of [[below, "low"], [above, "high"]] as const) {
        if (v === undefined) continue;
        const s = out[r.key][g], f = fast?.[r.key][g];
        const tally = (x: Score, h: boolean | null, base: boolean) => {
          if (h === true) { if (base) x.baseHeld++; else x.held++; }
          else if (h === false) { if (base) x.baseBroken++; else x.broken++; }
        };
        tally(s, outcome(all, t, v, kind, tol, horizon), false);
        if (f) tally(f, outcome(all, t, v, kind, tol, FAST.horizon, FAST.after), false);
        // 비교용 아무 값 3개: 같은 쪽, 거리를 0.5~1.5배로 흔들고 이 규칙의 줄과 겹치지 않는 값
        for (let k = 0; k < 3; k++) {
          const dist = Math.abs(v / cur - 1) * (0.5 + noise(t * 31 + v + k * 7.77));
          const fake = kind === "low" ? cur * (1 - dist) : cur * (1 + dist);
          if (dist <= tol || vals.some((x) => Math.abs(x / fake - 1) <= tol)) continue;
          tally(s, outcome(all, t, fake, kind, tol, horizon), true);
          if (f) tally(f, outcome(all, t, fake, kind, tol, FAST.horizon, FAST.after), true);
        }
      }
    }
  }
  return out;
}

// 통과: 두 무리 모두 시험 300번 넘고, 둘 다 아무 값보다 3%p 넘게 잘 버티고, 그 차이가 우연으로 보기 어려울 때(z ≥ 2)
export const PASS_N = 300, PASS_GAP = 3;
export type Half = { rate: number | null; base: number | null; gap: number | null; n: number; z: number };
export function half(s: Score): Half {
  const n = s.held + s.broken, m = s.baseHeld + s.baseBroken;
  const rate = n ? (s.held / n) * 100 : null, base = m ? (s.baseHeld / m) * 100 : null;
  let z = 0;
  if (n && m) {
    const p = (s.held + s.baseHeld) / (n + m);
    const se = Math.sqrt(p * (1 - p) * (1 / n + 1 / m));
    z = se ? (s.held / n - s.baseHeld / m) / se : 0;
  }
  return { rate, base, gap: rate === null || base === null ? null : rate - base, n, z };
}
export function verdict(x: { a: Score; b: Score }): { pass: boolean; a: Half; b: Half } {
  const a = half(x.a), b = half(x.b);
  const ok = (h: Half) => h.n >= PASS_N && (h.gap ?? 0) > PASS_GAP && h.z >= 2;
  return { pass: ok(a) && ok(b), a, b };
}
