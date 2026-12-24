"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { readLabStatus } from "@/app/actions";

// 돌리는 중인 규칙이 끝나면 화면을 새로 그려요. 10분이 지나도 안 끝나면(워커가 꺼져 있을 때) 그만 묻고 알려 줘요.
const GIVE_UP_MS = 10 * 60 * 1000;

export default function LabPoller({ ids }: { ids: number[] }) {
  const router = useRouter();
  const key = ids.join(",");
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let gone = false;
    setStale(false);
    const started = Date.now();
    const list = key.split(",").map(Number);
    const tick = async () => {
      if (Date.now() - started > GIVE_UP_MS) { clearInterval(t); setStale(true); return; }
      const rows = await readLabStatus(list).catch(() => []);
      if (gone) return;
      if (rows.length < list.length || rows.some((r) => r.status === "done" || r.status === "error")) router.refresh();
    };
    const t = setInterval(tick, 3000);
    return () => { gone = true; clearInterval(t); };
  }, [key, router]);
  return stale ? <p className="muted th-small">10분이 지나도 결과가 없어요. PC에서 앱(워커)이 켜져 있는지 확인해 주세요. 켜져 있으면 화면을 새로 고쳐 보세요.</p> : null;
}
