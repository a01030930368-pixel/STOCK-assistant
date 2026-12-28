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
