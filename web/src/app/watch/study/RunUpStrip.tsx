// 기업 공부 맨 위: 이미 얼마나 올랐나(1년 막대 + 최근 상승 칩 + 경고)
import type { RunUp } from "@/lib/runUp";

const money = (v: number, market: string) =>
  market === "US" ? `$${v.toLocaleString("en-US", { maximumFractionDigits: v >= 100 ? 0 : 2 })}` : `${Math.round(v).toLocaleString("ko-KR")}원`;
const sp = (v: number) => `${v > 0 ? "+" : ""}${Math.abs(v) >= 10 ? Math.round(v) : v.toFixed(1)}%`;

export default function RunUpStrip({ r, market }: { r: RunUp; market: string }) {
  const at = Math.round(r.pos * 100);
  const where = at >= 80 ? "비싼 쪽" : at <= 20 ? "싼 쪽" : "가운데쯤";
  return (
    <section className={`panel runup${r.warn ? ` ${r.warn}` : ""}`} aria-label="이미 얼마나 올랐나">
      <div className="runup-head">
        <b>이미 얼마나 올랐나</b>
        <span className="muted">{r.rangeLabel} 중 {at}% 자리 · {where}</span>
      </div>
      <div className="runup-bar" role="img" aria-label={`${r.rangeLabel} 최저 ${money(r.lo, market)}, 최고 ${money(r.hi, market)}, 지금 ${money(r.price, market)}`}>
        <span className="runup-fill" style={{ width: `${at}%` }} />
        <span className="runup-dot" style={{ left: `${at}%` }} />
      </div>
      <div className="runup-ends">
        <span>{r.rangeLabel} 최저 {money(r.lo, market)}</span>
        <span className="runup-now">지금 {money(r.price, market)}</span>
        <span>최고 {money(r.hi, market)}</span>
      </div>
      <div className="runup-chips">
        {r.moves.map((m) => <span key={m.label} className="chip">{m.label} <b className={m.pct > 0 ? "up" : m.pct < 0 ? "down" : ""}>{sp(m.pct)}</b></span>)}
        {r.monthRank !== null && <span className="muted runup-rank">최근 1달 흐름: 이 종목의 지난 1년 중 {r.monthRank >= 50 ? `상위 ${Math.max(1, 100 - r.monthRank)}%` : `하위 ${Math.max(1, r.monthRank)}%`}</span>}
      </div>
      {r.warn === "hot" && <p className="runup-warn">⚠️ 최근 1달에 평소보다 많이 올랐고 {r.rangeLabel} 중 비싼 쪽이에요. 화제가 된 뒤 늦게 들어가는 것일 수 있어요.</p>}
      {r.warn === "cold" && <p className="runup-warn cold">최근 1달에 평소보다 많이 빠졌고 {r.rangeLabel} 중 싼 쪽이에요. 싸 보여도 왜 빠졌는지 먼저 확인해요.</p>}
    </section>
  );
}
