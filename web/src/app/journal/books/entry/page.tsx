import Link from "next/link";
import { notFound } from "next/navigation";
import { query } from "@/lib/db";
import { formNumber } from "@/lib/fills";
import { loadBooks } from "@/lib/booksData";
import { findBook } from "@/lib/books";
import { prevAvg, waterPages, waterStats } from "@/lib/losses";
import { boughtBefore, sourceFor } from "@/lib/ideaSourceData";
import WaterCheck from "@/app/_components/WaterCheck";
import Principles from "../../Principles";
import BuyForm from "../../buy/BuyForm";
import SellForm from "../../[id]/SellForm";
import ChartShot, { type ShotBar } from "@/app/_components/ChartShot";
import MacroCard, { SNAPSHOT_COLUMNS, type Snapshot } from "@/app/macro/MacroCard";
import { fixedPct, usd, won } from "@/lib/format";
import { rateGap } from "@/lib/macro";
import type { Candle } from "@/lib/candles";
import { bandText, buyState, stopText, zoneText } from "@/lib/buyState";

export const dynamic = "force-dynamic";

type Params = { b?: string; e?: string; buy?: string; sell?: string; edit?: string };
type Entry = { id: number; side: "buy" | "sell"; ticker: string; name: string; market: "KR" | "US"; values: Record<string, string> };

const plain = (v: string) => String(Number(v));

// 매수·매도 일지 한 장. 이미 쓴 일지면 그 내용을 채워서 고치게 하고, 아직이면 키움 체결로 날짜·수량·가격을 채웁니다.
async function loadEntry(side: "buy" | "sell", id: number): Promise<Entry | undefined> {
  if (side === "buy") {
    const [r] = await query<Record<string, string> & { ticker: string; name: string; market: "KR" | "US" }>(
      `SELECT b.*, to_char(b.trade_date, 'YYYY-MM-DD') AS day, p.ticker, p.name, p.market
       FROM buy_entries b JOIN positions p ON p.id = b.position_id WHERE b.id = $1`, [id]);
    if (!r) return undefined;
    return {
      id, side, ticker: r.ticker, name: r.name, market: r.market, values: {
        tradeDate: r.day, quantity: plain(r.quantity), price: formNumber(Number(r.price), r.market), reason: r.reason, scenario: r.scenario,
        risk1: r.risk_1, risk2: r.risk_2, risk3: r.risk_3, weightPct: plain(r.weight_pct), stopPrice: formNumber(Number(r.stop_price), r.market),
        targetPrice: formNumber(Number(r.target_price), r.market), targetBasis: r.target_basis,
      },
    };
  }
  const [r] = await query<Record<string, string> & { ticker: string; name: string; market: "KR" | "US"; followed_rules: boolean }>(
    `SELECT s.*, to_char(s.trade_date, 'YYYY-MM-DD') AS day, p.ticker, p.name, p.market
     FROM sell_entries s JOIN positions p ON p.id = s.position_id WHERE s.id = $1`, [id]);
  if (!r) return undefined;
  return {
    id, side, ticker: r.ticker, name: r.name, market: r.market, values: {
      tradeDate: r.day, quantity: plain(r.quantity), price: formNumber(Number(r.price), r.market), reasonType: r.reason_type,
      reasonDetail: r.reason_detail, lesson: r.lesson, followedRules: r.followed_rules ? "yes" : "no",
    },
  };
}

