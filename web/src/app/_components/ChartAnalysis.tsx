"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { IChartApi, SeriesMarker, Time } from "lightweight-charts";
import type { Candle } from "@/lib/candles";
import type { Mark } from "@/lib/drawings";
import { analyze, gradeMark, LOOKBACK, tolOf, type CheckKey, type CheckStats, type SrLevel } from "@/lib/srLevels";
import { candidates, RULES, verdict, type Tournament } from "@/lib/srTournament";
import { moveRange, type Coverage, type Range } from "@/lib/moveRange";
import { SIGNALS, sigVerdict, type SigHalf, type Signals } from "@/lib/srSignals";
import { ZONE_LABEL, type BandSplit, type Entry, type Zone } from "@/lib/myEntries";
import { bandNow, bandOpacity, reactions, type Reaction } from "@/lib/srReactions";
import type { ForecastView } from "@/lib/chartAi";
import { ForecastCard, ForecastCloud } from "./ForecastCard";

// 종목 차트의 "AI 분석" 탭. 줄과 숫자는 앱이 규칙으로 바로 계산하고, AI 해설은 버튼을 눌렀을 때만 불러요.
const UP = "#e8806f", DOWN = "#86a8e6", MUTED = "#9b968b", LINE = "#1b1b1f", GOLD = "#c9a96b";
const SUP = "#5fbf9a", RES = "#e8806f";

