// 그 종목을 처음 살 때 적는 '어디서 알게 됐나'와 출처별 성적표
import type { Book } from "./books";

export const SOURCES = [
  { key: "reels", icon: "📱", label: "릴스·쇼츠" },
  { key: "news", icon: "📰", label: "뉴스" },
  { key: "people", icon: "👥", label: "지인·커뮤니티" },
  { key: "self", icon: "🔍", label: "내가 찾음" },
  { key: "other", icon: "✏️", label: "기타" },
] as const;
export type SourceKey = (typeof SOURCES)[number]["key"];
export const isSource = (v: unknown): v is SourceKey => SOURCES.some((s) => s.key === v);
export const sourceOf = (k: SourceKey) => SOURCES.find((s) => s.key === k)!;

export type SourceRow = {
  key: SourceKey; icon: string; label: string;
  stocks: number; // 출처가 적힌 종목 수
  closed: number; closedAvg: number | null; wins: number; // 끝난 권: 실제 수익률
  open: number; openAvg: number | null; // 진행 중인 권: 지금 평가 수익률
};

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

// 권(book)마다 그 종목의 출처로 묶어요. 출처가 없는 종목은 빼요.
export function bySource(books: Book[], sources: Map<string, SourceKey>, year?: number): SourceRow[] {
  const rows: SourceRow[] = [];
  for (const s of SOURCES) {
    const mine = books.filter((b) => sources.get(b.ticker) === s.key && (year === undefined || (b.end ?? "9999").startsWith(String(year)) || (!b.end && (b.start ?? "").slice(0, 4) <= String(year))));
    if (!mine.length) continue;
    const closed = mine.filter((b) => b.end && b.returnPct !== null).map((b) => b.returnPct!);
    const open = mine.filter((b) => !b.end && b.returnPct !== null).map((b) => b.returnPct!);
    rows.push({
      key: s.key, icon: s.icon, label: s.label, stocks: new Set(mine.map((b) => b.ticker)).size,
      closed: closed.length, closedAvg: avg(closed), wins: closed.filter((x) => x > 0).length,
      open: open.length, openAvg: avg(open),
    });
  }
  return rows;
}
