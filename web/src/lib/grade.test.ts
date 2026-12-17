import { describe, expect, it } from "vitest";
import { gradeCards, verdictStatus, type Grade, type Thesis } from "./thesis";

const t = (id: number, status: Thesis["status"]) => ({ id, status } as Thesis);

describe("가설 채점 카드", () => {
  it("지금 상태를 붙이고, 맞음·틀림·아직 순서로, 지워진 가설은 빼요", () => {
    const grades: Grade[] = [
      { thesis: 1, title: "a", prev: "watch", verdict: "wait", evidence: [] },
      { thesis: 2, title: "b", prev: "ok", verdict: "right", evidence: ["x"] },
      { thesis: 3, title: "c", prev: "bad", verdict: "wrong", evidence: [] },
      { thesis: 4, title: "gone", prev: "watch", verdict: "right", evidence: [] },
    ];
    const cards = gradeCards(grades, [t(1, "watch"), t(2, "right"), t(3, "ok")]);
    expect(cards.map((c) => [c.thesis, c.status])).toEqual([[2, "right"], [3, "ok"], [1, "watch"]]);
  });

  it("verdictStatus", () => {
    expect(verdictStatus("right", "ok")).toBe("right");
    expect(verdictStatus("wait", "bad")).toBe("bad");
    expect(verdictStatus("wait", "right")).toBe("watch");
  });
});
