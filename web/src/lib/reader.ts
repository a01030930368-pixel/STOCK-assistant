// 영어 기사를 앱 안에서 한국어로 읽기. 구글 번역 사이트(translate.goog)는 한국에서 막혀서
// 기사 본문을 직접 받아 문단만 골라 번역해 보여 줘요.

const DROP = /<(script|style|noscript|svg|header|footer|nav|aside|form|figure|button)\b[\s\S]*?<\/\1>/gi;
const P = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
const TAG = /<[^>]+>/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function unescapeHtml(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// 기사 HTML에서 본문 문단만. 짧은 문단(메뉴·저작권·사진 설명)과 같은 문단은 빼요.
export function articleParagraphs(html: string, maxChars = 9000): string[] {
  const page = (html || "").replace(DROP, " ");
  const out: string[] = [];
  let size = 0;
  for (const m of page.matchAll(P)) {
    const t = unescapeHtml(m[1].replace(TAG, " ")).replace(/\s+/g, " ").trim();
    if (t.length < 40 || out.includes(t)) continue;
    out.push(t);
    size += t.length;
    if (size >= maxChars) break;
  }
  return out;
}

// 번역 주소 길이 제한 때문에 문단을 몇 개씩 묶어요(문단 경계는 줄바꿈).
export function chunks(paragraphs: string[], max = 1500): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let size = 0;
  for (const p of paragraphs) {
    const piece = p.length > max ? p.slice(0, max) : p;
    if (cur.length && size + piece.length > max) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(piece);
    size += piece.length + 1;
  }
  if (cur.length) out.push(cur);
  return out;
}

// 구글 번역 응답 [[["번역", "원문", ...], ...], ...]을 이어 붙이고 줄바꿈으로 문단을 다시 나눠요.
export function translatedParagraphs(json: unknown): string[] | null {
  if (!Array.isArray(json) || !Array.isArray(json[0])) return null;
  const text = (json[0] as unknown[])
    .map((part) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : ""))
    .join("");
  const lines = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  return lines.length ? lines : null;
}
