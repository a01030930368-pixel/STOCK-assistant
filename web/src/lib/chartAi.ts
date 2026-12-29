// 차트 AI 해설(서버 전용): DB의 일봉으로 앱이 다시 계산하고, 그 숫자만 AI에 넘겨요. 하루 한 번 저장.
import { query } from "@/lib/db";
import type { Candle } from "@/lib/candles";
import { geminiJson } from "@/lib/gemini";
import { marketOf } from "@/lib/journal";
import { analyze, backtest, emptyStats, factsOf, gradeMark, LOOKBACK, type CheckStats } from "@/lib/srLevels";
import { compete, emptyTournament, type Tournament } from "@/lib/srTournament";
import { calibrate, emptyCoverage, moveRange, type Coverage } from "@/lib/moveRange";
import { emptySignals, testSignals, type Signals } from "@/lib/srSignals";
import { bandSplit, entryOf, zones, type BandSplit, type Entry, type Zone } from "@/lib/myEntries";
import { CHART_SYSTEM, gridPrompt, parseGrid, parseLines, stockPrompt, type GridAi } from "@/lib/chartAiText";
import { addSample, emptyTable, evaluate, FEAT_LABEL, featAt, forecast, H, passes, rawAt, skill, stockOf, type Eval, type Raw, type Stock as FcStock, type Table } from "@/lib/forecast";
import { keyV2, labelsV2, marketOfTicker, withV2, type Ctx } from "@/lib/forecast2";

export const TICKER = /^[A-Z0-9.\-]{1,12}$/;
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

export function priceFmt(market: "KR" | "US") {
  return (v: number) => (market === "US" ? `$${v.toFixed(2)}` : Math.round(v).toLocaleString("ko-KR"));
}

async function candlesOf(ticker: string): Promise<Candle[]> {
  const rows = await query<{ day: string; open: string | null; high: string | null; low: string | null; close: string; volume: string | null }>(
    `SELECT * FROM (SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close, volume FROM price_history WHERE ticker = $1 ORDER BY day DESC LIMIT $2) t ORDER BY day`,
    [ticker, 520],
  ).catch(() => []);
  return rows.map((p) => {
    const close = Number(p.close);
    return { day: p.day, close, volume: p.volume === null ? null : Number(p.volume),
      open: p.open === null ? close : Number(p.open), high: p.high === null ? close : Number(p.high), low: p.low === null ? close : Number(p.low) };
  });
}

async function nameOf(ticker: string): Promise<string> {
  const r = await query<{ name: string }>(
    `SELECT name FROM (SELECT name, 1 r FROM holdings WHERE ticker = $1 UNION ALL SELECT name, 2 FROM watchlist WHERE ticker = $1
       UNION ALL SELECT name, 3 FROM isa_holdings WHERE ticker = $1 UNION ALL SELECT name, 4 FROM practice_pool WHERE ticker = $1) s
     WHERE name <> '' ORDER BY r LIMIT 1`, [ticker]).catch(() => []);
  return r[0]?.name ?? ticker;
}

async function factsFor(ticker: string): Promise<{ facts: string; marksKey: string } | null> {
  const candles = await candlesOf(ticker);
  const fmt = priceFmt(marketOf(ticker, "US"));
  const a = analyze(candles, null, fmt);
  if (!a) return null;
  const marks = await query<{ kind: "support" | "resistance"; low: string; high: string | null }>(
    "SELECT kind, low, high FROM chart_levels WHERE ticker = $1 ORDER BY id", [ticker]).catch(() => []);
  const graded = marks.map((m) => ({ kind: m.kind, low: Number(m.low),
    grade: gradeMark(candles, m.kind, Number(m.low), m.high === null ? null : Number(m.high), a.levels) }));
  const closes = candles.map((c) => c.close);
  const ranges = ([5, 20] as const).map((h) => moveRange(closes, h)).filter((r) => r !== null)
    .map((r) => `- 흔들림 범위: 지난 2년 동안 ${r.h}일 사이 움직임의 80%가 ${r.lo.toFixed(1)}% ~ +${r.hi.toFixed(1)}% 안`);
  return { facts: [factsOf(await nameOf(ticker), a, fmt, graded), ...ranges].join("\n"), marksKey: marks.map((m) => `${m.kind[0]}${Number(m.low)}`).join("|") };
}

