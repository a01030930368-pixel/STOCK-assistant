// 가격 예상 확률: "20일 뒤 어디쯤 있을지"를 일기예보처럼 확률로 보여 줘요. 방향을 맞히는 신호가 아니에요.
//
// 두 가지를 견줘요.
// - 평소: 상황은 안 보고 '요즘 흔들림 크기'만 반영한 예보(모든 종목의 20일 움직임을 흔들림으로 나눠 모은 분포).
// - 상황 모델: 모든 종목에서 '지금과 비슷한 상황'(흐름·20일 위치·흔들림 크기·마지막 캔들 모양)이었던 날들이
//   20일 뒤 어떻게 됐는지 모은 분포. 종목마다 흔들림이 다르니 움직임을 '요즘 흔들림'으로 나눠서(z) 모으고, 지금 흔들림을 곱해 되돌려요.
//   그런 날이 적은 칸은 전체 분포 쪽으로 당겨서(축소) 우연히 튀는 숫자를 막아요.
// 모델이 평소보다 나은지는 evaluate가 채점해요: 앞 기간으로 표를 만들고 뒤 기간을, 다른 무리 종목으로 시험해요.
import type { Candle } from "./candles";

export const H = 20; // 며칠 뒤
const VOL_N = 60; // 요즘 흔들림: 최근 60일 하루 변동의 표준편차
const LONG_N = 250;
const OWN = 500; // 평소 분포에 쓰는 이 종목의 지난 기록(약 2년)
const MIN_OWN = 250;
export const Z_LO = -5, Z_HI = 5, Z_STEP = 0.1;
const NB = Math.round((Z_HI - Z_LO) / Z_STEP); // 100칸
// 축소 세기: 비슷한 날이 이만큼보다 적으면 전체 분포를 더 따라요. 하루씩 겹치는 20일 구간은 서로 닮아서
// 실제로는 날 수의 1/10쯤만 독립이라, 넉넉하게 잡아요.
const ALPHA = 1000;

export const TRENDS = ["up", "side", "down"] as const;
export const ZONES = ["low", "mid", "high"] as const;
export const VOLS = ["calm", "usual", "wild"] as const;
export const CANDLES = ["bull", "none", "bear"] as const;
export type Feat = { trend: (typeof TRENDS)[number]; zone: (typeof ZONES)[number]; vol: (typeof VOLS)[number]; candle: (typeof CANDLES)[number] };
export const FEAT_LABEL = {
  trend: { up: "오름세", side: "옆걸음", down: "내림세" },
  zone: { low: "20일 중 싼 쪽", mid: "20일 중 가운데", high: "20일 중 비싼 쪽" },
  vol: { calm: "평소보다 잔잔함", usual: "평소만큼 흔들림", wild: "평소보다 크게 흔들림" },
  candle: { bull: "오를 때 나오는 캔들(망치형·상승 장악형)", none: "특별한 캔들 없음", bear: "내릴 때 나오는 캔들(유성형·하락 장악형)" },
} as const;

export const cellKey = (f: Feat) => `${f.trend}|${f.zone}|${f.vol}|${f.candle}`;

function sd(xs: number[]): number {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1));
}

// 마지막 봉의 캔들 모양(교과서 정의 그대로)
export function candleOf(prev: Candle, c: Candle): Feat["candle"] {
  const body = Math.abs(c.close - c.open), range = c.high - c.low;
  if (!(range > 0)) return "none";
  const up = c.high - Math.max(c.open, c.close), down = Math.min(c.open, c.close) - c.low;
  const engulfUp = prev.close < prev.open && c.close > c.open && c.open <= prev.close && c.close >= prev.open;
  const engulfDown = prev.close > prev.open && c.close < c.open && c.open >= prev.close && c.close <= prev.open;
  const hammer = body > 0 && down >= 2 * body && up <= body * 0.5;
  const star = body > 0 && up >= 2 * body && down <= body * 0.5;
  if (engulfUp || hammer) return "bull";
  if (engulfDown || star) return "bear";
  return "none";
}

