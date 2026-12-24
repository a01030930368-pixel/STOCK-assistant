// 종목 화면 '전문가' 탭 내용(서버에서 그려요).
import { hasExpert, money, opinionTone, rangePos, shares, upside, type ExpertAi, type ExpertData } from "@/lib/experts";

const kstDay = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function ExpertView({ data, ai, market, cur }: { data: ExpertData | null; ai: ExpertAi | null; market: string; cur: number | null }) {
  if (!hasExpert(data) || !data) {
    return (
      <p className="muted">
        아직 모은 증권사 의견이 없어요. 업데이트 뒤 워커가 하루에 한 번씩 {market === "KR" ? "네이버 증권" : "야후 파이낸스·Finnhub"}에서 가져와요.
        다루는 증권사가 없는 작은 종목은 계속 비어 있을 수 있어요.
      </p>
    );
  }
  const c = data.counts;
  const s = c ? shares(c) : null;
  const t = data.target;
  const up = upside(t?.mean, cur);
  const range = t?.mean && t.high && t.low && t.high > t.low ? { low: t.low, high: t.high } : null;
  return (
    <div className="expert">
      <div className="expert-top">
        {c && s && (
          <div className="card expert-card">
            <div className="label">증권사 {s.total}곳 의견{data.rating && <> · 평균 <b>{data.rating}</b></>}</div>
            <div className="ex-bar" role="img" aria-label={`매수 ${c.buy}, 중립 ${c.hold}, 매도 ${c.sell}`}>
              {c.buy > 0 && <i className="b" style={{ width: `${s.buy}%` }} />}
              {c.hold > 0 && <i className="h" style={{ width: `${s.hold}%` }} />}
              {c.sell > 0 && <i className="s" style={{ width: `${s.sell}%` }} />}
            </div>
            <div className="ex-legend">
              <span><i className="b" />매수 {c.buy}</span>
              <span><i className="h" />중립 {c.hold}</span>
              <span><i className="s" />매도 {c.sell}</span>
            </div>
          </div>
        )}
        {t?.mean && (
          <div className="card expert-card">
            <div className="label">목표가 평균{t.n ? ` (${t.n}곳)` : ""}</div>
            <div className="ex-target">
              {money(t.mean, market)}
              {up !== null && <span className={up >= 0 ? "up" : "down"}> 지금보다 {up >= 0 ? "+" : ""}{up}%</span>}
            </div>
            {range && (
              <div className="ex-range">
                <div className="ex-track">
                  <i className="mean" style={{ left: `${rangePos(t.mean, range.low, range.high)}%` }} title="목표가 평균" />
                  {cur ? <i className="now" style={{ left: `${rangePos(cur, range.low, range.high)}%` }} title="지금 가격" /> : null}
                </div>
                <div className="ex-ends muted"><span>최저 {money(range.low, market)}</span><span>최고 {money(range.high, market)}</span></div>
                <div className="ex-key muted"><span><i className="mean" />평균</span>{cur ? <span><i className="now" />지금 {money(cur, market)}</span> : null}</div>
              </div>
            )}
          </div>
        )}
      </div>

      {ai && (ai.good.length > 0 || ai.worry.length > 0) && (
        <div className="ex-ai">
          <div className="card ex-side good">
            <div className="label">👍 좋게 보는 이유</div>
            <ul>{ai.good.map((g, i) => <li key={i}>{g}</li>)}</ul>
          </div>
          <div className="card ex-side worry">
            <div className="label">🤔 걱정하는 이유</div>
            <ul>{ai.worry.map((g, i) => <li key={i}>{g}</li>)}</ul>
          </div>
        </div>
      )}

      {data.reports.length > 0 && (
        <>
          <h3 className="ex-h">최근 {data.source === "yahoo" ? "등급·목표가 변경" : "리포트"}</h3>
          <ul className="ex-reports">
            {data.reports.map((r, i) => (
              <li key={i}>
                <div className="when">{r.day ? r.day.slice(5).replace("-", ".") : ""}</div>
                <div className="what">
                  <div className="firm">
                    {r.firm}
                    {r.action && <span className="muted"> · {r.action}</span>}
                    {r.opinion && <span className={`ex-op ${opinionTone(r.opinion)}`}>{r.opinion}</span>}
                    {r.target && data.source !== "yahoo" && <span className="muted"> · 목표 {money(r.target, market)}</span>}
                  </div>
                  {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer">{r.title}</a> : <div>{r.title}</div>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted ex-foot">
        {data.source === "yahoo" ? "야후 파이낸스·Finnhub" : "네이버 증권"} 기준{data.at ? ` · ${kstDay(data.at)} 업데이트` : ""}.
        {ai && " 이유는 AI가 리포트 제목·등급 변경·최근 뉴스만 보고 정리했어요."} 투자 권유가 아니에요.
      </p>
    </div>
  );
}
