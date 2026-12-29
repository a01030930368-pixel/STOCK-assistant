import { NextResponse } from "next/server";
import { forecastFor, TICKER } from "@/lib/chartAi";

export const dynamic = "force-dynamic";

// 가격 예상 확률(AI 없음). 표는 일주일에 한 번 만들고, 종목마다 지금 상황으로 바로 계산해요.
export async function GET(req: Request) {
  const t = (new URL(req.url).searchParams.get("t") ?? "").toUpperCase();
  if (!TICKER.test(t)) return NextResponse.json({ error: "종목이 이상해요" }, { status: 400 });
  try {
    return NextResponse.json({ forecast: await forecastFor(t) });
  } catch (e) {
    console.error("가격 예상 실패", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "예상을 못 했어요" }, { status: 500 });
  }
}
