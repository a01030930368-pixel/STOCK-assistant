// 무료 Gemini를 부르는 공통 함수(서버 전용). lite 모델은 쓰지 않아요.
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/";

export class AiBusy extends Error {}

export function geminiModels(): string[] {
  const set = (process.env.AI_MODEL ?? "").trim();
  const first = set.startsWith("gemini") && !set.includes("lite") ? set : "gemini-flash-latest";
  return [...new Set([first, "gemini-flash-latest", "gemini-pro-latest"])];
}

// JSON으로 답을 받아 parse가 읽어 낸 값을 돌려줘요. 붐비면(429·5xx) 다음 모델로 넘어가고, 다 붐비면 AiBusy.
export async function geminiJson<T>(system: string, prompt: string, parse: (text: string) => T | null): Promise<{ value: T; model: string }> {
  const key = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!key) throw new AiBusy("AI 키가 없어요(.env의 GEMINI_API_KEY)");
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: 8192, responseMimeType: "application/json", temperature: 0.4 },
  };
  let busy = false;
  for (const model of geminiModels()) {
    let res: Response;
    try {
      res = await fetch(`${GEMINI}${model}:generateContent`, {
        method: "POST", headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(90000), cache: "no-store",
      });
    } catch {
      busy = true;
      continue;
    }
    if (res.status === 429 || res.status >= 500) { busy = true; continue; }
    if (!res.ok) throw new Error(`AI 오류 ${res.status}`);
    const json = await res.json();
    const parts = json?.candidates?.[0]?.content?.parts ?? [];
    const text = parts.filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text ?? "").join("");
    const value = parse(text);
    if (value === null) throw new Error("AI 답을 읽지 못했어요");
    return { value, model };
  }
  throw busy ? new AiBusy("AI가 붐비거나 오늘 무료 한도가 찼어요. 조금 뒤에 다시 눌러 주세요") : new Error("AI 호출 실패");
}
