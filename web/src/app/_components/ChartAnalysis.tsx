"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { IChartApi, SeriesMarker, Time } from "lightweight-charts";
import type { Candle } from "@/lib/candles";
import type { Mark } from "@/lib/drawings";
import { analyze, gradeMark, LOOKBACK, plainSentence, tolOf, type CheckKey, type CheckStats, type SrLevel } from "@/lib/srLevels";
import { candidates, RULES, verdict, type Half, type Tournament } from "@/lib/srTournament";

// 종목 차트의 "AI 분석" 탭. 줄과 숫자는 앱이 규칙으로 바로 계산하고, AI 해설은 버튼을 눌렀을 때만 불러요.
const UP = "#e8806f", DOWN = "#86a8e6", MUTED = "#9b968b", LINE = "#1b1b1f", GOLD = "#c9a96b";
const SUP = "#5fbf9a", RES = "#e8806f";
const WIDTH = { 강: 2, 중: 1, 약: 1 } as const;

type Check = { stats: CheckStats; tournament?: Tournament; stocks: number; at: string };
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

function Rung({ l, fmt, maxPct, rec }: { l: SrLevel; fmt: (v: number) => string; maxPct: number; rec: ReactNode }) {
  const res = l.side === "resistance";
  return (
    <div className={`sr-rung ${l.side}`}>
      <span className="sr-rung-kind">{res ? "▲ 저항" : l.side === "support" ? "▼ 지지" : "● 닿음"} <span className={`sr-badge s${l.strength}`}>{l.strength}</span></span>
      <b className="sr-price">{fmt(l.price)}</b>
      <span className={l.pct > 0 ? "up" : "down"}>{signed(l.pct)}</span>
      <span className="sr-bar"><i style={{ width: `${Math.min(100, (Math.abs(l.pct) / maxPct) * 100)}%` }} className={res ? "res" : "sup"} /></span>
      <span className="sr-rung-rec">{rec}</span>
    </div>
  );
}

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
      // 줄 이름표에 "몇 번 튕김"을 바로 붙이고, 닿은 날은 ▲▼(튕김)·회색 화살표(뚫림)로 표시해요.
      const markers: SeriesMarker<Time>[] = [];
      for (const l of a.levels) {
        const color = l.side === "resistance" ? RES : SUP;
        const kind = l.side === "resistance" ? "저항" : l.side === "support" ? "지지" : "닿음";
        price.createPriceLine({ price: l.price, color, lineWidth: WIDTH[l.strength], lineStyle: l.strength === "약" ? lc.LineStyle.Dotted : lc.LineStyle.Dashed,
          axisLabelVisible: true, title: `${l.strength} ${kind} · ${l.held}번 튕김` });
        for (const t of l.touches) {
          const low = Math.abs(bars[t.i]?.low - t.price) < Math.abs(bars[t.i]?.high - t.price);
          if (t.held === false) markers.push({ time: t.day as Time, position: low ? "belowBar" : "aboveBar", shape: low ? "arrowDown" : "arrowUp", size: 0.8, color: MUTED, text: "뚫림" });
          else markers.push({ time: t.day as Time, position: low ? "belowBar" : "aboveBar", shape: low ? "arrowUp" : "arrowDown", size: 0.8, color });
        }
      }
      markers.sort((x, y) => String(x.time).localeCompare(String(y.time)));
      lc.createSeriesMarkers(price, markers);
      chart.timeScale().fitContent();
    })();
    return () => { disposed = true; chart?.remove(); };
  }, [a, bars, fmt]);

  if (!a) return <p className="muted chart-empty">일봉이 30개보다 적어서 아직 분석할 게 없어요.</p>;
  const stats = check && check !== "loading" ? check.stats : undefined;
  const base = rateOf(stats, "아무 값");
  const tour = check && check !== "loading" ? check.tournament : undefined;
  const results = tour ? RULES.map((r) => ({ r, v: verdict(tour[r.key]) })) : [];
  const passed = results.filter((x) => x.v.pass).map(({ r, v }) => {
    const cur = a.current, tol = tolOf(candles.slice(-LOOKBACK));
    const vals = candidates(r.key, candles);
    const below = vals.filter((x) => x < cur * (1 - tol / 2) && x > cur * 0.8).sort((x, y) => y - x)[0];
    const above = vals.filter((x) => x > cur * (1 + tol / 2) && x < cur * 1.2).sort((x, y) => x - y)[0];
    return { r, v, below, above };
  });
  const pct = (x: number) => signed((x / a.current - 1) * 100);
  const halfText = (h: Half) => (h.rate === null ? "-" : `${h.rate.toFixed(0)}% vs ${h.base?.toFixed(0) ?? "-"}% (${h.n}번)`);

  const rec = (l: SrLevel) => (
    <span className="sr-dots" title={`닿음 ${l.touches.length} · 튕김 ${l.held} · 뚫림 ${l.broken}`}>
      {l.touches.map((t, k) => <i key={k} className={t.held === true ? "ok" : t.held === false ? "no" : "wait"} />)}
      <span className="muted">{l.touches.length}번 닿아 {l.held}번 튕김{l.broken ? ` · ${l.broken}번 뚫림` : ""}</span>
    </span>
  );
  const up = a.resistance && a.resistance !== a.support ? a.resistance : null;
  const ladder = [...a.levels].sort((x, y) => y.price - x.price);
  const maxPct = Math.max(1, ...ladder.map((l) => Math.abs(l.pct)));

  return (
    <div className="sr">
      <div className="sr-headline panel">
        <p>{plainSentence(a, fmt)}</p>
        <span className="muted">AI가 아니라 앱이 최근 1년 일봉으로 계산한 거예요.</span>
      </div>
      {tour && (
        <div className={passed.length ? "sr-pass panel" : "sr-pass none panel"}>
          {passed.length ? (
            <>
              <b>✅ 과거 검증을 통과한 줄</b>
              {passed.map(({ r, v, below, above }) => (
                <div key={r.key} className="sr-pass-row">
                  <span className="sr-pass-name">{r.name}</span>
                  {below !== undefined && <span style={{ color: SUP }}>지지 {fmt(below)} {pct(below)}</span>}
                  {above !== undefined && <span style={{ color: RES }}>저항 {fmt(above)} {pct(above)}</span>}
                  {below === undefined && above === undefined && <span className="muted">지금 값 근처(±20%)엔 없어요</span>}
                  <span className="muted sr-rate">버팀 {v.b.rate?.toFixed(0)}% · 아무 값 {v.b.base?.toFixed(0)}%</span>
                </div>
              ))}
            </>
          ) : (
            <><b>⚠️ 아직 아무 값보다 확실히 잘 버틴 규칙이 없어요.</b> <span className="muted">아래 줄들은 참고로만 보세요.</span></>
          )}
        </div>
      )}
      <div ref={box} className="sr-canvas" />
      <p className="sr-legend muted">
        <span style={{ color: SUP }}>━ 지지(받침)</span> <span style={{ color: RES }}>━ 저항(천장)</span> · 굵을수록 강해요 ·
        <span style={{ color: SUP }}> ▲</span><span style={{ color: RES }}>▼</span> 줄에 닿고 튕겨 나간 날 · <span>회색 화살표</span> 줄을 뚫고 지나간 날
      </p>

      <div className="sr-cards">
        <div className="sr-card">
          <span className="muted">지금 흐름</span>
          <b className={`big ${a.trend.dir === "up" ? "up" : a.trend.dir === "down" ? "down" : ""}`}>{a.trend.arrow} {a.trend.label}</b>
          <span className="muted">{a.trend.why}</span>
        </div>
        <div className="sr-card sup">
          <span className="muted">아래 받침(지지)</span>
          {a.support ? (<>
            <b className="big">{fmt(a.support.price)} <small className="down">{signed(a.support.pct)}</small></b>
            <span><span className={`sr-badge s${a.support.strength}`}>{a.support.strength}</span> {rec(a.support)}</span>
          </>) : <><b className="big">없음</b><span className="muted">1년 안에 받쳤던 줄이 없어요</span></>}
        </div>
        <div className="sr-card res">
          <span className="muted">위 천장(저항)</span>
          {up ? (<>
            <b className="big">{fmt(up.price)} <small className="up">{signed(up.pct)}</small></b>
            <span><span className={`sr-badge s${up.strength}`}>{up.strength}</span> {rec(up)}</span>
          </>) : <><b className="big">없음</b><span className="muted">1년 안에 막았던 줄이 없어요</span></>}
        </div>
      </div>

      <h3 className="sr-h">가격 사다리 <span className="muted">지금 값이 줄들 사이 어디쯤인지</span></h3>
      {ladder.length === 0 ? <p className="muted">두 번 넘게 닿은 값대가 없어요. 줄이 뚜렷하지 않은 차트예요.</p> : (
        <div className="sr-ladder">
          {ladder.filter((l) => l.price > a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} maxPct={maxPct} rec={rec(l)} />)}
          <div className="sr-rung now"><span className="sr-rung-kind">● 지금</span><b className="sr-price">{fmt(a.current)}</b><span className="muted">{a.trend.arrow} {a.trend.label}</span></div>
          {ladder.filter((l) => l.price <= a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} maxPct={maxPct} rec={rec(l)} />)}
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
        <summary>내가 그은 선 평가 {graded.length ? `(${graded.length}개)` : ""}</summary>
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
      </details>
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
        {tour && (
          <>
            <p><b>규칙 겨루기</b>: 후보 규칙마다 같은 방법으로 세고, 같은 거리의 아무 값과 비교했어요. 우연히 이긴 규칙을 뽑지 않도록 종목을 두 무리로 나눴어요. 두 무리 모두에서 시험이 300번 넘고, 아무 값보다 3%p 넘게 잘 버텼으며, 그 차이가 우연으로 보기 어려운 규칙만 통과예요.</p>
            <div className="table-wrap">
              <table className="sr-check">
                <thead><tr><th>규칙</th><th>무리 1 (버팀 vs 아무 값)</th><th>무리 2</th><th>통과</th></tr></thead>
                <tbody>
                  {results.map(({ r, v }) => (
                    <tr key={r.key}><td title={r.text}>{r.name}</td><td>{halfText(v.a)}</td><td>{halfText(v.b)}</td><td>{v.pass ? "✅" : "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </details>
    </div>
  );
}
