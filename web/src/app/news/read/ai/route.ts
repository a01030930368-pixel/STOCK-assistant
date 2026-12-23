import { NextResponse } from "next/server";
import { articleUrl } from "@/lib/news";
import { AiBusy, aiKorean, findNews, paragraphsOf, savedAiKorean } from "@/lib/newsRead";

export const dynamic = "force-dynamic";

// 기사 화면이 열린 뒤 부르는 AI 번역. 결과는 저장해 두고 다음부터 바로 보여 줘요.
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams.get("u") ?? "";
  const news = u ? await findNews(u) : null;
  if (!news) return NextResponse.json({ error: "기사를 찾지 못했어요" }, { status: 404 });
  const original = articleUrl(news.url, news.real_url);
  const saved = await savedAiKorean(original);
  if (saved) return NextResponse.json({ paragraphs: saved });
  try {
    const paragraphs = await paragraphsOf(original);
    if (!paragraphs.length) return NextResponse.json({ error: "본문이 없어요" }, { status: 422 });
    return NextResponse.json({ paragraphs: await aiKorean(original, news.title, paragraphs) });
  } catch (e) {
    console.error("AI 번역 실패", e instanceof Error ? e.message : e);
    const busy = e instanceof AiBusy;
    return NextResponse.json({ error: busy ? e.message : "AI 번역에 실패했어요", busy }, { status: busy ? 429 : 500 });
  }
}
