import { NextResponse } from "next/server";
import { mineFor, TICKER } from "@/lib/chartAi";

export const dynamic = "force-dynamic";

// 내가 산 자리(AI 없음): 이 종목 매수 목록 + 전체 매수를 산 자리별로 묶은 결과
export async function GET(req: Request) {
  const t = (new URL(req.url).searchParams.get("t") ?? "").toUpperCase();
  if (!TICKER.test(t)) return NextResponse.json({ error: "종목코드가 이상해요" }, { status: 400 });
  try {
    return NextResponse.json(await mineFor(t));
  } catch (e) {
    console.error("내가 산 자리 계산 실패", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "계산을 못 했어요" }, { status: 500 });
  }
}