export default async function EntryPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const bookKey = params.b ?? "";
  const books = bookKey ? await loadBooks() : [];
  const book = bookKey ? findBook(books, bookKey) : undefined;
  const page = book?.pages.find((p) => p.id === params.e);
  // 평단보다 싸게 더 산 매수면 지난 물타기 성적을 먼저 보여 줘요.
  const waterAvg = book && page && waterPages(book).has(page.id) ? prevAvg(book, page.id) : null;
  const water = waterAvg && page
    ? <WaterCheck mode="after" market={book!.market} avg={waterAvg} price={page.price} s={waterStats(books)} />
    : null;
  if (bookKey && !page) notFound();

  const side = page?.side ?? (params.buy ? "buy" : params.sell ? "sell" : null);
  const id = page?.entryId ?? Number(params.buy ?? params.sell);
  if (!side) notFound();
  const entry = Number.isInteger(id) && id > 0 ? await loadEntry(side, id) : undefined;
  if (!page && !entry) notFound();

  const name = book?.name ?? entry!.name;
  const ticker = book?.ticker ?? entry!.ticker;
  const market = book?.market ?? entry!.market;
  const day = page?.day ?? entry!.values.tradeDate;
  const back = book ? `/journal/books?b=${encodeURIComponent(book.key)}` : null;

  // 이미 쓴 일지는 먼저 읽기로 보여 주고, 고치기 버튼을 눌러야 고칠 수 있어요.
  if (entry && params.edit !== "1") {
    const editHref = `/journal/books/entry?${new URLSearchParams({ ...params, edit: "1" } as Record<string, string>)}`;
    return (
      <>
        {back && <p><Link href={back}>← {name} 일기장으로</Link></p>}
        <div className="entry-head">
          <h1>{name} <span className="muted">{day} · {page?.label ?? (side === "buy" ? "매수" : "매도")}</span></h1>
          <Link className="button" href={editHref}>고치기</Link>
        </div>
        {water}
        {side === "buy" ? <BuyView id={entry.id} market={market} ticker={ticker} /> : <SellView id={entry.id} market={market} ticker={ticker} />}
      </>
    );
  }

  const source = side === "buy" ? await sourceFor(ticker) : null;
  const bought = side === "buy" ? await boughtBefore(day, entry?.id) : undefined;
  return (
    <>
      {back && <p><Link href={back}>← {name} 일기장으로</Link></p>}
      <h1>{name} <span className="muted">{day} · {page?.label ?? (side === "buy" ? "매수" : "매도")}{entry ? " · 고치기" : ""}</span></h1>
      {!entry && page?.fillKey && (
        <div className="callout fill-note">
          키움 체결에서 날짜·수량·가격을 채웠어요. {side === "buy" ? "체크리스트만 적으면 돼요." : "이유와 배운 것만 적으면 돼요."}
        </div>
      )}
      {water}
      <Principles />
      {side === "buy" ? (
        <BuyForm
          ticker={ticker} name={name} market={market} today={day}
          quantity={page ? formNumber(page.quantity, "US") : ""} price={page ? formNumber(page.price, market) : ""}
          fillKey={entry ? "" : page?.fillKey ?? ""} bookKey={book?.key} entryId={entry?.id}
          initial={{ ...entry?.values, ...(source ? { ideaSource: source } : {}) }} bought={bought}
        />
      ) : (
        <SellForm
          today={day}
          quantity={page ? formNumber(page.quantity, "US") : undefined} price={page ? formNumber(page.price, market) : ""}
          fillKey={entry ? "" : page?.fillKey ?? ""} bookKey={book?.key} entryId={entry?.id} initial={entry?.values}
        />
      )}
    </>
  );
}

const MACRO_ROWS: [string, string][] = [
  ["kr_base_rate", "한국 기준금리"], ["us_base_rate", "미국 기준금리"], ["usdkrw", "원/달러"], ["kr_cpi_yoy", "한국 물가"], ["us_cpi_yoy", "미국 물가"],
];
type Context = { macro?: Record<string, { value: string; as_of: string }> } | null;

