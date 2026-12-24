import { describe, expect, it } from "vitest";
import { articleUrl, importance, importantOnly, readerUrl, ruleTone, ruleWhy, toneOf, type NewsAi } from "./news";
import { articleParagraphs, chunks, translatedParagraphs } from "./reader";

describe("뉴스", () => {
  it("articleUrl", () => {
    expect(articleUrl("https://finnhub.io/api/news?id=1", "https://finance.yahoo.com/a.html")).toBe("https://finance.yahoo.com/a.html");
    expect(articleUrl("https://x.com/a", "")).toBe("https://x.com/a");
    expect(articleUrl("https://x.com/a", null)).toBe("https://x.com/a");
  });

  it("readerUrl", () => {
    expect(readerUrl("https://finance.yahoo.com/news/a.html?x=1")).toBe("/news/read?u=https%3A%2F%2Ffinance.yahoo.com%2Fnews%2Fa.html%3Fx%3D1");
  });

  it("importantOnly: AI가 본 건 AI대로, 안 본 건 제목 규칙으로", () => {
    const ai = (important: boolean, dup: string | null = null): NewsAi => ({ points: [], tone: "neutral", important, why: "", dup });
    const items = [
      { id: 1, title: "x", ai: ai(true) }, { id: 2, title: "x", ai: ai(true, "u1") }, { id: 3, title: "IonQ earnings beat", ai: ai(false) },
      { id: 4, title: "IonQ wins $50M Air Force contract", ai: null }, { id: 5, title: "Why IonQ stock moved today", ai: null },
    ];
    expect(importantOnly(items).map((x) => x.id)).toEqual([1, 4]);
    expect(importance(items[3])).toBe("계약·제휴");
  });

  it("ruleWhy", () => {
    expect(ruleWhy("IonQ Q3 results top estimates")).toBe("실적");
    expect(ruleWhy("Analyst upgrades Intel to Buy")).toBe("증권사 의견");
    expect(ruleWhy("IonQ to acquire Oxford Ionics")).toBe("인수·합병");
    expect(ruleWhy("3 Quantum Stocks to Buy Before 2027")).toBeNull();
    expect(ruleWhy("Stocks drift as investors wait")).toBeNull();
  });

  it("ruleTone: 제목 단어로 호재·악재", () => {
    expect(ruleTone("IonQ Q3 results top estimates")).toBe("good");
    expect(ruleTone("Analyst downgrades Intel, cuts price target")).toBe("bad");
    expect(ruleTone("아이온큐, 3분기 매출 예상 상회")).toBe("good");
    expect(ruleTone("두산에너빌리티 영업이익 시장 기대 하회")).toBe("bad");
    expect(ruleTone("IonQ beats on revenue but misses on EPS")).toBe("neutral");
    expect(ruleTone("IonQ to present at conference")).toBe("neutral");
    expect(toneOf({ title: "IonQ surges", ai: null })).toEqual({ tone: "good", byRule: true });
    const ai: NewsAi = { points: [], tone: "bad", important: false, why: "", dup: null };
    expect(toneOf({ title: "IonQ surges", ai })).toEqual({ tone: "bad", byRule: false });
  });

  it("기사 문단 고르기와 번역 묶음", () => {
    const html = `<nav><p>Menu menu menu menu menu menu menu menu menu menu</p></nav><p>Short.</p>
      <p>IonQ said on Tuesday it had signed a contract worth &amp; more than <b>$50 million</b>.</p>
      <script>var x = "<p>not this paragraph at all, it is inside a script tag</p>"</script>
      <p>IonQ said on Tuesday it had signed a contract worth &amp; more than <b>$50 million</b>.</p>`;
    expect(articleParagraphs(html)).toEqual(["IonQ said on Tuesday it had signed a contract worth & more than $50 million ."]);
    expect(chunks(["a".repeat(800), "b".repeat(800), "c"], 1500).map((c) => c.length)).toEqual([1, 2]);
    expect(translatedParagraphs([[["첫 문단\n", "First\n"], ["둘째 문단", "Second"]]])).toEqual(["첫 문단", "둘째 문단"]);
    expect(translatedParagraphs({})).toBeNull();
  });
});

describe("제목 규칙 다듬기", () => {
  it("시황·특징주는 중요로 안 골라요", () => {
    expect(ruleWhy("[특징주] 삼성전자, 실적 발표 앞두고 상승")).toBeNull();
    expect(ruleWhy("Stock market today: Dow, S&P 500 rise as Nvidia earnings loom")).toBeNull();
    expect(ruleWhy("Nvidia Q3 results beat estimates")).toBe("실적");
  });
  it("같은 소식을 여러 언론이 내면 하나만 남겨요", () => {
    const items = [
      { title: "IonQ wins $50 million contract with US Air Force", ai: null },
      { title: "IonQ wins $50M contract with U.S. Air Force", ai: null },
      { title: "IonQ announces CEO Peter Chapman steps down", ai: null },
    ];
    expect(importantOnly(items).map((n) => n.title)).toEqual([items[0].title, items[2].title]);
  });
});
