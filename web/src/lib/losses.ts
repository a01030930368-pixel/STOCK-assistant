// 손실 원인 지도와 물타기 점검. 일기장(권)의 매수·매도 기록만으로 계산해요.
import type { Book, Market } from "./books";

export type Habit = "water" | "overStop" | "quick" | "noJournal";
export const HABITS: { key: Habit; label: string; short: string; did: string }[] = [
  { key: "water", label: "물타기한", short: "물타기", did: "물타기 함" },
  { key: "overStop", label: "손절선 넘겨 판", short: "손절선 넘김", did: "손절선 넘겨 팜" },
  { key: "quick", label: "1주 안에 판", short: "1주 안 매도", did: "1주 안에 팜" },
  { key: "noJournal", label: "일지 없이 산", short: "일지 없이 삼", did: "일지 없이 삼" },
];

export type Sale = {
  id: string; bookKey: string; market: Market; ticker: string; name: string; day: string;
  pnl: number; // 원화(미국은 지금 환율로)
  ret: number; // 평단 대비 %
  days: number | null;
  tags: Record<Habit, boolean>;
};

const EPS = 1e-9;
const dayGap = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** 평단보다 싸게 더 산 매수(물타기) 줄의 id. 평단은 그 매수 바로 전 값으로 봐요. */
export function waterPages(b: Book): Set<string> {
  const out = new Set<string>();
  for (const p of b.pages) {
    if (p.side !== "buy" || p.label !== "추가 매수" || p.avgCost === null) continue;
    const before = p.held - p.quantity;
    if (before <= EPS) continue;
    const prevAvg = (p.held * p.avgCost - p.quantity * p.price) / before;
    if (prevAvg > 0 && p.price < prevAvg * 0.999) out.add(p.id);
  }
  return out;
}

/** 물타기한 매수 바로 전 평단(일기장·일지에 보여 줘요) */
export function prevAvg(b: Book, pageId: string): number | null {
  const p = b.pages.find((x) => x.id === pageId);
  if (!p || p.avgCost === null) return null;
  const before = p.held - p.quantity;
  return before > EPS ? (p.held * p.avgCost - p.quantity * p.price) / before : null;
}