function MacroThen({ context, day }: { context: Context; day: string }) {
  if (!context) return <p className="muted">워커가 {day} 기준 매크로를 받아 오는 중이에요. 몇 분 뒤 다시 열면 보여요.</p>;
  const m = context.macro ?? {};
  if (!Object.keys(m).length) return <p className="muted">그날 매크로를 못 받았어요. .env에 ECOS·FRED 키가 있어야 해요.</p>;
  const v = (k: string) => m[k]?.value ?? null;
  const gap = rateGap(v("kr_base_rate"), v("us_base_rate"));
  const show = (k: string) => k === "usdkrw" ? (v(k) ? Number(v(k)).toLocaleString("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "-") : fixedPct(v(k));
  return (
    <dl className="entry-macro">
      {MACRO_ROWS.map(([k, label]) => <div key={k}><dt>{label}</dt><dd>{show(k)}</dd></div>)}
      <div><dt>금리차</dt><dd>{gap === null ? "-" : `${gap > 0 ? "+" : ""}${gap.toFixed(2)}%p`}</dd></div>
    </dl>
  );
}

// 그날까지 180일 일봉. 그림을 이미 저장했으면 안 읽어요.
async function barsUntil(ticker: string, day: string): Promise<ShotBar[]> {
  const rows = await query<{ day: string; open: string | null; high: string | null; low: string | null; close: string }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close FROM price_history
     WHERE ticker = $1 AND day <= $2 AND day > $2::date - 180 ORDER BY day`, [ticker, day]);
  return rows.map((b) => {
    const c = Number(b.close);
    return { day: b.day, open: Number(b.open ?? c), high: Number(b.high ?? c), low: Number(b.low ?? c), close: c };
  });
}

// 그날 차트 상태용: 산 날까지 최근 520봉(약 2년)
async function candlesUntil(ticker: string, day: string): Promise<Candle[]> {
  const rows = await query<{ day: string; open: string | null; high: string | null; low: string | null; close: string; volume: string | null }>(
    `SELECT * FROM (SELECT to_char(day, 'YYYY-MM-DD') AS day, open, high, low, close, volume FROM price_history
     WHERE ticker = $1 AND day <= $2 ORDER BY day DESC LIMIT 520) x ORDER BY day`, [ticker, day]).catch(() => []);
  return rows.map((b) => {
    const c = Number(b.close);
    return { day: b.day, open: Number(b.open ?? c), high: Number(b.high ?? c), low: Number(b.low ?? c), close: c, volume: b.volume === null ? null : Number(b.volume) };
  });
}

function ChartState({ candles, day, price, stop, money }: { candles: Candle[]; day: string; price: number; stop: number; money: (v: number) => string }) {
  const s = buyState(candles, day, price, stop);
  if (!s) return <p className="muted">산 날까지 일봉이 60개보다 적어서 아직 계산할 수 없어요.</p>;
  const band = s.band;
  return (
    <div className="buy-state">
      <div className="buy-chip"><span className="muted">흐름</span><b className={s.trend.dir === "up" ? "up" : s.trend.dir === "down" ? "down" : ""}>{s.trend.arrow} {s.trend.label}</b></div>
      <div className="buy-chip"><span className="muted">20일 중 위치</span><b className={s.zone === "low" ? "good" : s.zone === "high" ? "warn" : ""}>{zoneText(s)}</b></div>
      <div className="buy-chip"><span className="muted">가까운 띠</span><b className={band?.kind === "in" ? "good" : ""}>{bandText(band, money)}</b></div>
      <div className="buy-chip"><span className="muted">손절 위치</span><b className={s.stop?.closer ? "warn" : ""}>{s.stop ? stopText(s.stop) : "손절 없음"}</b></div>
    </div>
  );
}

type BuyRow = {
  day: string; quantity: string; price: string; reason: string; scenario: string; risk_1: string; risk_2: string; risk_3: string;
  weight_pct: string; stop_price: string; target_price: string; target_basis: string; macro_snapshot_id: number | null;
  context: Context; chart_png: string | null;
};

async function BuyView({ id, market, ticker }: { id: number; market: "KR" | "US"; ticker: string }) {
  const [r] = await query<BuyRow>(
    `SELECT b.*, to_char(b.trade_date, 'YYYY-MM-DD') AS day FROM buy_entries b WHERE b.id = $1`, [id]);
  if (!r) notFound();
  const money = (v: string | number) => (market === "US" ? usd(v) : `${won(v)}원`);
  const bars = r.chart_png ? [] : await barsUntil(ticker, r.day);
  const candles = await candlesUntil(ticker, r.day);
  const [memo] = r.macro_snapshot_id
    ? await query<Snapshot>(`SELECT ${SNAPSHOT_COLUMNS} FROM macro_snapshots WHERE id = $1`, [r.macro_snapshot_id])
    : [];
  return (
    <div className="entry-view">
      <div className="stats">
        <div className="stat"><div className="stat-label">산 것</div><div className="stat-value">{Number(r.quantity)}주</div><div className="stat-sub">{money(r.price)}</div></div>
        <div className="stat"><div className="stat-label">비중</div><div className="stat-value">{Number(r.weight_pct)}%</div><div className="stat-sub">자산 대비</div></div>
        <div className="stat"><div className="stat-label">손절</div><div className="stat-value down">{money(r.stop_price)}</div><div className="stat-sub">{fixedPct((Number(r.stop_price) / Number(r.price) - 1) * 100, 1)}</div></div>
        <div className="stat"><div className="stat-label">익절</div><div className="stat-value up">{money(r.target_price)}</div><div className="stat-sub">{r.target_basis === "chart" ? "차트 분석" : "퍼센트"} · +{fixedPct((Number(r.target_price) / Number(r.price) - 1) * 100, 1)}</div></div>
      </div>
      <section className="panel">
        <div className="panel-title">왜 샀나</div>
        <p className="entry-text">{r.reason}</p>
        <div className="panel-title">가장 큰 리스크</div>
        <ol className="entry-risks"><li>{r.risk_1}</li><li>{r.risk_2}</li><li>{r.risk_3}</li></ol>
        {r.scenario && <><div className="panel-title">기대 시나리오</div><p className="entry-text">{r.scenario}</p></>}
      </section>
      <section className="panel">
        <div className="panel-title">그때 차트 <span className="muted">{r.day}까지 일봉</span></div>
        <ChartShot side="buy" entryId={id} bars={bars} day={r.day} price={Number(r.price)} saved={r.chart_png}
          lines={[{ price: Number(r.stop_price), kind: "down", title: "손절" }, { price: Number(r.target_price), kind: "up", title: "익절" }]} />
        <div className="panel-title">그날 차트 상태 <span className="muted">{r.day}까지 일봉으로 계산</span></div>
        <ChartState candles={candles} day={r.day} price={Number(r.price)} stop={Number(r.stop_price)} money={(v) => money(v)} />
      </section>
      <section className="panel">
        <div className="panel-title">그때 매크로 <span className="muted">{r.day} 기준</span></div>
        <MacroThen context={r.context} day={r.day} />
      </section>
      {memo && <MacroCard s={memo} title={`그때 쓴 매크로 메모 (${memo.snapshot_day})`} />}
    </div>
  );
}

const SELL_REASON: Record<string, string> = { stop: "손절", target: "익절", other: "다른 사유" };

async function SellView({ id, market, ticker }: { id: number; market: "KR" | "US"; ticker: string }) {
  const [r] = await query<{ day: string; quantity: string; price: string; return_pct: string | null; holding_days: number;
    reason_type: string; reason_detail: string; lesson: string; followed_rules: boolean; avg_buy_price: string | null;
    context: Context; chart_png: string | null }>(
    "SELECT s.*, to_char(s.trade_date, 'YYYY-MM-DD') AS day FROM sell_entries s WHERE s.id = $1", [id]);
  if (!r) notFound();
  const money = (v: string | number) => (market === "US" ? usd(v) : `${won(v)}원`);
  const bars = r.chart_png ? [] : await barsUntil(ticker, r.day);
  return (
    <div className="entry-view">
      <div className="stats">
        <div className="stat"><div className="stat-label">판 것</div><div className="stat-value">{Number(r.quantity)}주</div><div className="stat-sub">{money(r.price)}</div></div>
        <div className="stat"><div className="stat-label">수익률</div><div className="stat-value">{r.return_pct === null ? "-" : fixedPct(r.return_pct)}</div><div className="stat-sub">보유 {r.holding_days}일</div></div>
        <div className="stat"><div className="stat-label">이유</div><div className="stat-value">{SELL_REASON[r.reason_type] ?? "-"}</div><div className="stat-sub">{r.followed_rules ? "원칙 지킴" : "원칙 못 지킴"}</div></div>
      </div>
      <section className="panel">
        {r.reason_detail && <><div className="panel-title">판 이유</div><p className="entry-text">{r.reason_detail}</p></>}
        <div className="panel-title">배운 것</div>
        <p className="entry-text">{r.lesson || "-"}</p>
      </section>
      <section className="panel">
        <div className="panel-title">그때 차트 <span className="muted">{r.day}까지 일봉</span></div>
        <ChartShot side="sell" entryId={id} bars={bars} day={r.day} price={Number(r.price)} saved={r.chart_png}
          lines={r.avg_buy_price ? [{ price: Number(r.avg_buy_price), kind: "muted", title: "평단" }] : []} />
      </section>
      <section className="panel">
        <div className="panel-title">그때 매크로 <span className="muted">{r.day} 기준</span></div>
        <MacroThen context={r.context} day={r.day} />
      </section>
    </div>
  );
}
