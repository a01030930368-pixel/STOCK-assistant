"use client";

import type { ForecastView } from "@/lib/chartAi";

const pc = (v: number) => `${Math.round(v * 100)}%`;
const cell = (said: number, real: number, n: number) => {
  const a = Math.round((said / n) * 100), b = Math.round((real / n) * 100);
  return <td className={Math.abs(a - b) > 5 ? "warn" : ""}>{a}% → <b>{b}%</b></td>;
};
// 점검표를 접었을 때 보이는 한 줄: 네 칸 중 가장 크게 어긋난 정도
function checkLine(f: ForecastView): string {
  const gap = (said: number[], real: number[], n: number) => Math.max(...said.map((x, j) => Math.abs(Math.round((x / n) * 100) - Math.round((real[j] / n) * 100))));
  const b = f.calib.bins;
  if (!b.n) return "예보 점검: 아직 기록이 없어요";
  const past = gap(b.said, b.real, b.n);
  const live = f.live.n > 0 ? gap(f.live.said, f.live.real, f.live.n) : null;
  const worst = Math.max(past, live ?? 0);
  return `예보 점검 ${worst <= 5 ? "✓" : "⚠"} 과거 ${b.n.toLocaleString("ko-KR")}번 시험에서 4칸 모두 ${past}%p 안`
    + (live !== null ? ` · 앱 기록 ${f.live.n}번은 ${live}%p 안` : "");
}
const sg = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(0)}%`;

// A: 20일 뒤 4칸 확률 막대 + B: 손절에 걸릴 확률 한 줄. 숫자는 앱이 계산해요(AI 아님).
export function ForecastCard({ f, fmt, current }: { f: ForecastView; fmt: (v: number) => string; current: number }) {
  const labels = [`+${f.k}% 이상`, `0 ~ +${f.k}%`, `0 ~ −${f.k}%`, `−${f.k}% 이하`];
  const prices = [`${fmt(current * (1 + f.k / 100))} 위`, `${fmt(current)} ~ ${fmt(current * (1 + f.k / 100))}`,
    `${fmt(current * (1 - f.k / 100))} ~ ${fmt(current)}`, `${fmt(current * (1 - f.k / 100))} 아래`];
  const gap = Math.round((f.up - f.baseUp) * 100);
  const good = f.use !== "base";
  const g = f.use === "v1" ? f.grade.v1 : f.grade.v2;
  const cal = g.up.filter((b) => b.n >= 300 && (b.lo >= 0.55 || b.hi <= 0.45));
  const what = { v1: "차트 상황(흐름·위치·흔들림·캔들)", v2: "1년 성적·지난 1주·시장 흐름·큰 사건 날" };
  const line = (k: "v1" | "v2") => {
    const x = f.grade[k];
    return x.pass
      ? `${what[k]}: 통과, 평소보다 ${Math.min(...x.skill).toFixed(1)}~${Math.max(...x.skill).toFixed(1)}% 덜 틀림`
      : `${what[k]}: 평소보다 낫지 않음(${x.skill.map((v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`).join(", ")})`;
  };
  const gradeText = `과거 채점(${g.n.toLocaleString("ko-KR")}번 시험) · ${line("v2")} · ${line("v1")}.`
    + (good ? (f.use === "v2" ? " 그래서 2차 재료로 보여 줘요." : " 그래서 차트 상황으로 보여 줘요.") : " 그래서 둘 다 빼고 평소 숫자로 보여 줘요.")
    + (good && cal.length > 0 ? ` 확률이 맞는지: ${cal.map((b) => `'${Math.round((b.said / b.n) * 100)}%'라고 한 날 실제 ${Math.round((b.real / b.n) * 100)}%`).join(", ")}.` : "");
  return (
    <div className="fc panel">
      <div className="fc-head">
        <b>20일 뒤 어디쯤 있을까</b>
        <span className="muted">일기예보처럼 확률로 · 방향을 맞히는 신호가 아니에요</span>
      </div>
      <div className="fc-bars">
        {f.model.map((p, j) => (
          <div key={j} className={`fc-row ${j < 2 ? "up" : "down"}`}>
            <span className="fc-label">{labels[j]}<small className="muted">{prices[j]}</small></span>
            <span className="fc-track"><i style={{ width: `${Math.min(100, p * 100)}%` }} />{good && <em style={{ left: `${Math.min(100, f.base[j] * 100)}%` }} title="평소" />}</span>
            <b className="fc-p">{pc(p)}</b>
            {good && <span className="fc-base muted">평소 {pc(f.base[j])}</span>}
          </div>
        ))}
      </div>
      <p className="fc-sum">
        오를 확률 <b>{pc(f.up)}</b>{good && <span className="muted"> (평소 {pc(f.baseUp)}{gap !== 0 ? `, ${gap > 0 ? "+" : ""}${gap}%p` : ", 같음"})</span>}
      </p>
      {f.stop && (
        <p className="fc-stop">
          손절 {fmt(f.stop.price)}<span className="muted"> ({sg(f.stop.pct)})</span>에 20일 안에 걸릴 확률 <b className={f.stop.p >= 0.4 ? "warn" : ""}>{pc(f.stop.p)}</b>
          {good && <span className="muted"> (평소 {pc(f.stop.base)})</span>}
        </p>
      )}
      <p className="muted fc-why">{good
        ? <>지금 상황: {f.feat.join(" · ")}. 과거 모든 종목에서 이런 날이 {f.n.toLocaleString("ko-KR")}번 있었어요. 세로 금은 상황을 안 보고 흔들림 크기만 본 &apos;평소&apos;예요.</>
        : <>이 종목의 요즘 흔들림 크기만으로 계산한 &apos;평소&apos; 예보예요.</>}</p>
      {!good && (
        <details className="fc-check">
          <summary>{checkLine(f)}</summary>
          <span className="muted">말한 확률 → 실제로 간 비율</span>
          <table>
            <thead><tr><th /><th>과거 {f.calib.bins.n.toLocaleString("ko-KR")}번</th><th>앱 기록 {f.live.n.toLocaleString("ko-KR")}번</th></tr></thead>
            <tbody>
              {labels.map((l, j) => (
                <tr key={j}><td>{l}</td>{cell(f.calib.bins.said[j], f.calib.bins.real[j], f.calib.bins.n)}{f.live.n > 0 ? cell(f.live.said[j], f.live.real[j], f.live.n) : <td className="muted">-</td>}</tr>
              ))}
            </tbody>
          </table>
          {f.live.n === 0 && <span className="muted">앱 기록: 매일 예보를 남기고 있어요. 20거래일이 지나면 채워져요.</span>}
          <p className="fc-grade muted">{gradeText}</p>
        </details>
      )}
      {good && <p className="fc-grade ok">{gradeText}</p>}
    </div>
  );
}

// C: 가격 사다리 옆 구름. 진할수록 20일 뒤 그 값대에 있을 확률이 높아요.
export function ForecastCloud({ f, fmt, current }: { f: ForecastView; fmt: (v: number) => string; current: number }) {
  const rows = [...f.cloud].reverse().filter((r) => r.p >= 0.005 || (r.lo <= 0 && r.hi > 0));
  const max = Math.max(...rows.map((r) => r.p));
  return (
    <div className="fc-cloud" aria-label="20일 뒤 값대별 확률">
      <span className="muted fc-cloud-h">20일 뒤 구름</span>
      {rows.map((r) => {
        const mid = r.lo + (r.hi - r.lo) / 2;
        const now = r.lo <= 0 && r.hi > 0;
        return (
          <div key={r.lo} className={`fc-cell ${mid >= 0 ? "up" : "down"}${now ? " now" : ""}`} title={`${sg(r.lo)} ~ ${sg(r.hi)}`}>
            <i style={{ opacity: 0.08 + 0.5 * (r.p / max) }} />
            <span>{fmt(current * (1 + r.lo / 100))}~</span>
            <b>{pc(r.p)}</b>
          </div>
        );
      })}
    </div>
  );
}
