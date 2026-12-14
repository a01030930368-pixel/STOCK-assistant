import Link from "next/link";
import PortfolioNav from "@/app/_components/PortfolioNav";
import { today } from "@/lib/format";
import { manwon, pct } from "@/lib/crisis";
import { analyze, fromDay, HABITS, RANGES, since, waterStats, type LossMap, type RangeKey } from "@/lib/losses";
import { loadLossData, waterCounts } from "@/lib/lossesData";

export const dynamic = "force-dynamic";

const cls = (v: number | null) => (v === null ? "" : v > 0 ? "up" : v < 0 ? "down" : "");
const bookHref = (key: string) => `/journal/books?b=${encodeURIComponent(key)}`;
const SHORT = Object.fromEntries(HABITS.map((h) => [h.key, h.short]));

function Diagnosis({ m }: { m: LossMap }) {
  const stock = m.stocks[0];
  const period = [...m.periods].sort((a, b) => a.loss - b.loss)[0];
  const habit = m.habits[0];
  return (
    <section className="panel loss-diag">
      <div className="panel-title">🔎 한 줄 진단</div>
      {m.headline ? (
        <>
          <p className="loss-headline">{m.headline.text}</p>
          {m.headline.names.length > 0 && <p className="muted">{m.headline.names.join(" · ")}</p>}
        </>
      ) : <p className="loss-headline">이 기간에는 눈에 띄는 손실 습관이 없어요</p>}
      <div className="stats three">
        <div className="stat"><div className="stat-label">가장 많이 잃은 종목</div>
          <div className="stat-value down">{stock ? <Link href={bookHref(stock.bookKey)}>{stock.name}</Link> : "-"}</div>
          <div className="stat-sub">{stock ? manwon(stock.pnl) : "손실 난 종목이 없어요"}</div></div>
        <div className="stat"><div className="stat-label">보유 기간</div>
          <div className="stat-value down">{period && period.loss < 0 ? period.label : "-"}</div>
          <div className="stat-sub">{period && period.loss < 0 ? `${manwon(period.loss)} · ${period.count}번` : "-"}</div></div>
        <div className="stat"><div className="stat-label">습관</div>
          <div className="stat-value down">{habit && habit.loss < 0 ? habit.short : "-"}</div>
          <div className="stat-sub">{habit && habit.loss < 0 ? `${manwon(habit.loss)} · 손실의 ${habit.share}%` : "-"}</div></div>
      </div>
    </section>
  );
}

function HabitBars({ m }: { m: LossMap }) {
  const rows = [...m.habits.map((h) => ({ key: h.key, label: h.label, loss: h.loss, sales: h.sales })),
    ...m.markets.map((x) => ({ key: x.label, label: `${x.label} 종목`, loss: x.loss, sales: null }))];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.loss)));
  return (
    <section className="panel">
      <div className="panel-title">손실을 만든 곳 <span className="muted">한 거래가 여러 줄에 들어갈 수 있어요</span></div>
      <div className="loss-bars">
        {rows.map((r) => {
          const bar = (
            <span className="loss-bar-row">
              <span className="loss-bar-label">{r.label}</span>
              <span className="loss-bar-track"><span className="loss-bar" style={{ width: `${(Math.abs(r.loss) / max) * 100}%` }} /></span>
              <span className="loss-bar-val down">{r.loss < 0 ? manwon(r.loss) : "0"}</span>
            </span>
          );
          const losing = r.sales?.filter((s) => s.pnl < 0) ?? [];
          return losing.length ? (
            <details key={r.key} className="loss-bar-item">
              <summary>{bar}</summary>
              <ul className="loss-sales">
                {losing.map((s) => (
                  <li key={s.id}><Link href={bookHref(s.bookKey)}>{s.name}</Link> <span className="muted">{s.day}</span>{" "}
                    <span className="down">{manwon(s.pnl)} ({pct(s.ret)})</span></li>
                ))}
              </ul>
            </details>
          ) : <div key={r.key} className="loss-bar-item">{bar}</div>;
        })}
      </div>
    </section>
  );
}

function HabitTable({ m }: { m: LossMap }) {
  const cell = (x: { count: number; avg: number | null }) => (
    <td><span className={cls(x.avg)}>{x.avg === null ? "-" : pct(x.avg)}</span> <span className="muted">{x.count}번</span></td>
  );
  return (
    <section className="panel">
      <div className="panel-title">했을 때 vs 안 했을 때 <span className="muted">매도 한 번당 평균 수익률</span></div>
      <table className="loss-table">
        <thead><tr><th>습관</th><th>했을 때</th><th>안 했을 때</th></tr></thead>
        <tbody>
          {HABITS.map((h) => {
            const row = m.habits.find((x) => x.key === h.key)!;
            return <tr key={h.key}><td>{h.did}</td>{cell(row.yes)}{cell(row.no)}</tr>;
          })}
        </tbody>
      </table>
    </section>
  );
}

