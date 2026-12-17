// 앱 맨 위 '잔고 3분 전 · 시세 1분 전'과, 정말 멈췄을 때만 뜨는 경고 띠.
// 장 밖에서는 워커가 잔고를 일부러 안 받으니 오래돼도 정상이에요. 그래서 워커가 남기는 alert_loop({at, open})로 구분해요.

export type Loop = { at: string; open: boolean } | null;
export type Fresh = {
  tone: "ok" | "closed" | "bad";
  text: string; // 띠 끝에 보이는 짧은 글
  warn: string | null; // 경고 띠(문제가 있을 때만)
  detail: string | null; // 경고 띠 아랫줄
};

export const LOOP_DOWN_MIN = 10; // 워커가 이만큼 소식이 없으면 멈춘 것
export const STALE_MIN = 10; // 장중에 잔고가 이만큼 안 바뀌면 키움 연결 문제

const minutes = (now: Date, t: Date) => Math.max(0, Math.floor((now.getTime() - t.getTime()) / 60000));

export function ago(now: Date, t: Date): string {
  const m = minutes(now, t);
  if (m < 1) return "방금";
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

function long(now: Date, t: Date): string {
  const m = minutes(now, t);
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}시간` : `${Math.floor(h / 24)}일`;
}

export function kst(t: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(t).map((x) => [x.type, x.value]));
  return `${p.month}/${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}`;
}

export function freshness(now: Date, balanceAt: Date | null, quoteAt: Date | null, loop: Loop): Fresh {
  const loopAt = loop ? new Date(loop.at) : null;
  const quote = quoteAt ? ` · 시세 ${ago(now, quoteAt)}` : "";
  const bal = balanceAt ? `잔고 ${ago(now, balanceAt)}` : "잔고 아직 없음";
  if (loopAt && minutes(now, loopAt) >= LOOP_DOWN_MIN) {
    return {
      tone: "bad",
      text: `${bal} · PC 확인`,
      warn: `앱이 ${long(now, loopAt)}째 멈춰 있어요. PC가 꺼졌거나 Docker가 멈췄을 수 있어요.`,
      detail: `마지막으로 돈 때 ${kst(loopAt)}${balanceAt ? ` · 지금 화면 숫자는 ${kst(balanceAt)} 잔고 기준이에요` : ""}`,
    };
  }
  if (loop?.open && (!balanceAt || minutes(now, balanceAt) >= STALE_MIN)) {
    return {
      tone: "bad",
      text: `${bal} · 키움 확인`,
      warn: balanceAt
        ? `장중인데 잔고가 ${long(now, balanceAt)}째 안 바뀌었어요. 키움 연결이 끊겼을 수 있어요.`
        : "장중인데 잔고를 아직 못 받았어요. 키움 연결을 확인해 주세요.",
      detail: balanceAt ? `마지막으로 받은 때 ${kst(balanceAt)} · 지금 화면 숫자는 그때 기준이에요` : null,
    };
  }
  if (loop && !loop.open) {
    return { tone: "closed", text: `장 마감${balanceAt ? ` · ${kst(balanceAt).split(" ")[1]} 잔고` : ""}${quote}`, warn: null, detail: null };
  }
  return { tone: "ok", text: `${bal}${quote}`, warn: null, detail: null };
}