// i번째 봉까지(그날 포함)만 보고 상황과 요즘 흔들림을 정해요. 기록이 짧으면 null.
export function featAt(bars: Candle[], i: number): { f: Feat; scale: number } | null {
  if (i < LONG_N) return null;
  const lr = (k: number) => Math.log(bars[k].close / bars[k - 1].close);
  const recent: number[] = [], long: number[] = [];
  for (let k = i - LONG_N + 1; k <= i; k++) { const r = lr(k); long.push(r); if (k > i - VOL_N) recent.push(r); }
  const sRecent = sd(recent), sLong = sd(long);
  if (!(sRecent > 0) || !(sLong > 0)) return null;
  const ratio = sRecent / sLong;
  let s20 = 0, s60 = 0;
  for (let k = i - 59; k <= i; k++) { s60 += bars[k].close; if (k > i - 20) s20 += bars[k].close; }
  const m20 = s20 / 20, m60 = s60 / 60;
  let s60ago = 0;
  for (let k = i - 79; k <= i - 20; k++) s60ago += bars[k].close;
  const slope = (m60 / (s60ago / 60) - 1) * 100;
  const c = bars[i].close;
  const trend = c > m20 && m20 > m60 && slope > 1 ? "up" : c < m20 && m20 < m60 && slope < -1 ? "down" : "side";
  let hi = -Infinity, lo = Infinity;
  for (let k = i - 19; k <= i; k++) { hi = Math.max(hi, bars[k].high); lo = Math.min(lo, bars[k].low); }
  const pos = hi > lo ? (c - lo) / (hi - lo) : 0.5;
  const zone = pos < 1 / 3 ? "low" : pos > 2 / 3 ? "high" : "mid";
  const vol = ratio < 0.8 ? "calm" : ratio > 1.25 ? "wild" : "usual";
  return { f: { trend, zone, vol, candle: candleOf(bars[i - 1], bars[i]) }, scale: sRecent * Math.sqrt(H) };
}

// 2차 재료
// - mom: 12개월 모멘텀(1년 전 ~ 한 달 전 수익률, 최근 한 달은 빼요)
// - rev: 지난 1주(5일) 수익률(짧은 반전)
// - ev: 최근 20일 안에 '큰 사건 날'(하루 움직임이 요즘 하루 흔들림의 3배 넘고 거래량이 평소 2배 넘음)이 있었으면 그 방향. 실적 발표 같은 날을 대신 잡아요.
export function rawAt(bars: Candle[], i: number, scale: number): Raw {
  const c = bars[i].close;
  const mom = i >= LONG_N ? bars[i - 20].close / bars[i - LONG_N + 1].close - 1 : 0;
  const rev = c / bars[i - 5].close - 1;
  const sd1 = scale / Math.sqrt(H);
  let ev: Raw["ev"] = 0;
  for (let k = i; k > i - 20 && k > 20; k--) {
    const r = Math.log(bars[k].close / bars[k - 1].close);
    if (Math.abs(r) < 3 * sd1) continue;
    const v = bars[k].volume;
    if (v !== null) {
      let sum = 0, n = 0;
      for (let j = k - 20; j < k; j++) { const u = bars[j].volume; if (u !== null) { sum += u; n++; } }
      if (n && v < 2 * (sum / n)) continue;
    }
    ev = r > 0 ? 1 : -1;
    break;
  }
  return { mom, rev, ev };
}

// 학습 재료: 날마다 상황, 20일 뒤 z, 20일 동안 가장 깊이 내려간 z
// x: 2차 재료(연구에서 효과가 보고된 것)의 날값. 칸은 종목들을 같은 날끼리 견줘서 나중에 정해요(forecast2.ts).
export type Raw = { mom: number; rev: number; ev: -1 | 0 | 1 };
export type Sample = { day: string; key: string; z: number; zMin: number; scale: number; i: number; x: Raw };
export function samples(bars: Candle[], step = 1): Sample[] {
  const out: Sample[] = [];
  for (let i = LONG_N; i + H < bars.length; i += step) {
    const s = featAt(bars, i);
    if (!s) continue;
    const c = bars[i].close;
    let low = Infinity;
    for (let k = i + 1; k <= i + H; k++) low = Math.min(low, bars[k].low);
    out.push({ day: bars[i].day, key: cellKey(s.f), z: Math.log(bars[i + H].close / c) / s.scale, zMin: Math.log(Math.min(low, c) / c) / s.scale, scale: s.scale, i, x: rawAt(bars, i, s.scale) });
  }
  return out;
}

