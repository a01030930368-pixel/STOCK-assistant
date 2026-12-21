import { describe, expect, it } from "vitest";
import { articleUrl, importantOnly, translatedUrl, type NewsAi } from "./news";

describe("뉴스", () => {
  it("articleUrl", () => {
    expect(articleUrl("https://finnhub.io/api/news?id=1", "https://finance.yahoo.com/a.html")).toBe("https://finance.yahoo.com/a.html");
    expect(articleUrl("https://x.com/a", "")).toBe("https://x.com/a");
    expect(articleUrl("https://x.com/a", null)).toBe("https://x.com/a");
  });

  it("translatedUrl", () => {
    expect(translatedUrl("https://finance.yahoo.com/news/nvda-123.html")).toBe(
      "https://finance-yahoo-com.translate.goog/news/nvda-123.html?_x_tr_sl=auto&_x_tr_tl=ko&_x_tr_hl=ko");
    expect(translatedUrl("https://www.my-site.co.kr/a?id=3#top")).toBe(
      "https://www-my--site-co-kr.translate.goog/a?id=3&_x_tr_sl=auto&_x_tr_tl=ko&_x_tr_hl=ko#top");
    expect(translatedUrl("not a url")).toContain("translate.google.com/translate?");
  });

  it("importantOnly", () => {
    const ai = (important: boolean, dup: string | null = null): NewsAi => ({ points: [], tone: "neutral", important, why: "", dup });
    const items = [{ id: 1, ai: ai(true) }, { id: 2, ai: ai(true, "u1") }, { id: 3, ai: ai(false) }, { id: 4, ai: null }];
    expect(importantOnly(items).map((x) => x.id)).toEqual([1]);
  });
});
