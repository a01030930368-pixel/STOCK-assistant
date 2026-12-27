import { NextResponse } from "next/server";
import { checkStats } from "@/lib/chartAi";

export const dynamic = "force-dynamic";

// 지지·저항 규칙의 과거 검증 성적(AI 없음). 일주일에 한 번 계산하고 저장해 둬요.
export async function GET() {
  try {
    return NextResponse.json({ check: await checkStats() });
  } catch (e) {
    console.error("지지·저항 검증 실패", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "검증을 못 했어요" }, { status: 500 });
  }
}
