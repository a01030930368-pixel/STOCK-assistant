"use client";
import { useState, type ReactNode } from "react";
import { articleUrl, importance, importantOnly, readerUrl, TONE_WORD, toneOf, type NewsAi } from "@/lib/news";

export type StockNewsItem = {
  url: string; realUrl: string | null; title: string; titleKo: string | null;
  summary: string; summaryKo: string | null; meta: string; ai: NewsAi | null;
};

const HANGUL = /[가-힣]/;

function NewsCard({ n }: { n: StockNewsItem }) {
  const [open, setOpen] = useState(false);
  const english = !HANGUL.test(n.title);
  const real = articleUrl(n.url, n.realUrl);
  // 영어 기사는 앱 안에서 한국어로 번역해 읽어요. 원문은 옆 링크로.
  const href = english ? readerUrl(real) : real;
  const why = importance(n);
  const title = english ? n.titleKo ?? n.title : n.title;
  const points = n.ai?.points ?? [];
  const t = toneOf(n);
  const tone = TONE_WORD[t.tone];
  const fallback = english ? n.summaryKo ?? n.summary : n.summary;
  return (
    <div className="card news-card">
      <div className="news-top">
        {tone && <span className={`news-tone ${t.tone}${t.byRule ? " by-rule" : ""}`} title={t.byRule ? "제목 기준" : undefined}>{tone}</span>}
        {english ? <a href={href}>{title}</a> : <a href={href} target="_blank" rel="noreferrer">{title}</a>}
      </div>
      <div className="muted news-meta">
        {n.meta}
        {english && <> · <a href={real} target="_blank" rel="noreferrer">원문</a></>}
      </div>
      {why && <div className="news-why">⭐ {why}{!n.ai && <span className="muted"> · 제목 기준</span>}</div>}
      {points.length > 0 ? (
        <>
          <button type="button" className="link-toggle news-more" onClick={() => setOpen(!open)}>
            {open ? "▴ 요약 접기" : "▾ 한국어 요약"}
          </button>
          {open && <ul className="news-points">{points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
        </>
      ) : fallback && <div className="muted">{fallback}</div>}
    </div>
  );
}

// 종목 뉴스: 전체 | 중요(AI가 중요하다고 본 것, 같은 사건은 한 번만. AI가 아직 못 본 기사는 제목 기준) | 전문가(증권사 의견).
// important: 지난 1년 치에서 모은 중요 기사(없으면 지금 보이는 기사에서 골라요).
export default function StockNews({ items, important: past, expert }: { items: StockNewsItem[]; important?: StockNewsItem[]; expert: ReactNode }) {
  const important = past ?? importantOnly(items);
  const [tab, setTab] = useState<"all" | "imp" | "pro">("all");
  const shown = tab === "pro" ? [] : tab === "imp" ? important : items;
  return (
    <>
      <h2>뉴스 · 전문가 의견</h2>
      <div className="segment small" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "all"} onClick={() => setTab("all")}>
          전체 {items.length}
        </button>
        <button type="button" role="tab" aria-selected={tab === "imp"} onClick={() => setTab("imp")}>
          중요 {important.length}
        </button>
        <button type="button" role="tab" aria-selected={tab === "pro"} onClick={() => setTab("pro")}>
          전문가
        </button>
      </div>
      {tab === "pro" && expert}
      {tab !== "pro" && items.length === 0 && <p className="muted">아직 뉴스가 없어요. 워커가 1시간마다 가져와요.</p>}
      {tab === "imp" && items.length > 0 && important.length === 0 && (
        <p className="muted">아직 중요한 뉴스로 골라진 게 없어요. 워커가 1시간마다 새 뉴스를 읽고 골라요.</p>
      )}
      {shown.map((n) => <NewsCard key={n.url} n={n} />)}
    </>
  );
}