async function cached<T>(key: string): Promise<T | null> {
  const r = await query<{ body: T }>("SELECT body FROM chart_ai WHERE key = $1 AND day = $2", [key, today()]).catch(() => []);
  return r[0]?.body ?? null;
}
async function save(key: string, body: unknown, model: string) {
  await query(
    `INSERT INTO chart_ai (key, day, body, model) VALUES ($1, $2, $3, $4)
     ON CONFLICT (key, day) DO UPDATE SET body = EXCLUDED.body, model = EXCLUDED.model, created_at = now()`,
    [key, today(), JSON.stringify(body), model],
  ).catch(() => undefined);
}

// 선을 새로 그으면 열쇠가 바뀌어서 다시 해설해요.
const stockKey = (ticker: string, marksKey: string) => `stock2:${ticker}:${marksKey}`;

export async function stockAi(ticker: string, peek = false): Promise<string[] | null> {
  const f = await factsFor(ticker);
  if (!f) {
    if (peek) return null;
    throw new Error("일봉이 30개보다 적어서 해설할 게 없어요");
  }
  const key = stockKey(ticker, f.marksKey);
  const hit = await cached<string[]>(key);
  if (hit || peek) return hit;
  const { value, model } = await geminiJson(CHART_SYSTEM, stockPrompt(f.facts), parseLines);
  await save(key, value, model);
  return value;
}

export async function gridAi(tickers: string[], peek = false): Promise<GridAi | null> {
  const list = [...new Set(tickers)].filter((t) => TICKER.test(t)).slice(0, 16);
  const key = `grid2:${[...list].sort().join(",")}`;
  const hit = await cached<GridAi>(key);
  if (hit || peek) return hit;
  const facts: { ticker: string; facts: string }[] = [];
  for (const t of list) {
    const f = await factsFor(t);
    if (f) facts.push({ ticker: t, facts: f.facts });
  }
  if (!facts.length) throw new Error("해설할 일봉이 있는 종목이 없어요");
  const { value, model } = await geminiJson(CHART_SYSTEM, gridPrompt(facts), (text) => parseGrid(text, facts.map((f) => f.ticker)));
  await save(key, value, model);
  return value;
}

