import { describe, expect, it } from "vitest";
import { aiPrompt, parseAiTranslation } from "./aiTranslate";

describe("AI 번역", () => {
  it("문단마다 번호를 붙여 보내요", () => {
    expect(aiPrompt("Title", ["A", "B"])).toBe("제목: Title\n\n본문(문단마다 번호):\n[1] A\n[2] B");
  });
  it("답 읽기", () => {
    expect(parseAiTranslation('```json\n{"paragraphs":["[1] 아이온큐가 4% 내렸다.", "둘째", 3, ""]}\n```')).toEqual(["아이온큐가 4% 내렸다.", "둘째"]);
    expect(parseAiTranslation("몰라요")).toBeNull();
    expect(parseAiTranslation('{"paragraphs":[]}')).toBeNull();
  });
});
