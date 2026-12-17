import { describe, expect, it } from "vitest";
import { ago, freshness, kst } from "./freshness";

const now = new Date("2026-12-17T06:00:00Z"); // 15:00 KST
const min = (m: number) => new Date(now.getTime() - m * 60000);

describe("freshness", () => {
  it("ago", () => {
    expect(ago(now, min(0.5))).toBe("방금");
    expect(ago(now, min(3))).toBe("3분 전");
    expect(ago(now, min(125))).toBe("2시간 전");
    expect(ago(now, min(60 * 50))).toBe("2일 전");
  });

  it("kst", () => {
    expect(kst(new Date("2026-12-16T21:10:00Z"))).toBe("12/17 06:10");
    expect(kst(new Date("2026-12-16T15:05:00Z"))).toBe("12/17 00:05");
  });

  it("장중에 모두 최신이면 초록", () => {
    const f = freshness(now, min(3), min(1), { at: min(0.2).toISOString(), open: true });
    expect(f).toMatchObject({ tone: "ok", text: "잔고 3분 전 · 시세 1분 전", warn: null });
  });

  it("장 밖에서 오래된 잔고는 정상", () => {
    const f = freshness(now, min(300), null, { at: min(1).toISOString(), open: false });
    expect(f.tone).toBe("closed");
    expect(f.warn).toBeNull();
    expect(f.text).toBe("장 마감 · 10:00 잔고");
  });

  it("장중에 잔고가 멈추면 경고", () => {
    const f = freshness(now, min(180), null, { at: min(1).toISOString(), open: true });
    expect(f.tone).toBe("bad");
    expect(f.warn).toContain("3시간째 안 바뀌었어요");
    expect(f.detail).toContain("12/17 12:00");
  });

  it("워커가 멈추면 장 밖이어도 경고", () => {
    const f = freshness(now, min(600), null, { at: min(540).toISOString(), open: false });
    expect(f.tone).toBe("bad");
    expect(f.warn).toContain("9시간째 멈춰 있어요");
    expect(f.text).toBe("잔고 10시간 전 · PC 확인");
  });

  it("워커 기록이 아직 없으면(업데이트 전) 시각만", () => {
    expect(freshness(now, min(5), null, null)).toMatchObject({ tone: "ok", text: "잔고 5분 전", warn: null });
  });
});
