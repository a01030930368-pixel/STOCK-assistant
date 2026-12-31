import Link from "next/link";

const VIEWS = [
  ["home", "/", "보유 종목"], ["weights", "/weights", "비중"], ["daily", "/daily", "달력"], ["crisis", "/crisis", "위기 리허설"], ["losses", "/losses", "손실 원인"], ["year", "/year", "한 해 결산"],
] as const;
export type PortfolioView = (typeof VIEWS)[number][0];

// 포트폴리오(잔고) 화면들 위의 보기 줄
export default function PortfolioNav({ on }: { on: PortfolioView }) {
  return (
    <nav className="segment portfolio-nav" aria-label="포트폴리오 보기">
      {VIEWS.map(([id, href, label]) => <Link key={id} href={href} aria-current={id === on ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
