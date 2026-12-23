import { articleUrl, importance } from "@/lib/news";
import { findNews, googleKorean, paragraphsOf, savedAiKorean } from "@/lib/newsRead";
import ReaderBody from "./ReaderBody";

export const dynamic = "force-dynamic";

export default async function ReadPage({ searchParams }: { searchParams: Promise<{ u?: string }> }) {
  const u = (await searchParams).u ?? "";
  const news = u ? await findNews(u) : null;
  if (!news) {
    return <div className="reader"><p className="muted">이 기사를 찾지 못했어요.</p></div>;
  }
  const original = articleUrl(news.url, news.real_url);
  let body: string[] | null = await savedAiKorean(original);
  const polished = body !== null;
  let problem = "";
  if (!body) {
    let paragraphs: string[] = [];
    try {
      paragraphs = await paragraphsOf(original);
      if (!paragraphs.length) problem = "이 사이트는 본문을 화면에서만 그려서 가져올 수 없어요.";
    } catch (e) {
      problem = `기사를 받아 오지 못했어요(${e instanceof Error ? e.message : "알 수 없음"}).`;
      console.error("기사 받기 실패", new URL(original).hostname, e);
    }
    if (paragraphs.length) {
      try {
        body = await googleKorean(original, paragraphs);
      } catch (e) {
        problem = `번역을 불러오지 못했어요(${e instanceof Error ? e.message : "알 수 없음"}). 원문을 그대로 보여 드려요.`;
        console.error("기사 번역 실패", e);
        body = paragraphs;
      }
    }
  }
  const canPolish = Boolean((process.env.GEMINI_API_KEY ?? "").trim());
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
        <ReaderBody u={u} initial={body} polished={polished} canPolish={canPolish} />
      ) : (
        <>
          <p className="muted">{problem} 아래는 기사 요약이에요. 위의 &lsquo;원문 열기&rsquo;로 읽을 수 있어요.</p>
          {(news.summary_ko ?? news.summary) && <p>{news.summary_ko ?? news.summary}</p>}
        </>
      )}
    </div>
  );
}