type Check = { stats: CheckStats; tournament?: Tournament; fast?: Tournament; coverage?: Coverage; signals?: Signals; stocks: number; at: string };
type Mine = { mine: Entry[]; all: Zone[]; total: number; band?: BandSplit };
const signed = (v: number) => (Math.abs(v) < 0.05 ? "0.0%" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

const OUTCOME = { back: "튕김", beyond: "뚫림", inside: "머묾" } as const;

function Rung({ l, fmt, rec, log }: { l: SrLevel; fmt: (v: number) => string; rec: ReactNode; log: Reaction[] }) {
  const [open, setOpen] = useState(false);
  const res = l.side === "resistance";
  const done = log.filter((r) => r.after3 !== null);
  const count = (k: "back" | "beyond" | "inside") => done.filter((r) => r.after3 === k).length;
  return (
    <div className={`sr-rung lvl ${l.side}`}>
      <div className="sr-rung-top">
        <span className="sr-rung-kind">{res ? "▲ 저항" : l.side === "support" ? "▼ 지지" : "● 지금 띠"}</span>
        <b className="sr-price">{fmt(l.zoneLo)} ~ {fmt(l.zoneHi)}</b>
        <span className={l.pct > 0 ? "up" : "down"}>{signed(l.pct)}</span>
        <span className="sr-rung-rec">{rec}</span>
      </div>
      {done.length > 0 ? (
        <div className="sr-rung-react">
          <span>여기 왔을 때 <b className="ok">튕김 {count("back")}</b> · <b className="bad">뚫림 {count("beyond")}</b> · 머묾 {count("inside")}</span>
          <span className="sr-dots" title="최근 5번, 왼쪽이 최근">
            {done.slice(0, 5).map((r) => <i key={r.day} className={r.after3 ?? ""} />)}
          </span>
          <button type="button" className="link sr-more" onClick={() => setOpen(!open)}>{open ? "▴ 접기" : "▾ 날짜별 보기"}</button>
        </div>
      ) : <div className="sr-rung-react muted">최근 1년 동안 이 띠에 새로 들어온 날이 없어요</div>}
      {open && (
        <div className="sr-rung-log">
          {log.slice(0, 10).map((r) => (
            <div key={r.day}>
              <span className="muted">{r.day.slice(2).replaceAll("-", ".")}</span>{" "}
              {r.from === "above" ? "위에서 내려와 닿음" : "아래에서 올라와 닿음"} → {r.afterText ?? "3일 아직 안 지남"}
              {r.after3 && <b className={r.after3 === "back" ? "ok" : r.after3 === "beyond" ? "bad" : ""}> ({OUTCOME[r.after3]})</b>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type Tab = "chart" | "fc" | "ladder" | "mine";
const TABS: { k: Tab; label: string }[] = [{ k: "chart", label: "차트" }, { k: "fc", label: "20일 예보" }, { k: "ladder", label: "가격 사다리" }, { k: "mine", label: "내가 산 자리" }];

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
  const ranges = useMemo<Range[]>(() => {
    const closes = candles.map((c) => c.close);
    if (current !== null && closes.length) closes[closes.length - 1] = current;
    return ([5, 20] as const).map((h) => moveRange(closes, h)).filter((r): r is Range => r !== null);
  }, [candles, current]);
  const graded = useMemo(() => (a ? marks.map((m) => ({ m, g: gradeMark(candles, m.kind, m.low, m.high, a.levels) })) : []), [a, marks, candles]);
  const [ai, setAi] = useState<{ lines?: string[]; error?: string; loading?: boolean }>({});
  const [check, setCheck] = useState<Check | null | "loading">("loading");
  const [mine, setMine] = useState<Mine | null>(null);
  const [fc, setFc] = useState<ForecastView | null>(null);
  // 작은 탭: 차트 | 20일 예보 | 가격 사다리 | 내가 산 자리. 마지막에 본 탭을 기억해요.
  const [tab, setTab] = useState<Tab>("chart");
  useEffect(() => { const t = localStorage.getItem("aiTab") as Tab | null; if (t && TABS.some((x) => x.k === t)) setTab(t); }, []);
  const pick = (t: Tab) => { setTab(t); localStorage.setItem("aiTab", t); };
  const box = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);

  // 오늘 이미 받아 둔 해설이 있으면 바로 보여 줘요(AI는 부르지 않아요).
  useEffect(() => {
    fetch("/chart/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker, peek: true }) })
      .then((r) => r.json()).then((j) => { if (j.lines) setAi({ lines: j.lines }); }).catch(() => undefined);
    fetch("/chart/ai/check").then((r) => r.json()).then((j) => setCheck(j.check ?? null)).catch(() => setCheck(null));
    fetch(`/chart/ai/forecast?t=${encodeURIComponent(ticker)}`).then((r) => r.json()).then((j) => setFc(j.forecast ?? null)).catch(() => undefined);
    fetch(`/chart/ai/mine?t=${encodeURIComponent(ticker)}`).then((r) => r.json()).then((j) => { if (j.all) setMine(j); }).catch(() => undefined);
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
    let disposed = false, raf = 0;
    let chart: IChartApi | null = null;
    const el = box.current, ov = overlay.current;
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
      // 줄은 "과거에 자주 오간 값" 지도예요(검증에서 아무 값보다 잘 버티지 않았어요). 닿은 날에 작은 점을 찍어요.
      const markers: SeriesMarker<Time>[] = [];
      for (const l of a.levels) {
        const color = l.side === "resistance" ? RES : SUP;
        const kind = l.side === "resistance" ? "저항" : l.side === "support" ? "지지" : "닿음";
        price.createPriceLine({ price: (l.zoneLo + l.zoneHi) / 2, color, lineWidth: 1, lineStyle: lc.LineStyle.Dashed,
          axisLabelVisible: true, title: `${kind} · ${l.touches.length}번` });
        for (const t of l.touches) {
          const low = Math.abs(bars[t.i]?.low - t.price) < Math.abs(bars[t.i]?.high - t.price);
          markers.push({ time: t.day as Time, position: low ? "belowBar" : "aboveBar", shape: "circle", size: 0.6, color });
        }
      }
      markers.sort((x, y) => String(x.time).localeCompare(String(y.time)));
      lc.createSeriesMarkers(price, markers);
      const r20 = ranges.find((r) => r.h === 20);
      if (r20) for (const v of [r20.hi, r20.lo]) {
        price.createPriceLine({ price: a.current * (1 + v / 100), color: GOLD, lineWidth: 1, lineStyle: lc.LineStyle.Dotted, axisLabelVisible: true, title: `20일 범위 ${signed(v)}` });
      }
      chart.timeScale().fitContent();
      // 띠(범위)는 차트 위에 얹은 칸으로 그려요. 확대·이동할 때마다 값→높이를 다시 맞춰요.
      if (ov) {
        ov.replaceChildren(...a.levels.map((l) => {
          const d = document.createElement("div");
          const color = l.side === "resistance" ? RES : SUP;
          d.className = "sr-band";
          d.style.background = color;
          d.style.opacity = String(bandOpacity(l.touches.length));
          const t = document.createElement("span");
          t.className = "sr-band-label";
          t.style.color = color;
          t.textContent = `${fmt(l.zoneLo)}~${fmt(l.zoneHi)} · ${l.touches.length}번`;
          const w = document.createElement("div");
          w.className = "sr-band-wrap";
          // 범위 글자는 가장 가까운 지지·저항에만 달아요(띠가 붙어 있으면 글자가 겹쳐서요).
          w.append(...(l === a.support || l === a.resistance ? [d, t] : [d]));
          return w;
        }));
        let last = "";
        const draw = () => {
          if (disposed || !chart) return;
          const width = el.clientWidth - chart.priceScale("right").width();
          const ys = a.levels.map((l) => [price.priceToCoordinate(l.zoneHi), price.priceToCoordinate(l.zoneLo)]);
          const key = width + ys.flat().join(",");
          if (key !== last) {
            last = key;
            ys.forEach(([top, bot], k) => {
              const w = ov.children[k] as HTMLDivElement | undefined;
              if (!w) return;
              if (top === null || bot === null) { w.style.display = "none"; return; }
              w.style.display = "";
              w.style.top = `${top}px`;
              w.style.height = `${Math.max(4, bot - top)}px`;
              w.style.width = `${width}px`;
            });
          }
          raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
      }
    })();
    return () => { disposed = true; cancelAnimationFrame(raf); chart?.remove(); ov?.replaceChildren(); };
  }, [a, bars, fmt, ranges]);

  if (!a) return <p className="muted chart-empty">일봉이 30개보다 적어서 아직 분석할 게 없어요.</p>;
  const tour = check && check !== "loading" ? check.tournament : undefined;
  const results = tour ? RULES.map((r) => ({ r, v: verdict(tour[r.key]) })) : [];
  const fastTour = check && check !== "loading" ? check.fast : undefined;
  const fastResults = fastTour ? RULES.map((r) => ({ r, v: verdict(fastTour[r.key]), short: true })) : [];
  const passed = [...results.map((x) => ({ ...x, short: false })), ...fastResults].filter((x) => x.v.pass).map(({ r, v, short }) => {
    const cur = a.current, tol = tolOf(candles.slice(-LOOKBACK));
    const vals = candidates(r.key, candles);
    const below = vals.filter((x) => x < cur * (1 - tol / 2) && x > cur * 0.8).sort((x, y) => y - x)[0];
    const above = vals.filter((x) => x > cur * (1 + tol / 2) && x < cur * 1.2).sort((x, y) => x - y)[0];
    return { r, v, below, above, short };
  });
  const pct = (x: number) => signed((x / a.current - 1) * 100);
  const sigs = check && check !== "loading" && check.signals ? SIGNALS.map((x) => ({ x, v: sigVerdict(check.signals![x.key], x.lowerWins, x.mean) })) : [];
  const sigText = (h: SigHalf, mean?: boolean) => (h.rate === null ? "-" : mean
    ? `${signed(h.rate)} vs ${h.base === null ? "-" : signed(h.base)} (${h.n}번)`
    : `${h.rate.toFixed(0)}% vs ${h.base?.toFixed(0) ?? "-"}% (${h.n}번)`);

  const rec = (l: SrLevel) => (
    <span className="muted sr-touch">최근 1년 {l.touches.length}번 꺾인 자리 · 마지막 {l.touches[l.touches.length - 1].day.slice(2).replaceAll("-", ".")}</span>
  );
  const r20 = ranges.find((r) => r.h === 20) ?? null;
  const cov = check && check !== "loading" ? check.coverage : undefined;
  const covText = (h: 5 | 20) => {
    const c = cov?.[h];
    return c && c.total >= 300 ? `검증: ${check && check !== "loading" ? check.stocks : 0}종목 과거에서 실제로 ${((c.inside / c.total) * 100).toFixed(0)}%가 이 범위 안에 들어왔어요(목표 80%).` : null;
  };
  const up = a.resistance && a.resistance !== a.support ? a.resistance : null;
  const pctRange = (l: SrLevel) => `${signed((l.zoneLo / a.current - 1) * 100)} ~ ${signed((l.zoneHi / a.current - 1) * 100)}`;
  const now = bandNow(a.levels, candles[candles.length - 1], a.current);
  const ladder = [...a.levels].sort((x, y) => y.price - x.price);

  const view: Tab = tab === "mine" && !(mine && mine.total > 0) ? "chart" : tab;
  return (
    <div className="sr">
      <div className="sr-board">
        <div className={`sr-tile ${a.trend.dir === "up" ? "up" : a.trend.dir === "down" ? "down" : ""}`}>
          <span className="muted">지금 흐름</span>
          <b>{a.trend.arrow} {a.trend.label}</b>
          <small className="muted">{a.trend.why}</small>
        </div>
        <div className="sr-tile">
          <span className="muted">20일 뒤 오를 확률</span>
          <b>{fc ? `${Math.round(fc.up * 100)}%` : "…"}</b>
          <small className="muted">{fc ? (fc.use === "base" ? "흔들림 크기로 본 '평소' 예보" : "과거 같은 상황 기준") : "계산 중"}</small>
        </div>
        <div className="sr-tile">
          <span className="muted">가까운 지지 · 저항</span>
          <b><span className="down">{a.support ? signed((a.support.zoneHi / a.current - 1) * 100) : "없음"}</span> / <span className="up">{up ? signed((up.zoneLo / a.current - 1) * 100) : "없음"}</span></b>
          <small className="muted">{a.support ? fmt(a.support.zoneHi) : "-"} · {up ? fmt(up.zoneLo) : "-"}</small>
        </div>
        {fc?.stop ? (
          <div className={`sr-tile ${fc.stop.p >= 0.4 ? "warn" : ""}`}>
            <span className="muted">손절에 걸릴 확률 (20일)</span>
            <b>{Math.round(fc.stop.p * 100)}%</b>
            <small className="muted">손절 {fmt(fc.stop.price)} ({signed(fc.stop.pct)})</small>
          </div>
        ) : (
          <div className="sr-tile">
            <span className="muted">20일 보통 폭</span>
            <b>{r20 ? <><span className="down">{signed(r20.lo)}</span> ~ <span className="up">{signed(r20.hi)}</span></> : "-"}</b>
            <small className="muted">10번 중 8번은 이 안에서 움직였어요</small>
          </div>
        )}
      </div>
      {now && <p className="sr-now">지금 {now.side === "resistance" ? "저항 " : now.side === "support" ? "지지 " : ""}띠({fmt(now.zoneLo)} ~ {fmt(now.zoneHi)}) 안이에요. 오늘 어떻게 반응하는지 지켜볼 자리예요.</p>}
      <nav className="segment small sr-tabs" role="tablist" aria-label="AI 분석 보기">
        {TABS.filter((x) => x.k !== "mine" || (mine && mine.total > 0)).map((x) => (
          <button key={x.k} type="button" role="tab" aria-selected={view === x.k} onClick={() => pick(x.k)}>{x.label}</button>
        ))}
      </nav>
      {view === "fc" && (fc ? <ForecastCard f={fc} fmt={fmt} current={a.current} /> : <p className="muted">예보를 계산하고 있어요. 처음엔 조금 걸려요.</p>)}
      <div className="sr-pane" hidden={view !== "chart"}>
      {tour && passed.length > 0 && (
        <div className="sr-pass panel">
          {passed.length ? (
            <>
              <b>✅ 과거 검증을 통과한 줄</b>
              {passed.map(({ r, v, below, above, short }) => (
                <div key={r.key + (short ? "-fast" : "")} className="sr-pass-row">
                  <span className="sr-pass-name">{r.name}{short ? " · 닿은 뒤 3일" : ""}</span>
                  {below !== undefined && <span style={{ color: SUP }}>지지 {fmt(below)} {pct(below)}</span>}
                  {above !== undefined && <span style={{ color: RES }}>저항 {fmt(above)} {pct(above)}</span>}
                  {below === undefined && above === undefined && <span className="muted">지금 값 근처(±20%)엔 없어요</span>}
                  <span className="muted sr-rate">버팀 {v.b.rate?.toFixed(0)}% · 아무 값 {v.b.base?.toFixed(0)}%</span>
                </div>
              ))}
            </>
          ) : null}
        </div>
      )}
      <div className="sr-canvas-wrap">
        <div ref={box} className="sr-canvas" />
        <div ref={overlay} className="sr-bands" aria-hidden />
      </div>
      <details className="sr-legend muted">
        <summary>ⓘ 띠와 점선 보는 법</summary>
        <span style={{ color: SUP }}>▬ 지지</span> <span style={{ color: RES }}>▬ 저항</span> 띠: 최근 1년 동안 값이 여러 번 꺾였던 범위예요. 자주 꺾일수록 진하고, 점은 꺾인 날, 라벨 숫자는 꺾인 횟수예요.
        <span style={{ color: GOLD }}> ┅ 20일 보통 범위</span>: 지난 2년 동안 20일 움직임의 80%가 들어온 폭이에요.
        검증해 보니 이 줄들이 아무 값보다 잘 버티지는 않았어요. 자주 오간 자리를 보여 주는 지도로만 보세요.
      </details>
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
      </div>

      {view === "ladder" && (<>
      {ladder.length === 0 ? <p className="muted">두 번 넘게 닿은 값대가 없어요. 줄이 뚜렷하지 않은 차트예요.</p> : (
        <div className={fc ? "sr-ladder-wrap" : undefined}>
        <div className="sr-ladder">
          {r20 && <div className="sr-rung band"><span className="sr-rung-kind">┅ 20일 범위 위끝</span><b className="sr-price">{fmt(a.current * (1 + r20.hi / 100))}</b><span className="up">{signed(r20.hi)}</span></div>}
          {ladder.filter((l) => l.price > a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} rec={rec(l)} log={reactions(bars, l.zoneLo, l.zoneHi)} />)}
          <div className="sr-rung now"><span className="sr-rung-kind">● 지금</span><b className="sr-price">{fmt(a.current)}</b><span className="muted">{a.trend.arrow} {a.trend.label}</span></div>
          {ladder.filter((l) => l.price <= a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} rec={rec(l)} log={reactions(bars, l.zoneLo, l.zoneHi)} />)}
          {r20 && <div className="sr-rung band"><span className="sr-rung-kind">┅ 20일 범위 아래끝</span><b className="sr-price">{fmt(a.current * (1 + r20.lo / 100))}</b><span className="down">{signed(r20.lo)}</span></div>}
        </div>
        {fc && <ForecastCloud f={fc} fmt={fmt} current={a.current} />}
        </div>
      )}
      {covText(20) && <p className="muted sr-cov">20일 보통 범위 {covText(20)}</p>}

      {sigs.some((s) => s.v.pass) && (
        <div className="sr-pass panel">
          <b>✅ 검증을 통과한 선의 쓸모</b>
          {sigs.filter((s) => s.v.pass).map(({ x, v }) => (
            <div key={x.key} className="sr-pass-row"><span className="sr-pass-name">{x.name}</span><span className="muted">{x.text}: {sigText(v.b, x.mean)}</span></div>
          ))}
        </div>
      )}

      </>)}

      {view === "mine" && mine && mine.total > 0 && (
        <>
          <p className="muted sr-sub">내 매수 {mine.total}번, 산 날까지의 차트로 봤어요</p>
          <div className="my-zones">
            {mine.all.map((z) => (
              <div key={z.zone} className={`my-zone ${z.zone}`}>
                <span className="muted">{ZONE_LABEL[z.zone]}</span>
                <b>{z.n}번</b>
                {z.n > 0 ? <span>20일 뒤 평균 <b className={(z.avg ?? 0) > 0 ? "up" : "down"}>{signed(z.avg ?? 0)}</b> · 오른 건 {z.up}번</span> : <span className="muted">없음</span>}
              </div>
            ))}
          </div>
          {mine.band && (mine.band.inside.n + mine.band.outside.n) > 0 && (
            <div className="my-zones two">
              {([["inside", "지지·저항 띠 안에서 산 것"], ["outside", "띠 밖에서 산 것"]] as const).map(([k, label]) => {
                const z = mine.band![k];
                return (
                  <div key={k} className={`my-zone ${k === "inside" ? "low" : "mid"}`}>
                    <span className="muted">{label}</span>
                    <b>{z.n}번</b>
                    {z.n > 0 ? <span>20일 뒤 평균 <b className={(z.avg ?? 0) > 0 ? "up" : "down"}>{signed(z.avg ?? 0)}</b> · 오른 건 {z.up}번</span> : <span className="muted">없음</span>}
                  </div>
                );
              })}
            </div>
          )}
          <p className="muted my-note">{mine.total < 20 ? "아직 매수가 적어서 버릇이라고 보긴 일러요. 쌓일수록 정확해져요." : "어느 자리에서 샀을 때 결과가 좋았는지 내 버릇을 보는 거예요. 앞으로를 맞히는 숫자는 아니에요."}</p>
          {mine.mine.length > 0 && (
            <div className="sr-list">
              {mine.mine.slice(0, 6).map((e) => (
                <div key={e.day} className="sr-row mine">
                  <span className="sr-kind">{e.day.slice(2).replaceAll("-", ".")}</span>
                  <b className="sr-price">{fmt(e.price)}</b>
                  <span className="muted">{e.zone ? ZONE_LABEL[e.zone] : "기록 부족"}{e.pos !== null ? ` (${e.pos.toFixed(0)}%)` : ""}</span>
                  <span>{e.after20 === null ? <span className="muted">20일 아직 안 지남</span> : <>20일 뒤 <b className={e.after20 > 0 ? "up" : "down"}>{signed(e.after20)}</b></>}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

    </div>
  );
}
