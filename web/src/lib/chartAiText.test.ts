import { describe, expect, it } from "vitest";
import { parseGrid, parseLines } from "./chartAiText";

describe("chart ai text", () => {
  it("reads lines", () => {
    expect(parseLines('```json\n{"lines":["a"," b ",""]}\n```')).toEqual(["a", "b"]);
    expect(parseLines("nope")).toBeNull();
    expect(parseLines('{"lines":[]}')).toBeNull();
  });
  it("reads grid and drops unknown tickers", () => {
    const g = parseGrid('{"overall":"전체","items":[{"ticker":"ionq","line":"x"},{"ticker":"ZZZ","line":"y"}]}', ["IONQ", "UBER"]);
    expect(g).toEqual({ overall: "전체", items: { IONQ: "x" } });
  });
});
