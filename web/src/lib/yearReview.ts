// 한 해 결산: 일기장(권)·매도·강평·메모로 그해 매매를 한 장에 모아요. DB와 무관한 순수 함수예요.
import type { Book, BookNote } from "./books";
import { HABITS, waterPages, type Habit, type Sale } from "./losses";

export type Pick = { key: string; bookKey: string; name: string; pnl: number; ret: number | null };
export type YearReview = {
  buys: number; sells: number; stocks: number;
  wins: number; sold: number; // 수익 낸 매도 / 실현 손익이 있는 매도
  realized: number;
  best: Pick[]; worst: Pick[];
  bought: { name: string; ticker: string; count: number }[];
  habits: { key: Habit; label: string; count: number; loss: number }[];
  rules: { kept: number; total: number };
  water: { total: number; wins: number };
  memos: { right: number; half: number; wrong: number };
  longest: { name: string; bookKey: string; days: number } | null;
};

const inYear = (day: string | null | undefined, year: string) => !!day && day.startsWith(year);
const gap = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function yearReview(year: string, books: Book[], sales: Sale[], reviews: Map<string, { followed_rules: boolean | null }>, notes: BookNote[]): YearReview {
  const pages = books.flatMap((b) => b.pages.filter((p) => inYear(p.day, year)).map((p) => ({ b, p })));
  const yearSales = sales.filter((s) => inYear(s.day, year));

  // 권마다 그해 실현 손익(원화)을 더해서 가장 잘한·아팠던 매매
  const byBook = new Map<string, Pick>();
  for (const s of yearSales) {
    const row = byBook.get(s.bookKey) ?? { key: `${s.market}:${s.ticker}`, bookKey: s.bookKey, name: s.name, pnl: 0, ret: null };
    row.pnl += s.pnl;
    const book = books.find((b) => b.key === s.bookKey);
    row.ret = book?.end && book.returnPct !== null ? book.returnPct : s.ret;
    byBook.set(s.bookKey, row);
  }
  const picks = [...byBook.values()];
  const best = picks.filter((x) => x.pnl > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 3);
  const worst = picks.filter((x) => x.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 3);

  const buyCount = new Map<string, { name: string; ticker: string; count: number }>();
  for (const { b, p } of pages) {
    if (p.side !== "buy") continue;
    const k = `${b.market}:${b.ticker}`;
    const row = buyCount.get(k) ?? { name: b.name, ticker: b.ticker, count: 0 };
    row.count += 1;
    buyCount.set(k, row);
  }

  const habits = HABITS.map((h) => {
    const yes = yearSales.filter((s) => s.tags[h.key]);
    return { key: h.key, label: h.did, count: yes.length, loss: yes.reduce((a, s) => a + Math.min(0, s.pnl), 0) };
  }).filter((h) => h.count > 0).sort((a, b) => a.loss - b.loss || b.count - a.count);

  const closed = books.filter((b) => inYear(b.end, year));
  let kept = 0, total = 0;
  for (const b of closed) {
    const r = reviews.get(b.key)?.followed_rules;
    if (r === null || r === undefined) continue;
    total += 1;
    if (r) kept += 1;
  }
  const watered = closed.filter((b) => waterPages(b).size > 0 && b.returnPct !== null);
  const longest = closed.filter((b) => b.start && !b.startedBefore)
    .map((b) => ({ name: b.name, bookKey: b.key, days: gap(b.start!, b.end!) }))
    .sort((a, b) => b.days - a.days)[0] ?? null;

  const memos = { right: 0, half: 0, wrong: 0 };
  for (const n of notes) if (inYear(n.day, year) && (n.verdict === "right" || n.verdict === "half" || n.verdict === "wrong")) memos[n.verdict] += 1;

  return {
    buys: pages.filter((x) => x.p.side === "buy").length,
    sells: pages.filter((x) => x.p.side === "sell").length,
    stocks: new Set(pages.map((x) => `${x.b.market}:${x.b.ticker}`)).size,
    wins: yearSales.filter((s) => s.pnl > 0).length, sold: yearSales.length,
    realized: yearSales.reduce((a, s) => a + s.pnl, 0),
    best, worst,
    bought: [...buyCount.values()].sort((a, b) => b.count - a.count).slice(0, 5),
    habits: habits.slice(0, 3),
    rules: { kept, total },
    water: { total: watered.length, wins: watered.filter((b) => b.returnPct! > 0).length },
    memos, longest,
  };
}