// 표: 칸마다 z 히스토그램(끝 칸 포함 NB+2칸)
export type Hist = number[];
// all.sz, sz2: z의 합과 제곱합. 표를 만든 기간의 평균 흐름(올랐던 시기면 +)을 빼는 데 써요.
export type Table = { all: { z: Hist; zMin: Hist; n: number; sz?: number; sz2?: number }; cells: Record<string, { z: Hist; zMin: Hist; n: number }> };
const bin = (z: number) => (z < Z_LO ? 0 : z >= Z_HI ? NB + 1 : 1 + Math.floor((z - Z_LO) / Z_STEP));
const zeros = () => new Array(NB + 2).fill(0);

export function emptyTable(): Table { return { all: { z: zeros(), zMin: zeros(), n: 0, sz: 0, sz2: 0 }, cells: {} }; }
export function addSample(t: Table, s: Sample) {
  const c = (t.cells[s.key] ??= { z: zeros(), zMin: zeros(), n: 0 });
  for (const h of [t.all, c]) { h.z[bin(s.z)]++; h.zMin[bin(s.zMin)]++; h.n++; }
  t.all.sz = (t.all.sz ?? 0) + s.z;
  t.all.sz2 = (t.all.sz2 ?? 0) + s.z * s.z;
}

// 상황 칸의 분포(전체 쪽으로 축소). 각 칸의 확률 배열.
export function cellDist(t: Table, key: string, which: "z" | "zMin" = "z"): number[] {
  const all = t.all[which], n0 = t.all.n || 1;
  const c = t.cells[key];
  const n = c?.n ?? 0;
  return all.map((a, j) => ((c ? c[which][j] : 0) + (ALPHA * a) / n0) / (n + ALPHA));
}
// 전체 분포(상황 무시, 흔들림 크기만 반영)
export function allDist(t: Table, which: "z" | "zMin" = "z"): number[] {
  const n0 = t.all.n || 1;
  return t.all[which].map((a) => a / n0);
}

export const driftOf = (t: Table) => (t.all.n && t.all.sz !== undefined ? t.all.sz / t.all.n : 0);
// 빼 줄 만큼: 표 기간의 평균 흐름. 앞으로는 '20일 뒤 평균 본전'으로 봐요.
// 표본이 적으면 평균 자체가 우연으로 흔들리니, 우연 범위(표준오차 2배)를 넘는 만큼만 빼요.
// 20일 수익은 날마다 겹쳐서, 서로 다른 표본은 n/20개쯤으로 쳐요(넉넉하게).
export function shiftOf(t: Table): number {
  const n = t.all.n, m = driftOf(t);
  if (!n || t.all.sz2 === undefined) return 0;
  const sd = Math.sqrt(Math.max(0, t.all.sz2 / n - m * m));
  const se = sd / Math.sqrt(Math.max(1, n / H));
  return Math.sign(m) * Math.max(0, Math.abs(m) - 2 * se);
}

// z 분포에서 'z < x' 확률(칸 안에서는 고르게 퍼졌다고 봐요)
export function cdf(p: number[], x: number): number {
  if (x < Z_LO) return p[0] * 0.5; // 끝 칸은 대충 절반
  if (x >= Z_HI) return 1 - p[NB + 1] * 0.5;
  const pos = (x - Z_LO) / Z_STEP, j = Math.floor(pos);
  let s = p[0];
  for (let k = 1; k <= j; k++) s += p[k];
  return s + p[j + 1] * (pos - j);
}

