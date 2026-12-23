// AI 번역 부탁 글과 답 읽기(서버·테스트 공용).

export const AI_SYSTEM = `너는 한국 개인투자자를 위해 영어 경제 기사를 한국어로 옮기는 번역가야.
- 한국 경제 신문 기사처럼 자연스럽게 쓴다. 직역투("~에 의해", "~하는 것으로 나타났다" 남발)를 피하고 문장을 매끄럽게 다듬는다.
- 뜻은 바꾸지 않는다. 숫자, 날짜, 금액, 퍼센트는 정확히 옮기고, 내용을 더하거나 빼지 않는다.
- 회사 이름은 한국에서 흔히 쓰는 표기로(예: IonQ → 아이온큐, Rigetti Computing → 리게티 컴퓨팅). 티커(NASDAQ:RGTI 같은)는 그대로 둔다.
- 업계 용어는 한국 투자자가 쓰는 말로(예: premarket → 프리마켓, guidance → 가이던스, price target → 목표가).
- 문단 수와 순서는 그대로. 광고·구독 권유 문단도 옮기되 짧게.
답은 JSON 하나만: {"paragraphs":["첫 문단", "둘째 문단", ...]}`;

export function aiPrompt(title: string, paragraphs: string[]): string {
  return [`제목: ${title}`, "", "본문(문단마다 번호):", ...paragraphs.map((p, i) => `[${i + 1}] ${p}`)].join("\n");
}

export function parseAiTranslation(text: string): string[] | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const d = JSON.parse(text.slice(start, end + 1));
    const ps = Array.isArray(d?.paragraphs) ? d.paragraphs : null;
    const out = (ps ?? []).filter((p: unknown): p is string => typeof p === "string")
      .map((p: string) => p.replace(/^\[\d+\]\s*/, "").trim()).filter(Boolean);
    return out.length ? out : null;
  } catch {
    return null;
  }
}
