import { query } from "./db";
import { isSource, type SourceKey } from "./ideaSource";

const safe = <T,>(sql: string, params: unknown[] = []) => query<T>(sql, params).catch(() => [] as T[]);

export async function loadSources(): Promise<Map<string, SourceKey>> {
  const rows = await safe<{ ticker: string; source: string }>("SELECT ticker, source FROM idea_sources");
  return new Map(rows.filter((r) => isSource(r.source)).map((r) => [r.ticker, r.source as SourceKey]));
}

// day보다 먼저 산 적이 있는 종목(= 이번이 처음 매수가 아닌 종목). 키움 기록보다 먼저 사서 체결이 없는 보유 종목도 넣어요.
export async function boughtBefore(day: string, skipEntry?: number): Promise<string[]> {
  const rows = await safe<{ ticker: string }>(
    `SELECT p.ticker FROM buy_entries b JOIN positions p ON p.id = b.position_id
       WHERE b.trade_date < $1 AND b.id <> COALESCE($2, -1)
     UNION SELECT ticker FROM trade_fills WHERE side = 'buy' AND NOT hidden AND trade_date < $1
     UNION SELECT h.ticker FROM held_all h WHERE NOT EXISTS (SELECT 1 FROM trade_fills f WHERE f.ticker = h.ticker AND f.side = 'buy')`,
    [day, skipEntry ?? null],
  );
  return rows.map((r) => r.ticker);
}

export async function sourceFor(ticker: string): Promise<SourceKey | null> {
  const [r] = await safe<{ source: string }>("SELECT source FROM idea_sources WHERE ticker = $1", [ticker]);
  return r && isSource(r.source) ? r.source : null;
}
