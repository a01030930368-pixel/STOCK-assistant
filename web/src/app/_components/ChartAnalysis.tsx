"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { IChartApi, SeriesMarker, Time } from "lightweight-charts";
import type { Candle } from "@/lib/candles";
import type { Mark } from "@/lib/drawings";
import { analyze, gradeMark, LOOKBACK, plainSentence, tolOf, type CheckKey, type CheckStats, type SrLevel } from "@/lib/srLevels";
import { candidates, RULES, verdict, type Half, type Tournament } from "@/lib/srTournament";
import { moveRange, type Coverage, type Range } from "@/lib/moveRange";
import { SIGNALS, sigVerdict, type SigHalf, type Signals } from "@/lib/srSignals";
import { ZONE_LABEL, type BandSplit, type Entry, type Zone } from "@/lib/myEntries";
import { bandNow, bandOpacity, reactions, type Reaction } from "@/lib/srReactions";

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
  const box = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);

  // 오늘 이미 받아 둔 해설이 있으면 바로 보여 줘요(AI는 부르지 않아요).
  useEffect(() => {
    fetch("/chart/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker, peek: true }) })
      .then((r) => r.json()).then((j) => { if (j.lines) setAi({ lines: j.lines }); }).catch(() => undefined);
    fetch("/chart/ai/check").then((r) => r.json()).then((j) => setCheck(j.check ?? null)).catch(() => setCheck(null));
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
  const stats = check && check !== "loading" ? check.stats : undefined;
  const base = rateOf(stats, "아무 값");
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
  const halfText = (h: Half) => (h.rate === null ? "-" : `${h.rate.toFixed(0)}% vs ${h.base?.toFixed(0) ?? "-"}% (${h.n}번)`);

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

  return (
    <div className="sr">
      <div className="sr-headline panel">
        <p>{plainSentence(a, fmt)}</p>
        {now && <p className="sr-now">지금 {now.side === "resistance" ? "저항 " : now.side === "support" ? "지지 " : ""}띠({fmt(now.zoneLo)} ~ {fmt(now.zoneHi)}) 안이에요. 이 범위에서 오늘 어떻게 반응하는지 지켜볼 자리예요.</p>}
        <span className="muted">AI가 아니라 앱이 최근 1년 일봉으로 계산한 거예요.</span>
      </div>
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
      <p className="sr-legend muted">
        <span style={{ color: SUP }}>▬ 지지</span> <span style={{ color: RES }}>▬ 저항</span> 띠: 최근 1년 동안 값이 여러 번 꺾였던 범위(자주 꺾일수록 진해요, 점은 꺾인 날, 라벨의 숫자는 꺾인 횟수) ·
        <span style={{ color: GOLD }}> ┅ 20일 보통 범위</span>: 지난 2년 동안 20일 움직임의 80%가 들어온 폭.
        검증해 보니 이 줄들이 아무 값보다 잘 버티지는 않았어요. 자주 오간 자리를 보여 주는 지도로만 보세요.
      </p>

      <div className="sr-cards">
        <div className="sr-card">
          <span className="muted">지금 흐름</span>
          <b className={`big ${a.trend.dir === "up" ? "up" : a.trend.dir === "down" ? "down" : ""}`}>{a.trend.arrow} {a.trend.label}</b>
          <span className="muted">{a.trend.why}</span>
        </div>
        <div className="sr-card sup">
          <span className="muted">아래로 가장 가까운 지지</span>
          {a.support ? (<>
            <b className="big">{fmt(a.support.zoneLo)} ~ {fmt(a.support.zoneHi)}</b>
            <small className="down">지금보다 {pctRange(a.support)}</small>
            {rec(a.support)}
          </>) : <><b className="big">없음</b><span className="muted">1년 안에 여러 번 닿은 값이 없어요</span></>}
        </div>
        <div className="sr-card res">
          <span className="muted">위로 가장 가까운 저항</span>
          {up ? (<>
            <b className="big">{fmt(up.zoneLo)} ~ {fmt(up.zoneHi)}</b>
            <small className="up">지금보다 {pctRange(up)}</small>
            {rec(up)}
          </>) : <><b className="big">없음</b><span className="muted">1년 안에 여러 번 닿은 값이 없어요</span></>}
        </div>
        <div className="sr-card range">
          <span className="muted">보통 움직이는 폭</span>
          {ranges.length ? ranges.map((r) => (
            <span key={r.h} className="sr-range-row">
              <b>{r.h}일</b> <span className="down">{signed(r.lo)}</span> ~ <span className="up">{signed(r.hi)}</span>
              <span className="muted"> ({fmt(a.current * (1 + r.lo / 100))} ~ {fmt(a.current * (1 + r.hi / 100))})</span>
            </span>
          )) : <span className="muted">2년치 기록이 쌓이면 보여 드려요</span>}
          {ranges.length > 0 && <span className="muted">지난 2년 동안 10번 중 8번은 이 폭 안에서 움직였어요. 방향 예측은 아니에요.</span>}
          {covText(20) && <span className="muted">{covText(20)}</span>}
        </div>
      </div>

      <h3 className="sr-h">가격 사다리 <span className="muted">지금 값이 줄들 사이 어디쯤인지</span></h3>
      {ladder.length === 0 ? <p className="muted">두 번 넘게 닿은 값대가 없어요. 줄이 뚜렷하지 않은 차트예요.</p> : (
        <div className="sr-ladder">
          {r20 && <div className="sr-rung band"><span className="sr-rung-kind">┅ 20일 범위 위끝</span><b className="sr-price">{fmt(a.current * (1 + r20.hi / 100))}</b><span className="up">{signed(r20.hi)}</span></div>}
          {ladder.filter((l) => l.price > a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} rec={rec(l)} log={reactions(bars, l.zoneLo, l.zoneHi)} />)}
          <div className="sr-rung now"><span className="sr-rung-kind">● 지금</span><b className="sr-price">{fmt(a.current)}</b><span className="muted">{a.trend.arrow} {a.trend.label}</span></div>
          {ladder.filter((l) => l.price <= a.current).map((l) => <Rung key={l.price} l={l} fmt={fmt} rec={rec(l)} log={reactions(bars, l.zoneLo, l.zoneHi)} />)}
          {r20 && <div className="sr-rung band"><span className="sr-rung-kind">┅ 20일 범위 아래끝</span><b className="sr-price">{fmt(a.current * (1 + r20.lo / 100))}</b><span className="down">{signed(r20.lo)}</span></div>}
        </div>
      )}

      {sigs.some((s) => s.v.pass) && (
        <div className="sr-pass panel">
          <b>✅ 검증을 통과한 선의 쓸모</b>
          {sigs.filter((s) => s.v.pass).map(({ x, v }) => (
            <div key={x.key} className="sr-pass-row"><span className="sr-pass-name">{x.name}</span><span className="muted">{x.text}: {sigText(v.b, x.mean)}</span></div>
          ))}
        </div>
      )}

      {mine && mine.total > 0 && (
        <>
          <h3 className="sr-h">내가 산 자리 <span className="muted">내 매수 {mine.total}번, 산 날까지의 차트로 봤어요</span></h3>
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
        <p>AI가 아니라 정해진 규칙으로 찾아요. 앞뒤 5봉 중 가장 높은(낮은) 꼭짓점을 모아, 값이 이 종목 하루 흔들림의 절반 안에 모인 곳을 한 줄로 묶어요. 두 번 넘게 닿아야 줄이 돼요. 아래 검증에서 이 줄들(그리고 다른 규칙 12개)은 아무 값보다 잘 버티지 않았어요. 그래서 강·중·약 같은 등급은 빼고, 자주 오간 자리를 보여 주는 지도로만 써요.</p>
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
        {fastResults.length > 0 && (
          <>
            <p><b>바로 다음 며칠 시험</b>: 위와 같은 줄인데, 열흘 안에 닿은 줄만 보고 닿은 뒤 3일 안에 튕겼는지 셌어요(일봉 마감 기준). 통과 기준은 위와 같아요.</p>
            <div className="table-wrap">
              <table className="sr-check">
                <thead><tr><th>규칙</th><th>무리 1 (3일 안에 튕김 vs 아무 값)</th><th>무리 2</th><th>통과</th></tr></thead>
                <tbody>
                  {fastResults.map(({ r, v }) => (
                    <tr key={r.key}><td title={r.text}>{r.name}</td><td>{halfText(v.a)}</td><td>{halfText(v.b)}</td><td>{v.pass ? "✅" : "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {sigs.length > 0 && (
          <>
            <p><b>선의 다른 쓸모 시험</b>: 튕김 말고 다른 걸 맞히는지 같은 방법(두 무리, 비교 대상과 견주기)으로 시험했어요.</p>
            <div className="table-wrap">
              <table className="sr-check">
                <thead><tr><th>시험</th><th>무리 1 (선 vs 비교)</th><th>무리 2</th><th>통과</th></tr></thead>
                <tbody>
                  {sigs.map(({ x, v }) => (
                    <tr key={x.key}><td title={x.text}>{x.name}</td><td>{sigText(v.a, x.mean)}</td><td>{sigText(v.b, x.mean)}</td><td>{v.pass ? "✅" : "–"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">돌파·이탈은 20일 뒤 평균 수익률(비교: 선 없이 거래량 많이 오르거나 내린 날), 멈칫은 닿은 뒤 5일 동안 평소보다 덜 흔들린 비율, 손절은 20일 안에 걸린 비율(비교: 같은 거리에 둔 손절, 낮을수록 좋아요), 52주 고점 근처는 20일 뒤 평균 수익률(비교: 고점에서 먼 날)이에요.</p>
          </>
        )}
      </details>
    </div>
  );
}
