"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { IChartApi, SeriesMarker, Time } from "lightweight-charts";
import type { Candle } from "@/lib/candles";
import type { Mark } from "@/lib/drawings";
import { analyze, gradeMark, LOOKBACK, type CheckKey, type CheckStats, type SrLevel } from "@/lib/srLevels";

// 종목 차트의 "AI 분석" 탭. 줄과 숫자는 앱이 규칙으로 바로 계산하고, AI 해설은 버튼을 눌렀을 때만 불러요.
const UP = "#e8806f", DOWN = "#86a8e6", MUTED = "#9b968b", LINE = "#1b1b1f", GOLD = "#c9a96b";
const SUP = "#5fbf9a", RES = "#e8806f";
const WIDTH = { 강: 2, 중: 1, 약: 1 } as const;

type Check = { stats: CheckStats; stocks: number; at: string };
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

export function rateOf(stats: CheckStats | undefined, key: CheckKey): { rate: number; n: number } | null {
  const s = stats?.[key];
  if (!s) return null;
  const n = s.held + s.broken;
  return n ? { rate: (s.held / n) * 100, n } : null;
}

export default function ChartAnalysis({ ticker, market, candles, current, marks }: {
  ticker: string; market: string; candles: Candle[]; current: number | null; marks: Mark[];
}) {
  const fmt = useMemo(() => (v: number) => (market === "US"
    ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : Math.round(v).toLocaleString("ko-KR")), [market]);
  const a = useMemo(() => analyze(candles, current, fmt), [candles, current, fmt]);
  const graded = useMemo(() => (a ? marks.map((m) => ({ m, g: gradeMark(candles, m.kind, m.low, m.high, a.levels) })) : []), [a, marks, candles]);
  const [ai, setAi] = useState<{ lines?: string[]; error?: string; loading?: boolean }>({});
  const [check, setCheck] = useState<Check | null | "loading">("loading");
  const box = useRef<HTMLDivElement>(null);

  // 오늘 이미 받아 둔 해설이 있으면 바로 보여 줘요(AI는 부르지 않아요).
  useEffect(() => {
    fetch("/chart/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker, peek: true }) })
      .then((r) => r.json()).then((j) => { if (j.lines) setAi({ lines: j.lines }); }).catch(() => undefined);
    fetch("/chart/ai/check").then((r) => r.json()).then((j) => setCheck(j.check ?? null)).catch(() => setCheck(null));
  }, [ticker]);

  async function askAi() {
    setAi({ loading: true });
    try {
      const r = await fetch("/chart/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker }) });
      const j = await r.json();
      setAi(j.lines ? { lines: j.lines } : { error: j.error ?? "AI 해설을 못 받았어요" });
    } catch {
      setAi({ error: "연결이 끊겼어요. 다시 눌러 주세요" });
    }
  }

  const bars = useMemo(() => candles.slice(-LOOKBACK), [candles]);
  useEffect(() => {
    if (!box.current || !a || bars.length < 2) return;
    let disposed = false;
    let chart: IChartApi | null = null;
    const el = box.current;
    (async () => {
      const lc = await import("lightweight-charts");
      if (disposed) return;
      chart = lc.createChart(el, {
        autoSize: true,
        layout: { background: { type: lc.ColorType.Solid, color: "transparent" }, textColor: MUTED, fontSize: 11, fontFamily: "'Pretendard Variable', Pretendard, sans-serif", attributionLogo: false },
        grid: { vertLines: { color: LINE }, horzLines: { color: LINE } },
        rightPriceScale: { borderColor: "#26262b", scaleMargins: { top: 0.06, bottom: 0.06 } },
        timeScale: { borderColor: "#26262b", rightOffset: 4 },
        localization: { locale: "ko-KR", dateFormat: "yyyy-MM-dd" },
        handleScroll: { vertTouchDrag: false },
      });
      const price = chart.addSeries(lc.CandlestickSeries, {
        upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, priceLineColor: GOLD,
        priceFormat: { type: "custom", formatter: fmt, minMove: 0.01 },
      });
      price.setData(bars.map((b) => ({ time: b.day as Time, open: b.open, high: b.high, low: b.low, close: b.close })));
      const markers: SeriesMarker<Time>[] = [];
      for (const l of a.levels) {
        const color = l.side === "resistance" ? RES : SUP;
        price.createPriceLine({ price: l.price, color, lineWidth: WIDTH[l.strength], lineStyle: l.strength === "약" ? lc.LineStyle.Dotted : lc.LineStyle.Dashed,
          axisLabelVisible: true, title: `${l.strength} ${l.side === "resistance" ? "저항" : l.side === "support" ? "지지" : "닿음"}` });
        for (const t of l.touches) {
          const low = Math.abs(bars[t.i]?.low - t.price) < Math.abs(bars[t.i]?.high - t.price);
          markers.push({ time: t.day as Time, position: low ? "belowBar" : "aboveBar", shape: "circle", size: 0.6, color: t.held === false ? MUTED : color });
        }
      }
      markers.sort((x, y) => String(x.time).localeCompare(String(y.time)));
      lc.createSeriesMarkers(price, markers);
      chart.timeScale().fitContent();
    })();
    return () => { disposed = true; chart?.remove(); };
  }, [a, bars, fmt]);

  if (!a) return <p className="muted chart-empty">일봉이 30개보다 적어서 아직 분석할 게 없어요.</p>;
  const near = [a.resistance, a.support].filter((x): x is SrLevel => Boolean(x));
  const others = a.levels.filter((l) => !near.includes(l));
  const stats = check && check !== "loading" ? check.stats : undefined;
  const base = rateOf(stats, "아무 값");

  return (
    <div className="sr">
      <div className="sr-sum panel">
        <div className="sr-line"><b>{a.summary}</b></div>
        <p className="muted">{a.trend.why}</p>
      </div>
      <div ref={box} className="sr-canvas" />
      <p className="sr-legend muted">
        <span style={{ color: SUP }}>━ 지지</span> <span style={{ color: RES }}>━ 저항</span> · 굵을수록 강해요 · 점은 그 줄에 닿았던 날(회색 점은 뚫린 날)
      </p>

      <h3 className="sr-h">지지·저항 <span className="muted">최근 1년 일봉</span></h3>
      {a.levels.length === 0 ? <p className="muted">두 번 넘게 닿은 값대가 없어요. 줄이 뚜렷하지 않은 차트예요.</p> : (
        <div className="sr-list">
          {[...near, ...others].map((l) => {
            const r = rateOf(stats, l.strength);
            return (
              <div key={l.price} className={`sr-row ${l.side}`}>
                <span className={`sr-badge s${l.strength}`}>{l.strength}</span>
                <span className="sr-kind">{l.side === "resistance" ? "저항" : l.side === "support" ? "지지" : "지금 닿음"}</span>
                <b className="sr-price">{fmt(l.price)}</b>
                <span className={l.pct > 0 ? "up" : "down"}>{signed(l.pct)}</span>
                <span className="muted sr-touch">닿음 {l.touches.length} · 버팀 {l.held} · 뚫림 {l.broken}{l.flipped ? " · 역할 바뀜" : ""}</span>
                {r && r.n >= 30 && <span className="muted sr-rate">과거 '{l.strength}' 줄 {r.rate.toFixed(0)}% 버팀</span>}
              </div>
            );
          })}
        </div>
      )}

      <h3 className="sr-h">내가 그은 선</h3>
      {graded.length === 0 ? <p className="muted">가격 탭에서 지지·저항선을 그으면 여기서 평가해 드려요.</p> : (
        <div className="sr-list">
          {graded.map(({ m, g }) => (
            <div key={m.id} className="sr-row mine">
              <span className="sr-kind">{m.kind === "support" ? "지지" : "저항"}</span>
              <b className="sr-price">{fmt(m.low)}{m.high !== null ? ` ~ ${fmt(m.high)}` : ""}</b>
              <span className="sr-verdict">{g.verdict}</span>
            </div>
          ))}
        </div>
      )}

      <div className="sr-ai panel">
        <div className="row2">
          <b>✨ AI 해설</b>
          {!ai.lines && <button type="button" className="soft" disabled={ai.loading} onClick={askAi}>{ai.loading ? "해설 받는 중…" : "AI 해설 보기"}</button>}
        </div>
        {ai.lines ? <ul>{ai.lines.map((x, i) => <li key={i}>{x}</li>)}</ul>
          : ai.error ? <p className="down">{ai.error}</p>
          : <p className="muted">위 숫자를 AI가 쉬운 말로 풀어 줘요. 누를 때만 AI를 쓰고, 오늘 받은 해설은 저장해 둬요.</p>}
        <p className="meta">AI는 앱이 계산한 숫자만 설명해요. 사라·팔라는 말은 하지 않아요.</p>
      </div>

      <details className="sr-how">
        <summary>이 줄은 어떻게 찾았고, 얼마나 믿을 만한가요?</summary>
        <p>AI가 아니라 정해진 규칙으로 찾아요. 앞뒤 5봉 중 가장 높은(낮은) 꼭짓점을 모아, 값이 이 종목 하루 흔들림의 절반 안에 모인 곳을 한 줄로 묶어요. 두 번 넘게 닿아야 줄이 되고, 닿은 횟수·최근에 닿았는지·그때 거래량·역할이 바뀐 적 있는지·버틴 기록으로 강·중·약을 매겨요.</p>
        <p>버팀은 줄에 닿은 뒤 20봉 안에 흔들림 폭의 2배만큼 튕겨 나간 것, 뚫림은 그 전에 종가가 줄을 넘어간 거예요.</p>
        {check === "loading" ? <p className="muted">과거 검증 성적을 계산하는 중이에요(처음 한 번은 조금 걸려요)…</p>
          : !check ? <p className="muted">아직 과거 검증을 할 만큼 일봉이 쌓인 종목이 없어요.</p> : (
            <>
              <p>과거 검증: 일봉이 400개 넘는 {check.stocks}종목에서, 예전 어느 날까지의 차트만 보고 줄을 찾은 뒤 그다음에 실제로 버텼는지 셌어요({check.at} 기준, 일주일마다 다시 계산).</p>
              <table className="sr-check">
                <thead><tr><th>줄</th><th>버팀</th><th>시험 횟수</th></tr></thead>
                <tbody>
                  {(["강", "중", "약", "아무 값"] as const).map((k) => {
                    const r = rateOf(check.stats, k);
                    return <tr key={k}><td>{k === "아무 값" ? "비교: 줄 아닌 아무 값" : `'${k}' 줄`}</td><td>{r ? `${r.rate.toFixed(0)}%` : "-"}</td><td>{r?.n ?? 0}번{r && r.n < 30 ? " (적어서 참고하기 어려워요)" : ""}</td></tr>;
                  })}
                </tbody>
              </table>
              {base && (() => {
                const strong = rateOf(check.stats, "강");
                if (!strong || strong.n < 30) return null;
                const gap = strong.rate - base.rate;
                return <p className={gap >= 5 ? "" : "warn-text"}>{gap >= 5
                  ? `'강' 줄이 아무 값보다 ${gap.toFixed(0)}%p 더 잘 버텼어요. 그래도 열 번 중 몇 번은 뚫리니 줄만 믿지 마세요.`
                  : `'강' 줄과 아무 값의 차이가 ${gap.toFixed(0)}%p밖에 안 돼요. 지금 규칙으로 찾은 줄은 크게 믿을 만하지 않아요.`}</p>;
              })()}
            </>
          )}
      </details>
    </div>
  );
}