// 보여 줄 구간: −k, 0, +k (%) → 4칸. k는 이 종목의 20일 '보통 움직임'(절댓값 중앙값)을 보기 좋게 반올림.
const NICE = [2, 3, 5, 7, 10, 15, 20, 30, 40, 50];
export function edgeOf(typical: number): number {
  return NICE.reduce((b, x) => (Math.abs(x - typical) < Math.abs(b - typical) ? x : b), NICE[0]);
}
export function ownReturns(closes: number[], upto: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, upto - OWN); i + H <= upto; i++) out.push((closes[i + H] / closes[i] - 1) * 100);
  return out;
}
export function typicalMove(rets: number[]): number {
  const a = rets.map(Math.abs).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
}
// 평소: 이 종목의 지난 20일 움직임에서 각 칸의 비율
export function ownBins(rets: number[], k: number): number[] {
  const p = [0, 0, 0, 0];
  for (const r of rets) p[r >= k ? 0 : r >= 0 ? 1 : r >= -k ? 2 : 3]++;
  return p.map((x) => x / Math.max(1, rets.length));
}
// 모델: z 분포를 % 칸으로. 위에서부터 [+k 이상, 0~+k, −k~0, −k 이하]
// m: 빼 줄 평균 흐름(drift). 표를 만든 기간에 시장이 많이 올랐다고 앞으로도 그만큼 오른다고 보지 않게, 평균은 0으로 맞춰요.
export function modelBins(p: number[], scale: number, k: number, m = 0): number[] {
  const z = (pct: number) => Math.log(1 + pct / 100) / scale + m;
  const a = cdf(p, z(-k)), b = cdf(p, z(0)), c = cdf(p, z(k));
  return [1 - c, c - b, b - a, a];
}
const outcomeBin = (r: number, k: number) => (r >= k ? 0 : r >= 0 ? 1 : r >= -k ? 2 : 3);

// 순서 있는 칸의 점수(RPS): 낮을수록 잘 맞힌 거예요.
export function rps(p: number[], o: number): number {
  let cp = 0, co = 0, s = 0;
  for (let j = 0; j < p.length - 1; j++) { cp += p[j]; co += j === o ? 1 : 0; s += (cp - co) ** 2; }
  return s / (p.length - 1);
}

// ---------------------------------------------------------------- 채점
// base: 이 종목 지난 2년 그대로, vol: 흔들림 크기만 본 예보(상황 무시), model: 상황까지 본 예보
export type Score = { n: number; base: number; vol: number; model: number; zModel: number; zVol: number; zSit: number };
export type Calib = { lo: number; hi: number; n: number; said: number; real: number }[];
export type Eval = {
  halves: [Score, Score];
  up: Calib; // '오를 확률'이 이만큼이라고 한 날, 실제로 오른 비율
  bins: Calib; // 4칸 확률 전부
  stop: { n: number; base: number; vol: number; model: number }; // '−k 아래로 한 번이라도 내려갈 확률' Brier(낮을수록 좋음)
  // '평소' 예보가 맞는지: 4칸 각각 말한 확률의 평균과 실제로 그 칸에 간 비율, 손절(−k) 확률도 같은 식으로
  volBins: { n: number; said: number[]; real: number[] };
  volStop: { n: number; said: number; real: number };
  cutoff: string; stocks: number;
};
type Acc = { n: number; base: number; vol: number; model: number; dm: number[]; dv: number[]; ds: number[] };

const CAL_EDGES = [0, 0.2, 0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.7, 0.8, 1.0001];
function calib(): Calib { return CAL_EDGES.slice(0, -1).map((lo, j) => ({ lo, hi: CAL_EDGES[j + 1], n: 0, said: 0, real: 0 })); }
function addCal(c: Calib, p: number, hit: boolean) {
  const b = c.find((x) => p >= x.lo && p < x.hi);
  if (b) { b.n++; b.said += p; b.real += hit ? 1 : 0; }
}
function pairZ(d: number[]): number {
  if (d.length < 30) return 0;
  const m = d.reduce((s, x) => s + x, 0) / d.length;
  const s = sd(d);
  return s > 0 ? (m / s) * Math.sqrt(d.length) : 0;
}

