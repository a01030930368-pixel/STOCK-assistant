import Link from "next/link";
import SourceBoard from "@/app/_components/SourceBoard";
import { bySource } from "@/lib/ideaSource";
import { loadSources } from "@/lib/ideaSourceData";
import { query } from "@/lib/db";
import { today } from "@/lib/format";
import { manwon } from "@/lib/crisis";
import { dailyChanges, yearSummary, type AssetRow } from "@/lib/daily";
import { loadLossData } from "@/lib/lossesData";
import { loadBookNotes, loadReviews } from "@/lib/booksData";
import { marketMonth, type Closes } from "@/lib/vsMarket";
import { yearReview, type Pick } from "@/lib/yearReview";
import PortfolioNav from "@/app/_components/PortfolioNav";

export const dynamic = "force-dynamic";

const safe = <T,>(sql: string, params: unknown[] = []) => query<T>(sql, params).catch(() => [] as T[]);
const cls = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "up" : "down");
const sp = (v: number | null) => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const bookHref = (key: string) => `/journal/books?b=${encodeURIComponent(key)}`;

// 한 해 결산: 맨 위 큰 카드(그해 수익률과 세 줄) + 아래 한 장 대시보드
export default async function YearPage({ searchParams }: { searchParams: Promise<{ y?: string }> }) {
  const now = today();
  const raw = (await searchParams).y;
  const year = raw && /^20\d\d$/.test(raw) ? raw : now.slice(0, 4);

  const start = "(SELECT (value #>> '{}')::date FROM app_settings WHERE key = 'asset_start' AND value #>> '{}' <> '')";
  const rows = (await safe<{ day: string; total: string }>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, total FROM asset_history
      WHERE day >= coalesce(${start}, '1900-01-01') ORDER BY day`)).map((r): AssetRow => ({ day: r.day, total: Number(r.total) }));
  const flows = new Map<string, number>();
  for (const f of await safe<{ day: string; amount: string }>("SELECT to_char(day, 'YYYY-MM-DD') AS day, amount FROM cash_flows WHERE NOT hidden"))
    flows.set(f.day, (flows.get(f.day) ?? 0) + Number(f.amount));
  const yr = yearSummary(rows, dailyChanges(rows, flows), year, flows);

  const [{ books, sales, fx }, reviews, notes] = await Promise.all([loadLossData(), loadReviews(), loadBookNotes()]);
  const r = yearReview(year, books, sales, reviews, notes);
  const sources = await loadSources();

  // 시장 대비: 코스피·나스닥을 지금 내 국내·미국 비중으로 섞어서, 기록이 있는 기간만
  const from = yr.from ?? `${year}-01-01`;
  const to = `${year}-12-31` < now ? `${year}-12-31` : now;
  const idx = await safe<{ code: string; day: string; close: string }>(
    `SELECT code, to_char(day, 'YYYY-MM-DD') AS day, close FROM sector_daily
     WHERE market = 'MK' AND code IN ('KOSPI', 'NASDAQ') AND day BETWEEN $1::date - 14 AND $2::date ORDER BY day`, [from, to]);
  const closes = (code: string): Closes => idx.filter((x) => x.code === code).map((x) => [x.day, Number(x.close)]);
  const weights = await safe<{ market: string; value: string }>(
    `SELECT market, sum(eval_amount) AS value FROM (SELECT market, eval_amount FROM holdings UNION ALL SELECT 'KR', eval_amount FROM isa_holdings) x GROUP BY market`);
  const kr = Number(weights.find((w) => w.market === "KR")?.value ?? 0), us = Number(weights.find((w) => w.market === "US")?.value ?? 0) * fx;
  const mk = idx.length ? marketMonth(closes("KOSPI"), closes("NASDAQ"), from, to, kr + us > 0 ? kr / (kr + us) : 0.5, yr.pct, []) : null;

  const maxM = Math.max(1, ...yr.months.map((m) => Math.abs(m.pct ?? 0)));
  const best = r.best[0], worst = r.worst[0];
  const shown = yr.months.filter((m) => m.pct !== null);
  const empty = yr.change === null && r.buys + r.sells === 0;

  return (
    <>
      <div className="board-head">
        <h1>포트폴리오</h1>
        <PortfolioNav on="daily" />
      </div>
      <div className="year-nav">
        <Link href="/daily" className="year-back">← 달력</Link>
        <Link href={`/year?y=${Number(year) - 1}`} aria-label="지난해">‹</Link>
        <b>{year}년 결산</b>
        <Link href={`/year?y=${Number(year) + 1}`} aria-label="다음 해">›</Link>
        {to < `${year}-12-31` && year === now.slice(0, 4) && <span className="muted">오늘까지</span>}
      </div>

      {empty ? <p className="muted">{year}년에는 기록이 없어요.</p> : (
        <>
          <section className="year-hero">
            <div className="year-hero-num">
              <span className="muted">{year}년 내 수익률{yr.from ? ` · ${Number(yr.from.slice(5, 7))}월 ${Number(yr.from.slice(8))}일부터` : ""}</span>
              <b className={cls(yr.pct)}>{sp(yr.pct)}</b>
              <span className={cls(yr.change)}>{yr.change !== null ? manwon(yr.change) : "총자산 기록 없음"}</span>
              {mk?.gap != null && <span>시장보다 <b className={cls(mk.gap)}>{mk.gap > 0 ? "+" : ""}{mk.gap.toFixed(1)}%p</b> <span className="muted">(시장 {sp(mk.market)})</span></span>}
            </div>
            <ul className="year-hero-lines">
              <li>🛒 <b>{r.buys}번 사고 {r.sells}번 팔았어요</b> <span className="muted">· {r.stocks}종목</span></li>
              <li>🏆 가장 잘한 매매 {best ? <><Link href={bookHref(best.bookKey)}>{best.name}</Link> <b className="up">{manwon(best.pnl)}</b></> : <span className="muted">아직 없어요</span>}</li>
              <li>💧 가장 아팠던 매매 {worst ? <><Link href={bookHref(worst.bookKey)}>{worst.name}</Link> <b className="down">{manwon(worst.pnl)}</b></> : <span className="muted">없어요</span>}</li>
            </ul>
          </section>

          <div className="stats five">
            <div className="stat"><div className="stat-label">판 것 손익</div><div className={`stat-value ${cls(r.realized)}`}>{manwon(r.realized)}</div><div className="stat-sub">{r.sold}번 매도</div></div>
            <div className="stat"><div className="stat-label">수익 낸 매도</div><div className="stat-value">{r.sold ? `${Math.round((r.wins / r.sold) * 100)}%` : "-"}</div><div className="stat-sub">{r.wins} / {r.sold}번</div></div>
            <div className="stat"><div className="stat-label">원칙 지킴</div><div className="stat-value">{r.rules.total ? `${Math.round((r.rules.kept / r.rules.total) * 100)}%` : "-"}</div><div className="stat-sub">{r.rules.total ? `강평 ${r.rules.total}권 중 ${r.rules.kept}권` : "강평에 적은 게 없어요"}</div></div>
            <div className="stat"><div className="stat-label">물타기</div><div className="stat-value">{r.water.total ? `${r.water.wins} / ${r.water.total}` : "-"}</div><div className="stat-sub">{r.water.total ? "끝난 권 중 수익 낸 수" : "물타기한 끝난 권 없음"}</div></div>
            <div className="stat"><div className="stat-label">메모 생각</div><div className="stat-value">{r.memos.right + r.memos.half + r.memos.wrong ? `맞음 ${r.memos.right} · 틀림 ${r.memos.wrong}` : "-"}</div><div className="stat-sub">{r.memos.half ? `반반 ${r.memos.half}개` : "결과를 적은 메모"}</div></div>
          </div>

          {shown.length > 0 && (
            <section className="panel">
              <div className="panel-title">달마다 수익률 <span className="muted">누르면 그 달 달력</span></div>
              <div className="year-bars">
                {yr.months.map((m) => (
                  <Link key={m.month} href={`/daily?m=${m.month}`} className="year-bar" title={m.change !== null ? manwon(m.change) : "기록 없음"}>
                    <span className="year-bar-top">{m.pct !== null && m.pct > 0 && <span className={`year-bar-fill up`} style={{ height: `${(m.pct / maxM) * 100}%` }} />}</span>
                    <span className="year-bar-bot">{m.pct !== null && m.pct < 0 && <span className={`year-bar-fill down`} style={{ height: `${(-m.pct / maxM) * 100}%` }} />}</span>
                    <span className={`year-bar-val ${cls(m.pct)}`}>{m.pct !== null ? sp(m.pct) : ""}</span>
                    <span className="year-bar-m">{Number(m.month.slice(5))}월</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <div className="duo year-duo">
            <PickList title="🏆 잘한 매매" list={r.best} empty="수익 낸 매도가 없어요" />
            <PickList title="💧 아팠던 매매" list={r.worst} empty="손실 난 매도가 없어요" />
            <section className="panel">
              <div className="panel-title">🛒 많이 산 종목</div>
              {r.bought.length ? <ol className="year-list">{r.bought.map((b) => (
                <li key={b.ticker}><Link href={`/stock/${encodeURIComponent(b.ticker)}`}>{b.name}</Link><span className="muted">{b.count}번</span></li>
              ))}</ol> : <p className="muted">산 종목이 없어요</p>}
              {r.longest && <p className="muted year-note">가장 오래 들고 있다 판 종목: <Link href={bookHref(r.longest.bookKey)}>{r.longest.name}</Link> {r.longest.days}일</p>}
            </section>
            <SourceBoard rows={bySource(books, sources, Number(year))} note={`${year}년에 판 것·들고 있는 것`} />
            <section className="panel">
              <div className="panel-title">⚠️ 자주 한 실수 <Link href="/losses" className="muted">손실 원인 →</Link></div>
              {r.habits.length ? <ol className="year-list">{r.habits.map((h) => (
                <li key={h.key}><span>{h.label}</span><span className="muted">{h.count}번{h.loss < 0 ? ` · ${manwon(h.loss)}` : ""}</span></li>
              ))}</ol> : <p className="muted">눈에 띄는 실수가 없어요</p>}
            </section>
          </div>
        </>
      )}
    </>
  );
}

function PickList({ title, list, empty }: { title: string; list: Pick[]; empty: string }) {
  return (
    <section className="panel">
      <div className="panel-title">{title}</div>
      {list.length ? <ol className="year-list">{list.map((p) => (
        <li key={p.bookKey}>
          <Link href={bookHref(p.bookKey)}>{p.name}</Link>
          <span><b className={cls(p.pnl)}>{manwon(p.pnl)}</b>{p.ret !== null && <span className="muted"> ({sp(p.ret)})</span>}</span>
        </li>
      ))}</ol> : <p className="muted">{empty}</p>}
    </section>
  );
}
