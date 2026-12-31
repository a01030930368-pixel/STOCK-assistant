import Link from "next/link";
import { query } from "@/lib/db";
import { today } from "@/lib/format";
import { usdKrw } from "@/lib/fx";
import { loadBooks } from "@/lib/booksData";
import { cellColor, dailyChanges, monthCells, monthOf, monthSummary, shiftMonth, shortWon, validDay, validMonth, yearSummary, type AssetRow } from "@/lib/daily";
import { realized as isaRealized } from "@/lib/isa";
import PortfolioNav from "@/app/_components/PortfolioNav";
import { deleteCashFlow } from "@/app/actions";
import { marketDay, marketMonth, shiftDay, type Closes } from "@/lib/vsMarket";

export const dynamic = "force-dynamic";

type Params = { m?: string; d?: string };
type HeldMove = { name: string; market: string; quantity: string; close: string; prev: string | null };
type Moved = { name: string; us: boolean; pct: number; native: number; krw: number };

// 보유 종목마다 그날 등락과 금액(미국은 달러와 원화), 그리고 전체 합
function heldMoves(rows: HeldMove[], fx: number): { list: Moved[]; pct: number | null; usd: number; krw: number } {
  const list: Moved[] = [];
  let before = 0, usdSum = 0, krw = 0;
  for (const r of rows) {
    const q = Number(r.quantity), c = Number(r.close), p = Number(r.prev);
    if (!(p > 0) || !(q > 0)) continue;
    const us = r.market === "US";
    const native = q * (c - p), rate = us ? fx : 1;
    list.push({ name: r.name, us, pct: (c / p - 1) * 100, native, krw: native * rate });
    before += q * p * rate;
    krw += native * rate;
    if (us) usdSum += native;
  }
  list.sort((a, b) => b.krw - a.krw);
  return { list, pct: before > 0 ? (krw / before) * 100 : null, usd: usdSum, krw };
}
const usdSigned = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const WEEK = "일월화수목금토";
const sp = (v: number | null, digits = 1) => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`);
const cls = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "up" : "down");
const wonFull = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.round(Math.abs(v)).toLocaleString("ko-KR")}원`;
const label = (day: string) => {
  const [, m, d] = day.split("-").map(Number);
  return `${m}월 ${d}일 (${WEEK[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;
};
const ICON: Record<string, string> = { policy: "🏦", economic: "📊", earnings: "💼", dividend: "💰", holiday: "🏖️" };
const safe = <T,>(sql: string, params: unknown[] = []) => query<T>(sql, params).catch(() => [] as T[]);

export default async function DailyPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const now = today();
  const picked = validDay(params.d);
  const month = validMonth(params.m) ?? monthOf(picked ?? now);
  // estimated 칸은 워커 업데이트 뒤에 생겨요. 없으면 예전처럼 읽어요.
  type Raw = { day: string; total: string; estimated: boolean };
  // asset_start: 이 날 기록부터 계산해요(처음 설치하던 때처럼 틀린 기록을 빼려고). 워커가 정해요.
  const start = "(SELECT (value #>> '{}')::date FROM app_settings WHERE key = 'asset_start' AND value #>> '{}' <> '')";
  const raw = await query<Raw>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, total, estimated FROM asset_history
      WHERE day >= coalesce(${start}, '1900-01-01') ORDER BY day`)
    .catch(() => safe<Raw>("SELECT to_char(day, 'YYYY-MM-DD') AS day, total, false AS estimated FROM asset_history ORDER BY day"));
  const rows = raw.map((r): AssetRow => ({ day: r.day, total: Number(r.total) }));
  const estimated = new Set(raw.filter((r) => r.estimated).map((r) => r.day));
  // 직접 적은 입금·출금(표는 워커 업데이트 뒤에 생겨요)
  type FlowRow = { id: number; day: string; amount: string; memo: string; source: string };
  const flowRows = await query<FlowRow>(
    "SELECT id, to_char(day, 'YYYY-MM-DD') AS day, amount, memo, source FROM cash_flows WHERE NOT hidden ORDER BY day, id")
    .catch(() => safe<FlowRow>("SELECT id, to_char(day, 'YYYY-MM-DD') AS day, amount, memo, 'manual' AS source FROM cash_flows ORDER BY day, id"));
  const flows = new Map<string, number>();
  for (const f of flowRows) flows.set(f.day, (flows.get(f.day) ?? 0) + Number(f.amount));
  const changes = dailyChanges(rows, flows);
  const sum = monthSummary(rows, changes, month, flows);
  const year = month.slice(0, 4);
  const yr = yearSummary(rows, changes, year, flows);

  // 판 것 손익(원화). 총자산 기록이 없는 옛날 날짜에도 보여 줘요. 달러는 지금 환율로 바꿔요.
  const rate = await usdKrw();
  const realized = new Map<string, number>();
  const closedOn = new Map<string, { name: string; key: string; ret: number | null }[]>();
  for (const b of await loadBooks()) {
    for (const p of b.pages) {
      if (p.side !== "sell" || p.pnl === null) continue;
      realized.set(p.day, (realized.get(p.day) ?? 0) + p.pnl * (b.market === "US" ? rate : 1));
    }
    if (b.end) closedOn.set(b.end, [...(closedOn.get(b.end) ?? []), { name: b.name, key: b.key, ret: b.returnPct }]);
  }
  // ISA 매도도 판 것 손익에 넣어요(ISA 체결 기록의 평균 단가로).
  const isaFills = await safe<{ day: string; ticker: string; side: "buy" | "sell"; quantity: string; price: string; fee: string | null }>(
    "SELECT to_char(trade_date, 'YYYY-MM-DD') AS day, ticker, side, quantity, price, fee FROM isa_fills ORDER BY trade_date");
  const isa = isaRealized(isaFills.map((f) => ({ ...f, quantity: Number(f.quantity), price: Number(f.price), fee: f.fee === null ? null : Number(f.fee) })));
  for (const [d, v] of isa.byDay) realized.set(d, (realized.get(d) ?? 0) + v);

  // 그해 판 것 손익 합계(국내·미국·ISA, 원화)
  let yearRealized = 0;
  for (const [d, v] of realized) if (d.startsWith(year)) yearRealized += v;
  const cells = monthCells(month);
  // 판 날 표시(국내·미국·ISA 체결 기록)
  const sellDays = new Set((await safe<{ day: string }>(
    `SELECT DISTINCT to_char(trade_date, 'YYYY-MM-DD') AS day FROM (
       SELECT trade_date FROM trade_fills WHERE side = 'sell' UNION ALL SELECT trade_date FROM isa_fills WHERE side = 'sell') x
     WHERE to_char(trade_date, 'YYYY-MM') = $1`, [month])).map((r) => r.day));
  const recorded = cells.filter((d): d is string => !!d && (changes.has(d) || realized.has(d)));
  const day = picked && monthOf(picked) === month ? picked : recorded.at(-1) ?? (monthOf(now) === month ? now : `${month}-01`);
  const ch = changes.get(day);

  // 시장 대비: 코스피·나스닥 일봉(국내·해외 지수 화면이 모아 둔 것)과, 지금 내 주식의 국내·미국 비중
  const monthEnd = cells.filter((d): d is string => !!d).at(-1)!;
  const idx = await safe<{ code: string; day: string; close: string }>(
    `SELECT code, to_char(day, 'YYYY-MM-DD') AS day, close FROM sector_daily
     WHERE market = 'MK' AND code IN ('KOSPI', 'NASDAQ') AND day BETWEEN $1::date - 14 AND $2::date ORDER BY day`, [`${month}-01`, monthEnd]);
  const closesOf = (code: string): Closes => idx.filter((r) => r.code === code).map((r) => [r.day, Number(r.close)]);
  const kospi = closesOf("KOSPI"), nasdaq = closesOf("NASDAQ");
  const weights = await safe<{ market: string; value: string }>(
    `SELECT market, sum(eval_amount) AS value FROM (SELECT market, eval_amount FROM holdings
       UNION ALL SELECT 'KR', eval_amount FROM isa_holdings) x GROUP BY market`);
  const krValue = Number(weights.find((w) => w.market === "KR")?.value ?? 0);
  const usValue = Number(weights.find((w) => w.market === "US")?.value ?? 0) * rate;
  const krWeight = krValue + usValue > 0 ? krValue / (krValue + usValue) : 0.5;
  const hasIdx = kospi.length > 0 || nasdaq.length > 0;
  const mkt = (d: string) => (hasIdx ? marketDay(kospi, nasdaq, d, krWeight) : null);
  const myDays = cells.filter((d): d is string => !!d && changes.get(d)?.pct != null).map((d): [string, number] => [d, changes.get(d)!.pct!]);
  const mMonth = hasIdx ? marketMonth(kospi, nasdaq, `${month}-01`, monthEnd < now ? monthEnd : now, krWeight, sum.pct, myDays) : null;
  const mDay = mkt(day);
  const blendLabel = `국내 ${Math.round(krWeight * 100)}% · 미국 ${Math.round((1 - krWeight) * 100)}%`;

  const [movers, fills, events] = await Promise.all([
    // 그날 움직인 보유 종목: 국내는 그날 종가, 미국은 한국 날짜 전날(뉴욕) 종가를 그 전 종가와 비교해요.
    safe<HeldMove>(
      `SELECT h.name, h.market, h.quantity, p.close, (SELECT close FROM price_history q WHERE q.ticker = h.ticker AND q.day < p.day ORDER BY q.day DESC LIMIT 1) AS prev
       FROM (SELECT ticker, max(name) AS name, max(market) AS market, sum(quantity) AS quantity FROM (
               SELECT ticker, name, market, quantity FROM holdings WHERE quantity > 0
               UNION ALL SELECT ticker, name, 'KR', quantity FROM isa_holdings WHERE quantity > 0) x GROUP BY ticker) h
       JOIN price_history p ON p.ticker = h.ticker AND p.day = CASE WHEN h.market = 'US' THEN $1::date - 1 ELSE $1::date END`, [day]),
    safe<{ name: string; side: "buy" | "sell"; quantity: string; isa: boolean }>(
      `SELECT COALESCE(NULLIF(name, ''), ticker) AS name, side, sum(quantity) AS quantity, false AS isa FROM trade_fills WHERE trade_date = $1 GROUP BY 1, 2
       UNION ALL SELECT COALESCE(NULLIF(name, ''), ticker), side, sum(quantity), true FROM isa_fills WHERE trade_date = $1 GROUP BY 1, 2
       ORDER BY 1`, [day]),
    safe<{ kind: string; title: string }>("SELECT kind, title FROM calendar_events WHERE day = $1 ORDER BY kind, title", [day]),
  ]);
  const [fxRow] = await safe<{ rate: string }>("SELECT rate FROM fx_daily WHERE day <= $1 ORDER BY day DESC LIMIT 1", [day]);
  const held = heldMoves(movers, Number(fxRow?.rate ?? 0) || rate);
  const closed = closedOn.get(day) ?? [];
  const first = rows[0]?.day;

  return (
    <>
      <div className="board-head">
        <h1>포트폴리오</h1>
        <PortfolioNav on="daily" />
      </div>

      <div className="daily">
        <section className="panel">
          <div className="daily-head">
            <Link href={`/daily?m=${shiftMonth(month, -1)}`} aria-label="지난달">‹</Link>
            <b>{month.slice(0, 4)}년 {Number(month.slice(5))}월</b>
            <Link href={`/daily?m=${shiftMonth(month, 1)}`} aria-label="다음 달">›</Link>
            {sum.change !== null && (
              <span className={`daily-sum ${cls(sum.change)}`}>{sp(sum.pct)} ({shortWon(sum.change)}원)</span>
            )}
            {sum.change !== null && <span className="muted">오른 날 {sum.ups} · 내린 날 {sum.downs}{sum.from ? ` · ${Number(sum.from.slice(8))}일 기록부터` : ""}</span>}
          </div>
          {mMonth && (mMonth.kospi !== null || mMonth.nasdaq !== null) && (
            <div className="vs-month">
              {mMonth.gap !== null && <span>시장보다 <b className={cls(mMonth.gap)}>{mMonth.gap > 0 ? "+" : ""}{mMonth.gap.toFixed(1)}%p</b></span>}
              <span className="muted">코스피 <b className={cls(mMonth.kospi)}>{sp(mMonth.kospi)}</b></span>
              <span className="muted">나스닥 <b className={cls(mMonth.nasdaq)}>{sp(mMonth.nasdaq)}</b></span>
              {mMonth.days > 0 && <span className="muted">시장 이긴 날 <b>{mMonth.wins}</b> / {mMonth.days}일 <span className="cal7-star-k">★</span></span>}
            </div>
          )}
          {(yr.change !== null || yearRealized !== 0) && (
            <div className="year-sum">
              <span className="year-sum-head">
                <b>{year}년 전체</b>
                {yr.change !== null && <span className={`daily-sum ${cls(yr.change)}`}>{sp(yr.pct)} ({shortWon(yr.change)}원)</span>}
                {yr.from && <span className="muted">{Number(yr.from.slice(5, 7))}월 {Number(yr.from.slice(8))}일 기록부터</span>}
                {yearRealized !== 0 && <span className="muted">판 것 손익 <b className={cls(yearRealized)}>{shortWon(yearRealized)}원</b></span>}
              </span>
              <Link href={`/year?y=${year}`} className="chip-btn gold year-open">📊 {year}년 결산 보기</Link>
              <span className="year-months">
                {yr.months.filter((m) => m.pct !== null).map((m) => (
                  <Link key={m.month} href={`/daily?m=${m.month}`} className={`year-m${m.month === month ? " on" : ""}`}>
                    {Number(m.month.slice(5))}월 <b className={cls(m.pct)}>{sp(m.pct)}</b>
                  </Link>
                ))}
              </span>
            </div>
          )}
          <div className="cal7" role="grid" aria-label={`${month} 수익 달력`}>
            {[...WEEK].map((w) => <div key={w} className="cal7-wd">{w}</div>)}
            {cells.map((d, i) => {
              if (!d) return <div key={`e${i}`} />;
              const c = changes.get(d);
              const r = realized.get(d);
              const future = d > now;
              const m = c?.pct != null ? mkt(d)?.market ?? null : null;
              return (
                <Link key={d} href={`/daily?m=${month}&d=${d}`} className={`cal7-c${d === day ? " sel" : ""}${future ? " future" : ""}`}
                  style={{ background: cellColor(c?.pct ?? null) }} aria-current={d === day ? "date" : undefined}>
                  <span className="cal7-dn">{Number(d.slice(8))}</span>
                  {estimated.has(d) && <span className="cal7-est">추정</span>}
                  {c?.pct != null ? (
                    <span className="cal7-v">{sp(c.pct)}</span>
                  ) : r !== undefined ? (
                    <span className={`cal7-r ${cls(r)}`}>판 것 {shortWon(r)}</span>
                  ) : null}
                  {closedOn.has(d) && <i className="cal7-dot" title="다 판 종목이 있어요" />}
                  {(sellDays.has(d) || flows.has(d)) && (
                    <span className="cal7-tags">
                      {sellDays.has(d) && <span className="cal7-sell" title="판 날">매<i>도</i></span>}
                      {flows.has(d) && <span className="cal7-flow" title={`${flows.get(d)! > 0 ? "입금" : "출금"} ${wonFull(flows.get(d)!)} (손익에서 뺐어요)`}>{flows.get(d)! > 0 ? "입" : "출"}<i>금</i></span>}
                    </span>
                  )}
                  {m !== null && c?.pct != null && c.pct > m && <span className="cal7-star" title={`시장(${sp(m)})보다 잘한 날`}>★</span>}
                </Link>
              );
            })}
          </div>
          <p className="muted daily-note">
            내 돈 전체(국내·해외·ISA, 원화 환산)가 전날 기록보다 얼마나 변했는지예요. 빨강은 오름, 파랑은 내림이에요. 계좌로 넣고 뺀 돈(이체 입금·출금)은 키움 기록에서 찾아 손익에서 빼요. '매도'는 판 날, '출금'·'입금'은 돈이 오간 날이에요.
            {first ? ` 날마다 기록은 ${Number(first.slice(5, 7))}월 ${Number(first.slice(8))}일부터 쌓이고 있어요.` : ""} 그 전 날짜는 판 것 손익만 보여요.
            판 것 손익은 국내·해외·ISA를 합쳤고, 미국 주식은 판 날이 아니라 오늘 환율로 원화로 바꿨어요.
            {hasIdx && ` ★는 내 등락이 시장보다 좋았던 날이에요(떨어진 날도 덜 떨어졌으면). 시장은 지금 내 주식 비중(${blendLabel})대로 코스피와 나스닥(한국 날짜 하루 전 뉴욕 장)을 섞었어요.`}
          </p>
        </section>

        <aside className="panel daily-detail">
          <div className="panel-title">{label(day)}</div>
          {ch?.change != null ? (
            <>
              <div className={`daily-big ${cls(ch.change)}`}>{sp(ch.pct, 2)} · {wonFull(ch.change)}</div>
              <div className="muted">총자산 {Math.round(ch.total).toLocaleString("ko-KR")}원{estimated.has(day) ? " · PC가 꺼져 있어 가격 기록으로 추정한 값이에요" : ""}</div>
              {ch.flow !== 0 && <div className="muted">입출금 {wonFull(ch.flow)}은 손익에서 뺐어요</div>}
            </>
          ) : ch ? (
            <div className="muted">첫 기록이라 비교할 전날이 없어요 · 총자산 {Math.round(ch.total).toLocaleString("ko-KR")}원</div>
          ) : (
            <div className="muted">이날은 총자산 기록이 없어요.</div>
          )}
          {ch?.pct != null && mDay && (mDay.kospi !== null || mDay.nasdaq !== null) && (
            <div className="vs-day">
              <span>나 <b className={cls(ch.pct)}>{sp(ch.pct)}</b></span>
              <span>코스피 <b className={cls(mDay.kospi)}>{mDay.kospi === null ? "휴장" : sp(mDay.kospi)}</b></span>
              <span>나스닥 <b className={cls(mDay.nasdaq)}>{mDay.nasdaq === null ? "휴장" : sp(mDay.nasdaq)}</b></span>
              {mDay.market !== null && (
                <span className="muted vs-gap">→ 내 비중으로 섞은 시장({sp(mDay.market)})보다 <b className={cls(ch.pct - mDay.market)}>{ch.pct - mDay.market > 0 ? "+" : ""}{(ch.pct - mDay.market).toFixed(1)}%p</b></span>
              )}
            </div>
          )}
          {realized.has(day) && <p>판 것 손익 <b className={cls(realized.get(day)!)}>{wonFull(realized.get(day)!)}</b></p>}

          {held.list.length > 0 && (
            <>
              <div className="daily-sec">보유 종목 그날 등락 <span className="muted">지금 들고 있는 수량 기준</span></div>
              <p className="daily-held-sum">
                전체 <b className={cls(held.pct)}>{sp(held.pct, 2)}</b> · <b className={cls(held.krw)}>{wonFull(held.krw)}</b>
                {held.list.some((m) => m.us) && <> <span className="muted">(미국 {usdSigned(held.usd)})</span></>}
              </p>
              <ul className="daily-held">
                {held.list.map((m) => (
                  <li key={m.name}>
                    <span>{m.name}</span>
                    <span className={cls(m.pct)}>{sp(m.pct)}</span>
                    <span className={`num ${cls(m.krw)}`}>{m.us && <span className="muted">{usdSigned(m.native)} · </span>}{wonFull(m.krw)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {(fills.length > 0 || closed.length > 0) && (
            <>
              <div className="daily-sec">그날 매매</div>
              {closed.map((c) => (
                <p key={c.key}><Link href={`/journal/books?b=${encodeURIComponent(c.key)}`}>{c.name}</Link> 전량 매도 · <span className={cls(c.ret)}>{sp(c.ret)}</span> → 일기장</p>
              ))}
              {fills.map((f) => (
                <p key={`${f.name}${f.side}${f.isa}`}>{f.name} {f.side === "buy" ? <span className="up">매수</span> : <span className="down">매도</span>} {Number(f.quantity)}주{f.isa ? " · ISA" : ""}</p>
              ))}
            </>
          )}
          {flowRows.some((f) => f.day === day) && (
            <>
              <div className="daily-sec">입금 · 출금 <span className="muted">키움 기록에서 찾았고, 손익에서 뺐어요</span></div>
              {flowRows.filter((f) => f.day === day).map((f) => (
                <form key={f.id} action={deleteCashFlow} className="flow-row">
                  <input type="hidden" name="id" value={f.id} />
                  <span className={Number(f.amount) > 0 ? "up" : "down"}>{Number(f.amount) > 0 ? "입금" : "출금"} {wonFull(Number(f.amount)).replace(/^[+−]/, "")}</span>
                  {f.memo && <span className="muted">{f.memo}</span>}
                  <button type="submit" className="ghost">지우기</button>
                </form>
              ))}
            </>
          )}
          {events.length > 0 && (
            <>
              <div className="daily-sec">그날 일정</div>
              {events.map((e) => <p key={e.title}>{ICON[e.kind] ?? "📌"} {e.title}</p>)}
            </>
          )}
        </aside>
      </div>
    </>
  );
}