// 채점에 필요한 것만 남긴 종목 기록(메모리를 아끼려고 봉 전체는 들고 있지 않아요)
export type Stock = { ticker: string; days: string[]; closes: number[]; minFwd: number[]; s: Sample[]; group: 0 | 1 };
export function stockOf(ticker: string, bars: Candle[], step = 1): Stock {
  const minFwd = bars.map((_, i) => {
    let m = Infinity;
    for (let j = i + 1; j <= Math.min(bars.length - 1, i + H); j++) m = Math.min(m, bars[j].low);
    return m;
  });
  return { ticker, days: bars.map((b) => b.day), closes: bars.map((b) => b.close), minFwd, s: samples(bars, step), group: groupOf(ticker) };
}
export function groupOf(ticker: string): 0 | 1 {
  let h = 0;
  for (const ch of ticker) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h % 2) as 0 | 1;
}

// 앞 기간(cutoff 전, 20일 여유)으로 한 무리의 표를 만들고, 다른 무리 종목의 뒤 기간을 채점해요.
export function evaluate(stocks: Stock[], cutoff: string, step = 3): Eval {
  const tables: [Table, Table] = [emptyTable(), emptyTable()];
  // 표는 cutoff보다 20거래일 이상 앞선 날만(그날의 20일 뒤가 cutoff를 넘지 않게)
  for (const st of stocks) for (const s of st.s) {
    const end = st.days[s.i + H];
    if (end && end < cutoff) addSample(tables[st.group], s);
  }
  const acc: [Acc, Acc] = [{ n: 0, base: 0, vol: 0, model: 0, dm: [], dv: [], ds: [] }, { n: 0, base: 0, vol: 0, model: 0, dm: [], dv: [], ds: [] }];
  const up = calib(), bins = calib();
  const stop = { n: 0, base: 0, vol: 0, model: 0 };
  const volBins = { n: 0, said: [0, 0, 0, 0], real: [0, 0, 0, 0] };
  const volStop = { n: 0, said: 0, real: 0 };
  for (const st of stocks) {
    const t = tables[st.group === 0 ? 1 : 0]; // 다른 무리로 만든 표
    if (!t.all.n) continue;
    const { closes, minFwd } = st;
    for (const s of st.s) {
      if (s.day < cutoff || (s.i - st.s[0].i) % step !== 0) continue;
      const own = ownReturns(closes, s.i);
      if (own.length < MIN_OWN - H) continue;
      const k = edgeOf(typicalMove(own));
      const r = (closes[s.i + H] / closes[s.i] - 1) * 100;
      const o = outcomeBin(r, k);
      const pBase = ownBins(own, k);
      const m = shiftOf(t);
      const pVol = modelBins(allDist(t), s.scale, k, m);
      const pModel = modelBins(cellDist(t, s.key), s.scale, k, m);
      const a = acc[st.group];
      const rb = rps(pBase, o), rv = rps(pVol, o), rm = rps(pModel, o);
      a.n++; a.base += rb; a.vol += rv; a.model += rm; a.dm.push(rb - rm); a.dv.push(rb - rv); a.ds.push(rv - rm);
      volBins.n++; pVol.forEach((p, j) => { volBins.said[j] += p; if (j === o) volBins.real[j]++; });
      const pUp = pModel[0] + pModel[1];
      addCal(up, pUp, r >= 0);
      pModel.forEach((p, j) => addCal(bins, p, j === o));
      // 손절: 20일 안에 −k 아래로 내려간 적이 있는지
      const hit = (minFwd[s.i] / closes[s.i] - 1) * 100 <= -k;
      let ownHit = 0, ownN = 0;
      for (let i = Math.max(0, s.i - OWN); i + H <= s.i; i++) { ownN++; if ((minFwd[i] / closes[i] - 1) * 100 <= -k) ownHit++; }
      const pb = ownN ? ownHit / ownN : 0;
      const zk = Math.log(1 - k / 100) / s.scale;
      const pm = cdf(cellDist(t, s.key, "zMin"), zk), pv = cdf(allDist(t, "zMin"), zk), y = hit ? 1 : 0;
      volStop.n++; volStop.said += pv; volStop.real += y;
      stop.n++; stop.base += (pb - y) ** 2; stop.vol += (pv - y) ** 2; stop.model += (pm - y) ** 2;
    }
  }
  const score = (a: Acc): Score => ({
    n: a.n, base: a.n ? a.base / a.n : 0, vol: a.n ? a.vol / a.n : 0, model: a.n ? a.model / a.n : 0, zModel: pairZ(a.dm), zVol: pairZ(a.dv), zSit: pairZ(a.ds),
  });
  return { halves: [score(acc[0]), score(acc[1])], up, bins, stop: { n: stop.n, base: stop.n ? stop.base / stop.n : 0, vol: stop.n ? stop.vol / stop.n : 0, model: stop.n ? stop.model / stop.n : 0 }, volBins, volStop, cutoff, stocks: stocks.length };
}