/** 실현 손익이 있는 매도마다 한 줄. stops: 매수 일지 번호 → 손절가 */
export function sales(books: Book[], usdKrw: number, stops: Map<number, number>): Sale[] {
  const out: Sale[] = [];
  for (const b of books) {
    const water = waterPages(b);
    const journal = !b.startedBefore && b.pages.find((p) => p.side === "buy")?.entryId != null;
    let watered = false, stop: number | null = null;
    for (const p of b.pages) {
      if (p.side === "buy") {
        if (water.has(p.id)) watered = true;
        if (p.entryId !== null && stops.has(p.entryId)) stop = stops.get(p.entryId)!;
        continue;
      }
      if (p.pnl === null || p.avgCost === null || !(p.avgCost > 0)) continue;
      const fx = b.market === "US" ? usdKrw : 1;
      if (!(fx > 0)) continue;
      const days = b.start ? dayGap(b.start, p.day) : null;
      out.push({
        id: p.id, bookKey: b.key, market: b.market, ticker: b.ticker, name: b.name, day: p.day,
        pnl: p.pnl * fx, ret: Math.round((p.price / p.avgCost - 1) * 1000) / 10, days,
        tags: { water: watered, overStop: stop !== null && p.price < stop, quick: days !== null && days <= 7, noJournal: !journal },
      });
    }
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

export function since(list: Sale[], from: string): Sale[] {
  return from ? list.filter((s) => s.day > from) : list;
}

const lossOf = (list: Sale[]) => list.reduce((s, x) => s + Math.min(0, x.pnl), 0);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const stockKey = (s: Sale) => `${s.market}:${s.ticker}`;

export type HabitRow = {
  key: Habit; label: string; short: string; did: string;
  loss: number; share: number; stocks: number; sales: Sale[];
  yes: { count: number; avg: number | null }; no: { count: number; avg: number | null };
};
export type StockRow = { key: string; name: string; ticker: string; bookKey: string; pnl: number; habits: Habit[]; waterCount: number };
export type Bucket = { label: string; loss: number; count: number };
export type Month = { month: string; pnl: number; count: number; cause: string | null };

export type LossMap = {
  count: number; loss: number; gain: number; net: number;
  habits: HabitRow[]; stocks: StockRow[]; periods: Bucket[]; markets: Bucket[]; months: Month[];
  headline: { text: string; names: string[] } | null;
};

const PERIODS: { label: string; max: number }[] = [
  { label: "1주 안", max: 7 }, { label: "1~4주", max: 28 }, { label: "1~3달", max: 90 }, { label: "3달 넘게", max: Infinity },
];

function monthKeys(last: string, n: number): string[] {
  const [y, m] = last.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

export function analyze(list: Sale[], today: string, waterCount: (s: Sale) => number = () => 0): LossMap {
  const loss = lossOf(list), gain = list.reduce((s, x) => s + Math.max(0, x.pnl), 0);
  const habits: HabitRow[] = HABITS.map((h) => {
    const yes = list.filter((s) => s.tags[h.key]), no = list.filter((s) => !s.tags[h.key]);
    const l = lossOf(yes);
    return {
      ...h, loss: l, share: loss < 0 ? Math.round((l / loss) * 100) : 0,
      stocks: new Set(yes.filter((s) => s.pnl < 0).map(stockKey)).size, sales: yes,
      yes: { count: yes.length, avg: avg(yes.map((s) => s.ret)) }, no: { count: no.length, avg: avg(no.map((s) => s.ret)) },
    };
  }).sort((a, b) => a.loss - b.loss);

  const byStock = new Map<string, StockRow>();
  for (const s of list) {
    const k = stockKey(s);
    const row = byStock.get(k) ?? { key: k, name: s.name, ticker: s.ticker, bookKey: s.bookKey, pnl: 0, habits: [], waterCount: 0 };
    row.pnl += s.pnl;
    row.bookKey = s.bookKey;
    row.waterCount = Math.max(row.waterCount, waterCount(s));
    for (const h of HABITS) if (s.tags[h.key] && !row.habits.includes(h.key)) row.habits.push(h.key);
    byStock.set(k, row);
  }
  const stocks = [...byStock.values()].filter((r) => r.pnl < 0).sort((a, b) => a.pnl - b.pnl);

  const periods = PERIODS.map((p, i) => {
    const min = i ? PERIODS[i - 1].max : -1;
    const xs = list.filter((s) => s.days !== null && s.days > min && s.days <= p.max);
    return { label: p.label, loss: lossOf(xs), count: xs.length };
  });
  const markets = (["KR", "US"] as const).map((m) => {
    const xs = list.filter((s) => s.market === m);
    return { label: m === "KR" ? "국내" : "미국", loss: lossOf(xs), count: xs.length };
  });

  const months = monthKeys(today.slice(0, 7), 6).map((month) => {
    const xs = list.filter((s) => s.day.startsWith(month));
    let cause: string | null = null, worst = 0;
    for (const h of HABITS) {
      const l = lossOf(xs.filter((s) => s.tags[h.key]));
      if (l < worst) { worst = l; cause = h.short; }
    }
    return { month, pnl: xs.reduce((s, x) => s + x.pnl, 0), count: xs.length, cause };
  });

  const top = habits[0];
  const headline = top && top.loss < 0 && top.share > 0
    ? {
        text: `손실의 ${top.share}%는 ${top.label} ${top.stocks}종목에서 나왔어요`,
        names: [...new Set(top.sales.filter((s) => s.pnl < 0).sort((a, b) => a.pnl - b.pnl).map((s) => s.name))].slice(0, 4),
      }
    : null;
  return { count: list.length, loss, gain, net: loss + gain, habits, stocks, periods, markets, months, headline };
}

export type WaterStats = {
  total: number; // 끝난 권 중 물타기한 권
  wins: number; avg: number | null; // 물타기한 권의 수익 낸 수, 평균 수익률
  otherAvg: number | null; otherCount: number;
  recent: { key: string; name: string; returnPct: number }[]; // 오래된 것부터 최근 10권
};

/** 끝난 권만 봐요. 진행 중인 권은 결과를 모르니까요. */
export function waterStats(books: Book[]): WaterStats {
  const closed = books.filter((b) => b.end && b.returnPct !== null);
  const watered = closed.filter((b) => waterPages(b).size > 0).sort((a, b) => (a.end! < b.end! ? -1 : 1));
  const other = closed.filter((b) => waterPages(b).size === 0);
  return {
    total: watered.length, wins: watered.filter((b) => b.returnPct! > 0).length,
    avg: avg(watered.map((b) => b.returnPct!)), otherAvg: avg(other.map((b) => b.returnPct!)), otherCount: other.length,
    recent: watered.slice(-10).map((b) => ({ key: b.key, name: b.name, returnPct: b.returnPct! })),
  };
}

export const RANGES = [
  { key: "3m", label: "3개월", months: 3 }, { key: "6m", label: "6개월", months: 6 }, { key: "all", label: "전체", months: null },
] as const;
export type RangeKey = (typeof RANGES)[number]["key"];

export function fromDay(today: string, months: number | null): string {
  if (months === null) return "";
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}
