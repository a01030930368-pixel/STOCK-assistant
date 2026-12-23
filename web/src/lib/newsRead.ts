// 앱 안 기사 화면의 서버 쪽 일: 기사 찾기, 본문 받기, 번역(구글 기계 번역 → AI가 다듬은 번역).
import { query } from "@/lib/db";
import { getPage } from "@/lib/getPage";
import type { NewsAi } from "@/lib/news";
import { articleParagraphs, chunks, translatedParagraphs } from "@/lib/reader";
import { aiPrompt, parseAiTranslation, AI_SYSTEM } from "@/lib/aiTranslate";

export type NewsRow = { url: string; real_url: string | null; title: string; title_ko: string | null; source: string;
  summary: string; summary_ko: string | null; ai: NewsAi | null; ticker: string };

const GOOGLE = "https://translate.googleapis.com/translate_a/single";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/";

// 같은 기사를 다시 열면 본문·기계 번역을 또 받지 않게 잠깐 기억해 둬요.
const paragraphCache = new Map<string, string[]>();
const googleCache = new Map<string, string[]>();

function remember(map: Map<string, string[]>, key: string, value: string[]) {
  map.set(key, value);
  if (map.size > 40) map.delete(map.keys().next().value as string);
}

export async function findNews(u: string): Promise<NewsRow | null> {
  // 아무 주소나 받아 오지 않게, 앱이 모은 뉴스 주소만 열어요.
  const rows = await query<NewsRow>(
    `SELECT url, real_url, title, title_ko, source, summary, summary_ko, ai, ticker FROM stock_news
     WHERE url = $1 OR real_url = $1 LIMIT 1`, [u],
  ).catch(() => [] as NewsRow[]);
  return rows[0] ?? null;
}

export async function paragraphsOf(url: string): Promise<string[]> {
  const hit = paragraphCache.get(url);
  if (hit) return hit;
  const out = articleParagraphs(await getPage(url));
  if (out.length) remember(paragraphCache, url, out);
  return out;
}

export async function googleKorean(url: string, paragraphs: string[]): Promise<string[]> {
  const hit = googleCache.get(url);
  if (hit) return hit;
  const out: string[] = [];
  for (const group of chunks(paragraphs)) {
    const q = new URLSearchParams({ client: "gtx", sl: "auto", tl: "ko", dt: "t", q: group.join("\n") });
    const res = await fetch(`${GOOGLE}?${q}`, { signal: AbortSignal.timeout(10000), cache: "no-store" });
    if (!res.ok) throw new Error(`번역 ${res.status}`);
    out.push(...(translatedParagraphs(await res.json()) ?? group));
  }
  remember(googleCache, url, out);
  return out;
}

// 저장해 둔 AI 번역(한 번 다듬은 기사는 다시 AI를 부르지 않아요).
export async function savedAiKorean(url: string): Promise<string[] | null> {
  const rows = await query<{ body: string[] }>("SELECT body FROM news_reads WHERE url = $1", [url]).catch(() => []);
  return rows[0]?.body ?? null;
}

// 무료 Gemini로 자연스러운 한국어 기사체로 다듬어요. lite 모델은 쓰지 않아요.
function geminiModels(): string[] {
  const set = (process.env.AI_MODEL ?? "").trim();
  const first = set.startsWith("gemini") && !set.includes("lite") ? set : "gemini-flash-latest";
  return [...new Set([first, "gemini-flash-latest", "gemini-pro-latest"])];
}

export class AiBusy extends Error {}

export async function aiKorean(url: string, title: string, paragraphs: string[]): Promise<string[]> {
  const key = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!key) throw new AiBusy("AI 키가 없어요");
  const body = {
    systemInstruction: { parts: [{ text: AI_SYSTEM }] },
    contents: [{ role: "user", parts: [{ text: aiPrompt(title, paragraphs) }] }],
    generationConfig: { maxOutputTokens: 16384, responseMimeType: "application/json" },
  };
  let busy = false;
  for (const model of geminiModels()) {
    let res: Response;
    try {
      res = await fetch(`${GEMINI}${model}:generateContent`, {
        method: "POST", headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(120000), cache: "no-store",
      });
    } catch {
      busy = true;
      continue;
    }
    if (res.status === 429 || res.status >= 500) { busy = true; continue; }
    if (!res.ok) throw new Error(`AI 번역 오류 ${res.status}`);
    const json = await res.json();
    const parts = json?.candidates?.[0]?.content?.parts ?? [];
    const text = parts.filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text ?? "").join("");
    const out = parseAiTranslation(text);
    if (!out) throw new Error("AI 번역 답을 읽지 못했어요");
    await query(
      `INSERT INTO news_reads (url, body, model) VALUES ($1, $2, $3)
       ON CONFLICT (url) DO UPDATE SET body = EXCLUDED.body, model = EXCLUDED.model, created_at = now()`,
      [url, JSON.stringify(out), model],
    ).catch(() => undefined);
    return out;
  }
  throw busy ? new AiBusy("AI가 붐비거나 오늘 무료 한도가 찼어요") : new Error("AI 번역 실패");
}