// 나아진 정도(%): 비교 대상 점수보다 몇 % 덜 틀렸나
export const skill = (s: Score, which: "model" | "vol" = "model", than: "base" | "vol" = "base") => (s[than] > 0 ? (1 - s[which] / s[than]) * 100 : 0);
// 통과: '상황'이 쓸모 있는지 = 흔들림만 본 예보보다 나은지. 두 무리 모두 3000번 넘게 시험, 0.3% 넘게 나아짐, 우연이 아님(z ≥ 2).
// (무작위 차트에서는 ±0.1% 안, 20일 위치에 일부러 심은 뚜렷한 버릇은 +0.8%쯤 나와요. 이 점수는 원래 작게 움직여요.)
export const SKILL_MIN = 0.3;
// (이 종목 지난 2년 그대로는 무작위 차트에서도 쉽게 지는 약한 기준이라 통과 기준으로 쓰지 않아요.)
export const passes = (e: Eval) => e.halves.every((h) => h.n >= 3000 && skill(h, "model", "vol") > SKILL_MIN && h.zSit >= 2);

// ---------------------------------------------------------------- 지금 예보
export type Forecast = {
  k: number; feat: Feat; n: number; // n: 표에서 같은 상황이었던 날 수
  model: number[]; base: number[]; // [+k 이상, 0~+k, −k~0, −k 이하]. base는 상황을 안 본 '평소' 예보
  up: number; baseUp: number;
  stop: (pct: number) => number; // 20일 안에 pct%(음수) 아래로 내려갈 확률
  baseStop: (pct: number) => number;
  cloud: { lo: number; hi: number; p: number }[]; // 가격 사다리용: % 구간마다 20일 뒤 있을 확률
};
// situational=false면 상황을 빼고 흔들림만 본 '평소' 예보를 그대로 내요(과거 채점에서 상황이 쓸모없을 때).
export function forecast(bars: Candle[], t: Table, situational = true, keyOf?: (x: Raw) => string): Forecast | null {
  const i = bars.length - 1;
  const s = featAt(bars, i);
  const closes = bars.map((b) => b.close);
  const own = ownReturns(closes, i);
  if (!s || own.length < MIN_OWN - H || !t.all.n) return null;
  const k = edgeOf(typicalMove(own));
  const key = keyOf ? keyOf(rawAt(bars, i, s.scale)) : cellKey(s.f);
  const p = situational ? cellDist(t, key) : allDist(t);
  const pMin = situational ? cellDist(t, key, "zMin") : allDist(t, "zMin");
  const m = shiftOf(t);
  const model = modelBins(p, s.scale, k, m);
  const base = modelBins(allDist(t), s.scale, k, m); // 평소: 상황은 안 보고 지금 흔들림 크기만 본 예보
  const step = k / 2;
  const cloud: Forecast["cloud"] = [];
  for (let lo = -3 * k; lo < 3 * k; lo += step) {
    const z = (pct: number) => Math.log(Math.max(0.01, 1 + pct / 100)) / s.scale + m;
    cloud.push({ lo, hi: lo + step, p: cdf(p, z(lo + step)) - cdf(p, z(lo)) });
  }
  return {
    k, feat: s.f, n: t.cells[key]?.n ?? 0, model, base, up: model[0] + model[1], baseUp: base[0] + base[1],
    stop: (pct) => cdf(pMin, Math.log(Math.max(0.01, 1 + pct / 100)) / s.scale),
    baseStop: (pct) => cdf(allDist(t, "zMin"), Math.log(Math.max(0.01, 1 + pct / 100)) / s.scale), cloud,
  };
}
