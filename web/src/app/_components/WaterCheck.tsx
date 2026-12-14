import Link from "next/link";
import { usd, won } from "@/lib/format";
import type { WaterStats } from "@/lib/losses";

const money = (v: number, market: string) => (market === "US" ? usd(v) : `${won(v)}원`);
const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
const cls = (v: number | null) => (v === null ? "" : v > 0 ? "up" : v < 0 ? "down" : "");

// 물타기 점검: 손실 중에 더 사기 전(종목 화면)과 산 뒤(매수 일지·일기장)에 지난 물타기 성적을 보여 줘요.
export default function WaterCheck({ mode, market, avg, price, stop, s }: {
  mode: "before" | "after"; market: string; avg: number; price: number; stop?: number | null; s: WaterStats;
}) {
  const gap = (price / avg - 1) * 100;
  return (
    <section className={`panel water-check${mode === "after" ? " water-after" : ""}`}>
      <div className="panel-title">{mode === "after" ? "⚠️ 이번 매수는 물타기예요" : "💧 물타기 전에 보기"}</div>
      <p>평단 {money(avg, market)} → {mode === "after" ? "이번에 산 값" : "지금"} {money(price, market)} <b className={cls(gap)}>({pct(gap)})</b>
        {stop ? <> · 손절선 {money(stop, market)}까지 <span className={cls(stop / price - 1)}>{pct((stop / price - 1) * 100)}</span></> : null}</p>
      {s.total === 0 ? <p className="muted">아직 물타기하고 다 판 기록이 없어요.</p> : (
        <>
          <p>내 지난 물타기 <b>{s.total}번</b> 중 <b className="up">{s.wins}번</b> 이익, <b className="down">{s.total - s.wins}번</b> 손실 · 평균{" "}
            <b className={cls(s.avg)}>{s.avg === null ? "-" : pct(s.avg)}</b>
            {s.otherCount > 0 && <> · 안 한 권 평균 <b className={cls(s.otherAvg)}>{s.otherAvg === null ? "-" : pct(s.otherAvg)}</b></>}</p>
          <div className="water-dots" aria-label="지난 물타기 결과, 오래된 것부터">
            {s.recent.map((b) => <span key={b.key} className={`water-dot ${b.returnPct > 0 ? "up" : "down"}`} title={`${b.name} ${pct(b.returnPct)}`} />)}
            <span className="muted">빨강 이익 · 파랑 손실 (오래된 것부터)</span>
          </div>
        </>
      )}
      {mode === "after" && <p className="muted">이유 칸에 &quot;왜 지금 더 사는지&quot;를 꼭 적어 주세요.</p>}
      {s.total > 0 && <p><Link className="button soft" href="/losses#water">지난 물타기 {s.total}개 보기</Link></p>}
    </section>
  );
}
