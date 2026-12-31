// 메모의 '다시 볼 날'. 글에 적은 날짜(1/4, 1/6~1/9, 1월 4일, 2027-01-04)를 찾아 고를 수 있게 해 줘요.
import { validDay } from "./books";

export const REVISIT_MAX = 8;
export type Verdict = "right" | "wrong" | "half";
export const VERDICTS: { key: Verdict; label: string }[] = [
  { key: "right", label: "맞았어요" }, { key: "half", label: "반반" }, { key: "wrong", label: "틀렸어요" },
];
export const isVerdict = (v: unknown): v is Verdict => v === "right" || v === "wrong" || v === "half";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

// 월·일만 적었으면 메모 날짜 이후 처음 오는 그날로 봐요(12월 메모의 1/4는 다음 해).
function upcoming(m: number, d: number, from: string): string | null {
  const y = Number(from.slice(0, 4));
  for (const year of [y, y + 1]) {
    const day = ymd(year, m, d);
    if (validDay(day) && day > from) return day;
  }
  return null;
}

// 글 속 날짜를 메모 날짜보다 뒤인 것만, 나온 순서대로 겹치지 않게 돌려줘요.
export function findDates(text: string, from: string): string[] {
  const out: string[] = [];
  const add = (day: string | null) => { if (day && day > from && !out.includes(day)) out.push(day); };
  const re = /(?<![\d./-])(?:(\d{4})[-./](\d{1,2})[-./](\d{1,2})|(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\/(\d{1,2})(?:\s*[~\-]\s*(?:(\d{1,2})\/)?(\d{1,2}))?)(?![\d/])(?!\s*분기)/g;
  for (const m of text.matchAll(re)) {
    if (m[1]) { const day = ymd(Number(m[1]), Number(m[2]), Number(m[3])); add(validDay(day) ? day : null); continue; }
    if (m[4]) { add(upcoming(Number(m[4]), Number(m[5]), from)); continue; }
    const mo = Number(m[6]);
    const start = upcoming(mo, Number(m[7]), from);
    add(start);
    if (m[9] && start) {
      const endMo = m[8] ? Number(m[8]) : mo;
      add(upcoming(endMo, Number(m[9]), from));
    }
  }
  return out.slice(0, REVISIT_MAX);
}

// 폼에서 온 "2027-01-04,2027-01-06" → 진짜 있는, 메모 날짜 뒤의 날만 정렬해서
export function parseRevisit(raw: string, from: string): string[] {
  const days = raw.split(/[,\s]+/).filter((d) => validDay(d) && d > from);
  return [...new Set(days)].sort().slice(0, REVISIT_MAX);
}

// "1/4" 처럼 짧게. 1년 안쪽이면 연도는 빼고, 그보다 멀거나 지난 해면 붙여요.
export function shortRevisit(day: string, today: string): string {
  const md = `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
  const gap = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000;
  return day.slice(0, 4) === today.slice(0, 4) || (gap > 0 && gap < 300) ? md : `${day.slice(0, 4)}.${md}`;
}
