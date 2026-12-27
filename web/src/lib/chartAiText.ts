// 차트 AI 해설에 쓰는 말투 규칙과 답 읽기(서버·테스트 공용, DB 없음).
export const CHART_SYSTEM = `당신은 주식 차트를 처음 배우는 사람에게 설명하는 선생님입니다.
- 앱이 규칙으로 계산한 숫자만 근거로 씁니다. 목록에 없는 숫자, 뉴스, 실적, 목표가는 지어내지 않습니다.
- 사라/팔라/지금이 기회 같은 매수·매도 권유를 하지 않습니다. "이 줄을 지키는지 보세요"처럼 지켜볼 점만 말합니다.
- 지지·저항 줄은 571종목 검증에서 아무 값보다 잘 버티지 않았습니다. 줄을 "버틸 것", "받쳐 줄 것"처럼 예측하는 말로 쓰지 말고, "과거에 자주 오간 값"으로만 말합니다.
- 흔들림 범위는 지난 움직임의 폭일 뿐 방향 예측이 아니라고 말합니다.
- 쉬운 한국어 존댓말(~요체), 문장은 짧게.`;

export function stockPrompt(facts: string): string {
  return `아래는 앱이 일봉 1년치로 계산한 차트 사실입니다.\n\n${facts}\n\n` +
    `JSON으로만 답하세요: {"lines": ["문장", ...]}\n` +
    `lines는 3~5문장: 1) 지금 흐름 2) 위아래로 가장 가까운, 과거에 자주 오간 값 3) 흔들림 범위로 볼 때 그 값이 가까운 편인지 먼 편인지 4) 사용자가 그은 선이 있으면 그 사실.`;
}

export function gridPrompt(facts: { ticker: string; facts: string }[]): string {
  return `아래는 앱이 계산한 여러 종목의 차트 사실입니다.\n\n` +
    facts.map((f) => `[${f.ticker}]\n${f.facts}`).join("\n\n") +
    `\n\nJSON으로만 답하세요: {"overall": "전체를 훑은 한두 문장", "items": [{"ticker": "티커", "line": "그 종목 한 문장"}]}\n` +
    `items는 위 종목마다 하나씩, 티커는 대괄호 안 글자 그대로. 한 문장에 흐름과 가장 가까운 줄을 담으세요.`;
}

function jsonOf(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(t); } catch { return null; }
}

export function parseLines(text: string): string[] | null {
  const j = jsonOf(text) as { lines?: unknown } | null;
  const raw: unknown[] = Array.isArray(j?.lines) ? j.lines : [];
  const lines = raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  return lines.length ? lines.slice(0, 6) : null;
}

export type GridAi = { overall: string; items: Record<string, string> };
export function parseGrid(text: string, tickers: string[]): GridAi | null {
  const j = jsonOf(text) as { overall?: unknown; items?: unknown } | null;
  if (!j) return null;
  const items: Record<string, string> = {};
  const want = new Set(tickers);
  if (Array.isArray(j.items)) for (const it of j.items as { ticker?: unknown; line?: unknown }[]) {
    const t = typeof it?.ticker === "string" ? it.ticker.trim().toUpperCase() : "";
    if (want.has(t) && typeof it.line === "string" && it.line.trim()) items[t] = it.line.trim();
  }
  const overall = typeof j.overall === "string" ? j.overall.trim() : "";
  return overall || Object.keys(items).length ? { overall, items } : null;
}
