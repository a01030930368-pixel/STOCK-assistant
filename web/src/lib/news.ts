// 뉴스 주소와 '중요' 탭 고르기.

export type NewsAi = { points: string[]; tone: "good" | "bad" | "neutral"; important: boolean; why: string; dup: string | null };

// Finnhub 중간 주소 대신 워커가 찾아 둔 진짜 주소. 못 찾았으면('' 또는 없음) 원래 주소.
export const articleUrl = (url: string, realUrl: string | null | undefined) => (realUrl ? realUrl : url);

// 구글 번역 프록시 주소(예: finance-yahoo-com.translate.goog). 예전 translate.google.com/translate?u= 방식은
// 중간 주소를 거치는 기사에서 오류가 나서 이 방식으로 바꿨어요. 이상한 주소면 예전 방식으로.
export function translatedUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("not web");
    const host = u.hostname.replaceAll("-", "--").replaceAll(".", "-");
    const q = new URLSearchParams(u.search);
    q.set("_x_tr_sl", "auto");
    q.set("_x_tr_tl", "ko");
    q.set("_x_tr_hl", "ko");
    return `https://${host}.translate.goog${u.pathname}?${q.toString()}${u.hash}`;
  } catch {
    return `https://translate.google.com/translate?sl=auto&tl=ko&u=${encodeURIComponent(url)}`;
  }
}

// '중요' 탭: AI가 중요하다고 본 것 중 같은 사건의 뒤 기사는 빼요.
export function importantOnly<T extends { ai: NewsAi | null }>(items: T[]): T[] {
  return items.filter((n) => n.ai?.important && !n.ai.dup);
}

export const TONE_WORD: Record<NewsAi["tone"], string> = { good: "호재", bad: "악재", neutral: "" };
