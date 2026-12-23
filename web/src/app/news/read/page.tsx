import { query } from "@/lib/db";
import { articleUrl, importance, type NewsAi } from "@/lib/news";
import { getPage } from "@/lib/getPage";
import { articleParagraphs, chunks, translatedParagraphs } from "@/lib/reader";

export const dynamic = "force-dynamic";

type Row = { url: string; real_url: string | null; title: string; title_ko: string | null; source: string;
  summary: string; summary_ko: string | null; ai: NewsAi | null; ticker: string };

const GOOGLE = "https://translate.googleapis.com/translate_a/single";

// 같은 기사를 다시 열면 번역을 또 하지 않게 잠깐 기억해 둬요.
const cache = new Map<string, string[]>();

async function findNews(u: string): Promise<Row | null> {
  // 아무 주소나 받아 오지 않게, 앱이 모은 뉴스 주소만 열어요.
  const rows = await query<Row>(
    `SELECT url, real_url, title, title_ko, source, summary, summary_ko, ai, ticker FROM stock_news
     WHERE url = $1 OR real_url = $1 LIMIT 1`, [u],
  ).catch(() => [] as Row[]);
  return rows[0] ?? null;
}

async function fetchArticle(url: string): Promise<string[]> {
  return articleParagraphs(await getPage(url));
}

async function toKorean(paragraphs: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const group of chunks(paragraphs)) {
    const q = new URLSearchParams({ client: "gtx", sl: "auto", tl: "ko", dt: "t", q: group.join("\n") });
    const res = await fetch(`${GOOGLE}?${q}`, { signal: AbortSignal.timeout(10000), cache: "no-store" });
    if (!res.ok) throw new Error(`번역 ${res.status}`);
    out.push(...(translatedParagraphs(await res.json()) ?? group));
  }
  return out;
}

export default async function ReadPage({ searchParams }: { searchParams: Promise<{ u?: string }> }) {
  const u = (await searchParams).u ?? "";
  const news = u ? await findNews(u) : null;
  if (!news) {
    return <div className="reader"><p className="muted">이 기사를 찾지 못했어요.</p></div>;
  }
  const original = articleUrl(news.url, news.real_url);
  let body = cache.get(original) ?? null;
  let problem = "";
  if (!body) {
    let paragraphs: string[] = [];
    try {
      paragraphs = await fetchArticle(original);
      if (!paragraphs.length) problem = "이 사이트는 본문을 화면에서만 그려서 가져올 수 없어요.";
    } catch (e) {
      problem = `기사를 받아 오지 못했어요(${e instanceof Error ? e.message : "알 수 없음"}).`;
      console.error("기사 받기 실패", new URL(original).hostname, e);
    }
    if (paragraphs.length) {
      try {
        body = await toKorean(paragraphs);
        cache.set(original, body);
        if (cache.size > 40) cache.delete(cache.keys().next().value as string);
      } catch (e) {
        problem = `번역을 불러오지 못했어요(${e instanceof Error ? e.message : "알 수 없음"}). 원문을 그대로 보여 드려요.`;
        console.error("기사 번역 실패", e);
        body = paragraphs;
      }
    }
  }
  const why = importance(news);
  const points = news.ai?.points ?? [];
  return (
    <div className="reader">
      <a className="muted reader-back" href={`/stock/${encodeURIComponent(news.ticker)}`}>‹ {news.ticker}</a>
      <h1>{news.title_ko ?? news.title}</h1>
      <div className="muted reader-meta">
        {news.source} · <a href={original} target="_blank" rel="noreferrer">원문 열기</a>
      </div>
      {why && <div className="news-why">⭐ {why}</div>}
      {points.length > 0 && <ul className="news-points">{points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
      {body && problem && <p className="muted">{problem}</p>}
      {body ? (
        <article className="reader-body">{body.map((p, i) => <p key={i}>{p}</p>)}</article>
      ) : (
        <>
          <p className="muted">{problem} 아래는 기사 요약이에요. 위의 &lsquo;원문 열기&rsquo;로 읽을 수 있어요.</p>
          {(news.summary_ko ?? news.summary) && <p>{news.summary_ko ?? news.summary}</p>}
        </>
      )}
      <p className="muted reader-note">구글 번역으로 옮긴 글이라 어색한 문장이 있을 수 있어요.</p>
    </div>
  );
}