// 과거 검증 성적: 일봉이 400개 넘는 모든 종목(보유·관심·연습 563종목)으로 일주일에 한 번 계산해 저장해요.
export type Check = { stats: CheckStats; tournament?: Tournament; fast?: Tournament; coverage?: Coverage; signals?: Signals; stocks: number; at: string };
let running: Promise<Check | null> | null = null;
export async function checkStats(): Promise<Check | null> {
  const r = await query<{ body: Check }>("SELECT body FROM chart_ai WHERE key = 'check5' AND day > current_date - 7 ORDER BY day DESC LIMIT 1").catch(() => []);
  if (r[0]) return r[0].body;
  running ??= (async () => {
    const tickers = await query<{ ticker: string }>(
      "SELECT ticker FROM price_history GROUP BY ticker HAVING count(*) >= 400 ORDER BY ticker LIMIT 800").catch(() => []);
    const stats = emptyStats();
    const tournament = emptyTournament();
    const fast = emptyTournament();
    const coverage = emptyCoverage();
    const signals = emptySignals();
    let stocks = 0;
    for (const { ticker } of tickers) {
      const rows = await query<{ open: string | null; high: string | null; low: string | null; close: string; volume: string | null; day: string }>(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close, volume FROM price_history WHERE ticker = $1 ORDER BY day", [ticker]).catch(() => []);
      const candles = rows.map((p) => {
        const close = Number(p.close);
        return { day: p.day, close, volume: p.volume === null ? null : Number(p.volume),
          open: p.open === null ? close : Number(p.open), high: p.high === null ? close : Number(p.high), low: p.low === null ? close : Number(p.low) };
      });
      backtest(candles, stats);
      compete(ticker, candles, tournament, 10, 60, fast);
      calibrate(candles, coverage);
      testSignals(ticker, candles, signals);
      stocks++;
      await new Promise((ok) => setImmediate(ok)); // 다른 화면이 멈추지 않게 종목마다 숨 돌려요
    }
    if (!stocks) return null;
    const body: Check = { stats, tournament, fast, coverage, signals, stocks, at: today() };
    await save("check5", body, "rules");
    return body;
  })().finally(() => { running = null; });
  return running;
}

// 내가 산 자리: 체결 기록의 매수마다 그날까지의 차트로 위치를 보고, 20일 뒤 결과를 붙여요. 10분 동안 기억해요.
let mineCache: { at: number; entries: (Entry & { ticker: string })[] } | null = null;
export async function myEntries(): Promise<(Entry & { ticker: string })[]> {
  if (mineCache && Date.now() - mineCache.at < 600_000) return mineCache.entries;
  const buys = await query<{ ticker: string; day: string; price: string }>(
    `SELECT ticker, to_char(trade_date, 'YYYY-MM-DD') AS day, sum(price * quantity) / NULLIF(sum(quantity), 0) AS price
     FROM trade_fills WHERE side = 'buy' AND NOT hidden GROUP BY ticker, trade_date ORDER BY trade_date`).catch(() => []);
  const byTicker = new Map<string, { day: string; price: number }[]>();
  for (const b of buys) if (b.price !== null) byTicker.set(b.ticker, [...(byTicker.get(b.ticker) ?? []), { day: b.day, price: Number(b.price) }]);
  const entries: (Entry & { ticker: string })[] = [];
  for (const [ticker, list] of byTicker) {
    const rows = await query<{ open: string | null; high: string | null; low: string | null; close: string; volume: string | null; day: string }>(
      "SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close, volume FROM price_history WHERE ticker = $1 ORDER BY day", [ticker]).catch(() => []);
    if (rows.length < 30) continue;
    const candles = rows.map((p) => {
      const close = Number(p.close);
      return { day: p.day, close, volume: p.volume === null ? null : Number(p.volume),
        open: p.open === null ? close : Number(p.open), high: p.high === null ? close : Number(p.high), low: p.low === null ? close : Number(p.low) };
    });
    for (const b of list) entries.push({ ticker, ...entryOf(candles, b) });
  }
  mineCache = { at: Date.now(), entries };
  return entries;
}
export async function mineFor(ticker: string): Promise<{ mine: Entry[]; all: Zone[]; total: number; band: BandSplit }> {
  const e = await myEntries();
  return { mine: e.filter((x) => x.ticker === ticker).reverse(), all: zones(e), total: e.filter((x) => x.zone !== null).length, band: bandSplit(e) };
}

// ---------------------------------------------------------------- 가격 예상 확률(AI 없음)
// 일봉이 400개 넘는 모든 종목으로 일주일에 한 번 표를 만들고 채점해서 저장해요. 종목 화면은 그 표로 바로 예보해요.
// 1차(차트 상황)와 2차(모멘텀·1주 반전·시장 흐름·큰 사건 날) 두 가지를 같은 방법으로 채점해요.
export type ForecastModel = { table: Table; eval: Eval; v2: { table: Table; eval: Eval; ctx: Ctx }; at: string };
let fcRunning: Promise<ForecastModel | null> | null = null;
export async function forecastModel(): Promise<ForecastModel | null> {
  const r = await query<{ body: ForecastModel }>("SELECT body FROM chart_ai WHERE key = 'forecast4' AND day > current_date - 7 ORDER BY day DESC LIMIT 1").catch(() => []);
  if (r[0]) return r[0].body;
  fcRunning ??= (async () => {
    const tickers = await query<{ ticker: string }>(
      "SELECT ticker FROM price_history GROUP BY ticker HAVING count(*) >= 400 ORDER BY ticker LIMIT 800").catch(() => []);
    const stocks: FcStock[] = [];
    for (const { ticker } of tickers) {
      stocks.push(stockOf(ticker, await allCandlesOf(ticker), 2));
      await new Promise((ok) => setImmediate(ok));
    }
    if (!stocks.length) return null;
    // 앞 60% 기간으로 만든 표로 뒤 40%를 채점해요.
    const days = stocks.flatMap((s) => s.s.map((x) => x.day)).sort();
    const cutoff = days[Math.floor(days.length * 0.6)];
    const tableOf = (list: FcStock[]) => {
      const t = emptyTable();
      for (const st of list) for (const s of st.s) addSample(t, s);
      return t;
    };
    const v2 = withV2(stocks);
    const body: ForecastModel = {
      table: tableOf(stocks), eval: evaluate(stocks, cutoff, 4),
      v2: { table: tableOf(v2.stocks), eval: evaluate(v2.stocks, cutoff, 4), ctx: v2.ctx },
      at: today(),
    };
    await save("forecast4", body, "rules");
    return body;
  })().finally(() => { fcRunning = null; });
  return fcRunning;
}

async function allCandlesOf(ticker: string): Promise<Candle[]> {
  const rows = await query<{ open: string | null; high: string | null; low: string | null; close: string; volume: string | null; day: string }>(
    "SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close, volume FROM price_history WHERE ticker = $1 ORDER BY day", [ticker]).catch(() => []);
  return rows.map((p) => {
    const close = Number(p.close);
    return { day: p.day, close, volume: p.volume === null ? null : Number(p.volume),
      open: p.open === null ? close : Number(p.open), high: p.high === null ? close : Number(p.high), low: p.low === null ? close : Number(p.low) };
  });
}

// 화면에 보낼 예보: 함수 대신 숫자로 풀어서 보내요. 손절은 지금 들고 있으면 가장 최근 매수일지의 손절값으로 계산해요.
// 2차가 통과하면 2차로, 아니면 1차가 통과하면 1차로, 둘 다 아니면 '평소'(흔들림만)로 보여 줘요.
type Grade = { pass: boolean; skill: [number, number]; n: number; up: Eval["up"] };
export type ForecastView = {
  k: number; model: number[]; base: number[]; up: number; baseUp: number; n: number;
  use: "v2" | "v1" | "base"; feat: string[]; cloud: { lo: number; hi: number; p: number }[];
  stop: { price: number; pct: number; p: number; base: number } | null;
  grade: { v1: Grade; v2: Grade; at: string };
  calib: { bins: Eval["volBins"]; stop: Eval["volStop"] }; // '평소'가 과거에 맞았는지
  live: Live; // 앱이 매일 남긴 예보의 실제 성적
};
// 실제 성적: 남겨 둔 예보 중 20거래일이 지난 것. 칸마다 말한 확률 합과 실제로 간 횟수.
export type Live = { n: number; said: number[]; real: number[]; first: string | null };
let liveCache: { at: number; v: Live } | null = null;
async function liveGrade(): Promise<Live> {
  if (liveCache && Date.now() - liveCache.at < 10 * 60_000) return liveCache.v;
  const rows = await query<{ ticker: string; day: string; close: string; k: string; probs: number[]; later: string | null }>(
    `SELECT f.ticker, to_char(f.day, 'YYYY-MM-DD') AS day, f.close, f.k, f.probs,
       (SELECT p.close FROM price_history p WHERE p.ticker = f.ticker AND p.day > f.day ORDER BY p.day OFFSET ${H - 1} LIMIT 1) AS later
     FROM forecast_log f WHERE f.day < current_date - 25 ORDER BY f.day`).catch(() => []);
  const v: Live = { n: 0, said: [0, 0, 0, 0], real: [0, 0, 0, 0], first: null };
  for (const r of rows) {
    if (r.later === null) continue;
    const ret = (Number(r.later) / Number(r.close) - 1) * 100, k = Number(r.k);
    const o = ret >= k ? 0 : ret >= 0 ? 1 : ret >= -k ? 2 : 3;
    v.n++; v.first ??= r.day;
    r.probs.forEach((p, j) => { v.said[j] += p; if (j === o) v.real[j]++; });
  }
  liveCache = { at: Date.now(), v };
  return v;
}
const gradeOf = (e: Eval): Grade => ({
  pass: passes(e), skill: [skill(e.halves[0], "model", "vol"), skill(e.halves[1], "model", "vol")], n: e.halves[0].n + e.halves[1].n, up: e.up,
});
// 보유·관심 종목은 하루 한 번 한꺼번에 기록해요(화면을 연 종목만 쌓이면 성적이 치우치니까).
let loggedOn = "";
async function logWatched() {
  if (loggedOn === today()) return;
  loggedOn = today();
  const list = await query<{ ticker: string }>("SELECT ticker FROM holdings WHERE quantity > 0 UNION SELECT ticker FROM watchlist").catch(() => []);
  for (const { ticker } of list) if (TICKER.test(ticker)) await forecastFor(ticker, false).catch(() => null);
}

export async function forecastFor(ticker: string, all = true): Promise<ForecastView | null> {
  const m = await forecastModel();
  if (!m) return null;
  if (all) void logWatched();
  const bars = await candlesOf(ticker);
  const g1 = gradeOf(m.eval), g2 = gradeOf(m.v2.eval);
  const use = g2.pass ? "v2" : g1.pass ? "v1" : "base";
  const mk = marketOfTicker(ticker);
  const keyOf = (x: Raw) => keyV2(x, m.v2.ctx.cuts[mk], m.v2.ctx.mkt[mk]);
  const f = use === "v2" ? forecast(bars, m.v2.table, true, keyOf) : forecast(bars, m.table, use === "v1");
  if (!f) return null;
  const [st] = await query<{ stop: string }>(
    `SELECT b.stop_price AS stop FROM buy_entries b JOIN positions p ON p.id = b.position_id
     WHERE p.ticker = $1 AND EXISTS (SELECT 1 FROM holdings h WHERE h.ticker = $1 AND h.quantity > 0)
     ORDER BY b.trade_date DESC, b.id DESC LIMIT 1`, [ticker]).catch(() => []);
  const cur = bars[bars.length - 1].close;
  const stopPrice = st ? Number(st.stop) : null;
  const stopPct = stopPrice && stopPrice < cur ? (stopPrice / cur - 1) * 100 : null;
  // 오늘 보여 준 '평소' 예보를 남겨 둬요(종목·날마다 한 번). 20거래일 뒤 실제와 견줘 채점해요.
  const last = bars[bars.length - 1];
  await query(
    `INSERT INTO forecast_log (ticker, day, close, k, probs) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (ticker, day) DO NOTHING`,
    [ticker, last.day, last.close, f.k, JSON.stringify(f.base.map((p) => Math.round(p * 10000) / 10000))],
  ).catch(() => undefined);
  const i = bars.length - 1;
  const v2key = (() => { const s = featAt(bars, i); return s ? keyOf(rawAt(bars, i, s.scale)) : null; })();
  return {
    k: f.k, model: f.model, base: f.base, up: f.up, baseUp: f.baseUp, n: f.n, use,
    feat: use === "v1" ? [FEAT_LABEL.trend[f.feat.trend], FEAT_LABEL.zone[f.feat.zone], FEAT_LABEL.vol[f.feat.vol], FEAT_LABEL.candle[f.feat.candle]]
      : v2key ? labelsV2(v2key) : [],
    cloud: f.cloud,
    stop: stopPct === null ? null : { price: stopPrice!, pct: stopPct, p: f.stop(stopPct), base: f.baseStop(stopPct) },
    grade: { v1: g1, v2: g2, at: m.at },
    calib: { bins: m.eval.volBins, stop: m.eval.volStop },
    live: await liveGrade(),
  };
}
