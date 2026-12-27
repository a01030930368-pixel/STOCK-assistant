import { NextResponse } from "next/server";
import { AiBusy } from "@/lib/gemini";
import { gridAi, stockAi, TICKER } from "@/lib/chartAi";

export const dynamic = "force-dynamic";

// 차트 AI 해설. {ticker}면 한 종목, {tickers}면 바둑판 전체를 AI 한 번으로. peek이면 저장된 것만 봐요(AI를 부르지 않음).
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({})) as { ticker?: unknown; tickers?: unknown; peek?: unknown };
  const peek = body.peek === true;
  try {
    if (typeof body.ticker === "string") {
      const t = body.ticker.toUpperCase();
      if (!TICKER.test(t)) return NextResponse.json({ error: "종목코드가 이상해요" }, { status: 400 });
      return NextResponse.json({ lines: await stockAi(t, peek) });
    }
    if (Array.isArray(body.tickers)) {
      const list = body.tickers.filter((x): x is string => typeof x === "string").map((x) => x.toUpperCase());
      return NextResponse.json({ grid: await gridAi(list, peek) });
    }
    return NextResponse.json({ error: "종목이 없어요" }, { status: 400 });
  } catch (e) {
    console.error("차트 AI 해설 실패", e instanceof Error ? e.message : e);
    const busy = e instanceof AiBusy;
    return NextResponse.json({ error: e instanceof Error ? e.message : "AI 해설에 실패했어요", busy }, { status: busy ? 429 : 500 });
  }
}