function StockMap({ m }: { m: LossMap }) {
  const top = m.stocks.slice(0, 8);
  if (!top.length) return null;
  return (
    <section className="panel">
      <div className="panel-title">손실 지도 <span className="muted">많이 잃은 종목일수록 칸이 커요</span></div>
      <div className="loss-map">
        {top.map((s) => (
          <Link key={s.key} href={bookHref(s.bookKey)} className="loss-block" style={{ flexGrow: Math.max(1, Math.abs(s.pnl)) }}>
            <b>{s.name}</b>
            <span className="down">{manwon(s.pnl)}</span>
            <span className="loss-tags">
              {s.habits.map((h) => <span key={h} className="chip">{h === "water" && s.waterCount > 1 ? `물타기 ${s.waterCount}번` : SHORT[h]}</span>)}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Months({ m }: { m: LossMap }) {
  const W = 560, H = 170, mid = 78, half = 60;
  const max = Math.max(1, ...m.months.map((x) => Math.abs(x.pnl)));
  const bw = W / m.months.length;
  return (
    <section className="panel">
      <div className="panel-title">달마다 실현 손익과 원인 <span className="muted">최근 6개월</span></div>
      <svg className="month-bars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="달마다 실현 손익">
        <line x1="0" x2={W} y1={mid} y2={mid} className="axis" />
        {m.months.map((x, i) => {
          const h = Math.max(x.count ? 2 : 0, (Math.abs(x.pnl) / max) * half);
          const bx = i * bw + bw * 0.3, y = x.pnl >= 0 ? mid - h : mid;
          return (
            <g key={x.month}>
              <title>{`${x.month} · 매도 ${x.count}번 · ${manwon(x.pnl)}${x.cause ? ` · 주된 원인 ${x.cause}` : ""}`}</title>
              <rect x={i * bw} y={0} width={bw} height={H} fill="transparent" />
              {x.count > 0 && <rect x={bx} y={y} width={bw * 0.4} height={h} rx="3" className={x.pnl >= 0 ? "up" : "down"} />}
              <text x={bx + bw * 0.2} y={x.pnl >= 0 ? y - 6 : y + h + 14} textAnchor="middle" className="val">{x.count ? manwon(x.pnl).replace(" 원", "") : ""}</text>
              <text x={bx + bw * 0.2} y={H - 6} textAnchor="middle" className="lab">{Number(x.month.slice(5))}월</text>
            </g>
          );
        })}
      </svg>
      <div className="loss-causes">
        {m.months.filter((x) => x.cause).map((x) => <span key={x.month} className="chip">{Number(x.month.slice(5))}월 {x.cause}</span>)}
      </div>
    </section>
  );
}

function Water({ s }: { s: ReturnType<typeof waterStats> }) {
  return (
    <section className="panel" id="water">
      <div className="panel-title">💧 지난 물타기 <span className="muted">다 판 권만, 전체 기간</span></div>
      {s.total === 0 ? <p className="muted">아직 물타기하고 다 판 종목이 없어요.</p> : (
        <>
          <p>물타기한 <b>{s.total}권</b> 중 <b className="up">{s.wins}권</b> 이익, <b className="down">{s.total - s.wins}권</b> 손실 · 평균{" "}
            <b className={cls(s.avg)}>{s.avg === null ? "-" : pct(s.avg)}</b>
            {s.otherCount > 0 && <> · 물타기 안 한 {s.otherCount}권 평균 <b className={cls(s.otherAvg)}>{s.otherAvg === null ? "-" : pct(s.otherAvg)}</b></>}</p>
          <ul className="loss-sales">
            {[...s.recent].reverse().map((b) => (
              <li key={b.key}><Link href={bookHref(b.key)}>{b.name}</Link> <span className="muted">{b.key.split(":")[2]?.split("#")[0]} 다 팜</span>{" "}
                <span className={cls(b.returnPct)}>{pct(b.returnPct)}</span></li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default async function LossesPage({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const r = (await searchParams).r;
  const range = RANGES.find((x) => x.key === r) ?? RANGES[0];
  const day = today();
  const { books, sales, fx } = await loadLossData();
  const counts = waterCounts(books);
  const list = since(sales, fromDay(day, range.months));
  const m = analyze(list, day, (s) => counts.get(s.bookKey) ?? 0);
  const hasUs = list.some((s) => s.market === "US");

  return (
    <>
      <div className="board-head">
        <h1>포트폴리오</h1>
        <PortfolioNav on="losses" />
      </div>
      <div className="loss-head">
        <nav className="segment" aria-label="기간">
          {RANGES.map((x) => (
            <Link key={x.key} href={x.key === "3m" ? "/losses" : `/losses?r=${x.key as RangeKey}`} aria-current={x.key === range.key ? "page" : undefined}>{x.label}</Link>
          ))}
        </nav>
        <p className="muted">
          매도 {m.count}번 · 실현 손익 <span className={cls(m.net)}>{manwon(m.net)}</span> (손실 <span className="down">{manwon(m.loss)}</span>, 이익 <span className="up">{manwon(m.gain)}</span>)
          {hasUs && fx > 0 && <> · 미국 종목은 지금 환율로 원화로 바꿨어요</>}
        </p>
      </div>

      {m.count === 0 ? (
        <p className="muted">이 기간에 판 기록이 없어요. 키움 체결을 불러오면 일기장 기록으로 계산해요.</p>
      ) : (
        <div className="loss-grid">
          <Diagnosis m={m} />
          <HabitBars m={m} />
          <HabitTable m={m} />
          <StockMap m={m} />
          <Months m={m} />
        </div>
      )}
      <Water s={waterStats(books)} />
      <p className="muted">물타기는 평단보다 싸게 더 산 것, 손절선은 매수 일지에 적은 손절가로 봐요. 매수 일지가 없으면 손절선 넘김은 알 수 없어서 빼요.</p>
    </>
  );
}
