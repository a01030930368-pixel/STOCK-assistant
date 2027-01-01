// 출처별 성적표: 그 종목을 어디서 알게 됐는지에 따라 결과가 어땠나
import Link from "next/link";
import type { SourceRow } from "@/lib/ideaSource";

const sp = (v: number | null) => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const cls = (v: number | null) => (v === null || v === 0 ? "" : v > 0 ? "up" : "down");

export default function SourceBoard({ rows, note }: { rows: SourceRow[]; note?: string }) {
  return (
    <section className="panel source-board">
      <div className="panel-title">🧭 어디서 알게 된 종목이 벌었나 {note && <span className="muted">{note}</span>}</div>
      {rows.length === 0 ? (
        <p className="muted">아직 출처가 적힌 종목이 없어요. 처음 사는 종목의 <Link href="/journal/buy">매수 일지</Link>를 쓸 때 어디서 알게 됐는지 고르면 여기 모여요.</p>
      ) : (
        <>
          <div className="source-rows">
            {rows.map((r) => (
              <div key={r.key} className="source-row">
                <span className="source-name">{r.icon} {r.label} <span className="muted">{r.stocks}종목</span></span>
                <span className="source-val">
                  {r.closed > 0
                    ? <><b className={cls(r.closedAvg)}>{sp(r.closedAvg)}</b> <span className="muted">판 것 {r.closed}권 · 번 것 {r.wins}</span></>
                    : <span className="muted">판 것 없음</span>}
                </span>
                <span className="source-val">
                  {r.open > 0 ? <><span className={cls(r.openAvg)}>{sp(r.openAvg)}</span> <span className="muted">들고 있는 {r.open}권</span></> : <span className="muted">-</span>}
                </span>
              </div>
            ))}
          </div>
          <p className="muted small">판 것은 실제 수익률, 들고 있는 것은 지금 평가 수익률이에요. 권이 적으면 우연일 수 있어요.</p>
        </>
      )}
    </section>
  );
}
