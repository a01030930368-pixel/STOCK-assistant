// 종목 '전문가' 탭: 투자의견 막대, 목표가 범위, 리포트, AI 찬성 vs 걱정.
import { usd, won } from "./format";

export type ExpertReport = {
  day: string | null; firm: string; title: string; opinion: string | null;
  target: number | null; prev?: number | null; action?: string; url: string | null;
};
export type ExpertData = {
  source: "naver" | "yahoo" | null;
  counts: { buy: number; hold: number; sell: number } | null;
  target: { mean: number | null; high: number | null; low: number | null; n: number | null } | null;
  rating: string | null;
  reports: ExpertReport[];
  at?: string;
};
export type ExpertAi = { good: string[]; worry: string[] };

export const money = (v: number, market: string) => (market === "US" ? usd(v) : `${won(v)}원`);

// 목표가 평균이 지금 가격보다 몇 % 위(아래)인지.
export function upside(mean: number | null | undefined, cur: number | null | undefined): number | null {
  if (!mean || !cur) return null;
  return Math.round((mean / cur - 1) * 1000) / 10;
}

// 범위 막대 위 위치(0~100). 범위 밖이면 끝에 붙여요.
export function rangePos(v: number, low: number, high: number): number {
  if (high <= low) return 50;
  return Math.max(0, Math.min(100, ((v - low) / (high - low)) * 100));
}

// 막대 비율(합 100). 0인 칸은 0.
export function shares(c: { buy: number; hold: number; sell: number }) {
  const total = c.buy + c.hold + c.sell;
  if (!total) return { buy: 0, hold: 0, sell: 0, total };
  return { buy: (c.buy / total) * 100, hold: (c.hold / total) * 100, sell: (c.sell / total) * 100, total };
}

export const hasExpert = (d: ExpertData | null) => !!d && (!!d.counts || !!d.target?.mean || d.reports.length > 0);

// 의견 글자 색: 매수 쪽 빨강, 매도 쪽 파랑, 나머지는 기본.
export function opinionTone(o: string | null): "buy" | "sell" | "" {
  if (!o) return "";
  const s = o.toLowerCase();
  if (/sell|underperform|underweight|reduce|매도|비중축소/.test(s)) return "sell";
  if (/trading buy|hold|neutral|중립|보유|market ?perform|sector perform|peer perform|equal/.test(s)) return "";
  if (/buy|outperform|overweight|매수|비중확대/.test(s)) return "buy";
  return "";
}
