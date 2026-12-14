import { query } from "./db";
import { loadBooks } from "./booksData";
import { usdKrw } from "./fx";
import { sales, waterPages, type Sale } from "./losses";
import type { Book } from "./books";

// 매수 일지 번호 → 그때 적은 손절가
async function stopPrices(): Promise<Map<number, number>> {
  const rows = await query<{ id: number; stop_price: string }>("SELECT id, stop_price FROM buy_entries").catch(() => []);
  return new Map(rows.map((r) => [r.id, Number(r.stop_price)]));
}

export async function loadLossData(): Promise<{ books: Book[]; sales: Sale[]; fx: number }> {
  const [books, fx, stops] = await Promise.all([loadBooks(), usdKrw(), stopPrices()]);
  return { books, sales: sales(books, fx, stops), fx };
}

/** 권 키 → 그 권의 물타기 횟수 */
export const waterCounts = (books: Book[]) => new Map(books.map((b) => [b.key, waterPages(b).size]));
