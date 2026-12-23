// 뉴스 주소와 '중요' 탭 고르기.

export type NewsAi = { points: string[]; tone: "good" | "bad" | "neutral"; important: boolean; why: string; dup: string | null };

// Finnhub 중간 주소 대신 워커가 찾아 둔 진짜 주소. 못 찾았으면('' 또는 없음) 원래 주소.
export const articleUrl = (url: string, realUrl: string | null | undefined) => (realUrl ? realUrl : url);

// 앱 안에서 한국어로 읽는 주소. 구글 번역 사이트(translate.goog)는 한국에서 막혀 있어요.
export const readerUrl = (url: string) => `/news/read?u=${encodeURIComponent(url)}`;

// AI 요약이 아직 없을 때(Gemini 한도 초과 등) 제목만 보고 고르는 '중요' 기준.
const RULES: [RegExp, string][] = [
  [/\b(earnings|revenue|quarterly results|Q[1-4] (results|loss|profit)|guidance|outlook|forecast)\b|실적|매출|영업이익|가이던스/i, "실적"],
  [/\b(acquir\w*|acquisition|merger|buyout|takeover)\b|인수|합병/i, "인수·합병"],
  [/\b(contract|deal|partnership|agreement|collaborat\w*)\b|수주|계약|제휴|협약|공급/i, "계약·제휴"],
  [/\b(upgrade[sd]?|downgrade[sd]?|price target|initiates?|reiterates?|rating)\b|목표가|투자의견/i, "증권사 의견"],
  [/\b(lawsuit|sues?|sued|probe|investigation|SEC|FDA|DOJ|antitrust|recall)\b|소송|제재|조사|리콜/i, "소송·규제"],
  [/\b(offering|buyback|repurchase|dividend|stock split)\b|유상증자|자사주|배당|액면분할/i, "주주·자금"],
  [/\b(CEO|CFO|chief executive|resign\w*|steps down|appoint\w*)\b|대표이사|사임|선임/i, "경영진"],
  [/\b(launch\w*|unveil\w*|announce[sd]? (new|first)|breakthrough|milestone)\b|신제품|출시|개발 성공/i, "신제품·기술"],
];
const NOT_NEWS = /\b(\d+ (stocks?|reasons|things)|stocks? to (buy|watch|sell)|should you|better buy|is it (too late|time)|what to know|here'?s why)\b|추천주|관련주/i;

export function ruleWhy(title: string): string | null {
  if (NOT_NEWS.test(title)) return null;
  for (const [re, why] of RULES) if (re.test(title)) return why;
  return null;
}

// 중요한 이유: AI가 본 게 있으면 그걸, 없으면 제목 규칙으로.
export function importance(n: { title: string; ai: NewsAi | null }): string | null {
  if (n.ai) return n.ai.important && !n.ai.dup ? n.ai.why || "중요" : null;
  return ruleWhy(n.title);
}

// '중요' 탭: AI가 중요하다고 본 것(같은 사건의 뒤 기사는 빼요). AI가 아직 안 본 기사는 제목 규칙으로.
export function importantOnly<T extends { title: string; ai: NewsAi | null }>(items: T[]): T[] {
  return items.filter((n) => importance(n) !== null);
}

// AI가 아직 안 본 기사의 호재·악재를 제목 단어로 짐작해요. 둘 다 걸리면 중립.
const GOOD = /\b(beats?|tops?|surges?|soars?|jumps?|rall(y|ies)|upgrade[sd]?|raises?|record|wins?|won|approv(al|ed|es)|buyback|outperform\w*)\b|상회|상향|수주|흑자|최대 실적|급등|승인|자사주 (매입|소각)/i;
const BAD = /\b(miss(es|ed)?|falls? short|plunges?|tumbles?|slumps?|sinks?|downgrade[sd]?|cuts?|lawsuit|sued|probe|investigation|recall|layoffs?|dilut\w*|warns?|underperform\w*)\b|하회|하향|적자|급락|소송|제재|유상증자|감자|리콜|경고/i;

export function ruleTone(title: string): NewsAi["tone"] {
  const good = GOOD.test(title);
  const bad = BAD.test(title);
  return good === bad ? "neutral" : good ? "good" : "bad";
}

// 호재·악재: AI가 본 게 있으면 그걸, 없으면 제목 단어로(byRule이 true).
export function toneOf(n: { title: string; ai: NewsAi | null }): { tone: NewsAi["tone"]; byRule: boolean } {
  return n.ai ? { tone: n.ai.tone, byRule: false } : { tone: ruleTone(n.title), byRule: true };
}

export const TONE_WORD: Record<NewsAi["tone"], string> = { good: "호재", bad: "악재", neutral: "" };
