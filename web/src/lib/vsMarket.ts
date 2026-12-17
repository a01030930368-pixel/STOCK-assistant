// 수익 달력의 '시장 대비 내 하루'. 코스피는 그날, 나스닥은 한국 날짜 하루 전 뉴욕 장(보유 종목 등락과 같은 기준)으로 맞춰요.
// 비교할 시장은 내 주식 비중대로 섞어요: 국내(ISA 포함) 비중만큼 코스피, 미국 비중만큼 나스닥.

export type Closes = [string, number][]; // [날짜, 종가] 날짜순

export function shiftDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const round2 = (v: number) => Math.round(v * 100) / 100;

// 그날 종가가 있으면 바로 전 종가 대비 %. 휴장이면 null.
export function dayPct(closes: Closes, day: string): number | null {
  const i = closes.findIndex(([d]) => d === day);
  if (i <= 0) return null;
  const prev = closes[i - 1][1];
  return prev > 0 ? round2((closes[i][1] / prev - 1) * 100) : null;
}

// from~to 사이 변화: to 이전 마지막 종가 / from 전날까지의 마지막 종가
export function spanPct(closes: Closes, from: string, to: string): number | null {
  const base = closes.filter(([d]) => d < from).at(-1);
  const last = closes.filter(([d]) => d <= to).at(-1);
  if (!base || !last || last[0] < from || !(base[1] > 0)) return null;
  return round2((last[1] / base[1] - 1) * 100);
}

// 휴장인 쪽은 그날 안 움직인 것(0)으로 쳐요. 둘 다 없으면 null.
export function blend(kr: number | null, us: number | null, krWeight: number): number | null {
  if (kr === null && us === null) return null;
  return round2((kr ?? 0) * krWeight + (us ?? 0) * (1 - krWeight));
}

export type MarketDay = { kospi: number | null; nasdaq: number | null; market: number | null };

export function marketDay(kospi: Closes, nasdaq: Closes, day: string, krWeight: number): MarketDay {
  const k = dayPct(kospi, day);
  const n = dayPct(nasdaq, shiftDay(day, -1));
  return { kospi: k, nasdaq: n, market: blend(k, n, krWeight) };
}

export type MarketMonth = { kospi: number | null; nasdaq: number | null; market: number | null; gap: number | null; wins: number; days: number };

// mine: 그 달 내 수익률, myDays: 그 달 날짜별 내 등락 %(기록 있는 날), from·to: 그 달 첫날·마지막 날(또는 오늘)
export function marketMonth(kospi: Closes, nasdaq: Closes, from: string, to: string, krWeight: number,
  mine: number | null, myDays: [string, number][]): MarketMonth {
  const k = spanPct(kospi, from, to);
  const n = spanPct(nasdaq, shiftDay(from, -1), shiftDay(to, -1));
  const market = blend(k, n, krWeight);
  let wins = 0, days = 0;
  for (const [d, pct] of myDays) {
    const m = marketDay(kospi, nasdaq, d, krWeight).market;
    if (m === null) continue;
    days += 1;
    if (pct > m) wins += 1;
  }
  return { kospi: k, nasdaq: n, market, gap: mine !== null && market !== null ? round2(mine - market) : null, wins, days };
}
