"use client";
import { useEffect, useState } from "react";

// 처음엔 기계 번역을 바로 보여 주고, AI가 다듬은 번역이 오면 바꿔 끼워요.
export default function ReaderBody({ u, initial, polished, canPolish }: { u: string; initial: string[]; polished: boolean; canPolish: boolean }) {
  const [paragraphs, setParagraphs] = useState(initial);
  const [state, setState] = useState<"done" | "working" | "failed">(polished || !canPolish ? "done" : "working");
  const [why, setWhy] = useState("");
  useEffect(() => {
    if (polished || !canPolish) return;
    let alive = true;
    fetch(`/news/read/ai?u=${encodeURIComponent(u)}`)
      .then(async (res) => {
        const d = await res.json().catch(() => ({}));
        if (!alive) return;
        if (res.ok && Array.isArray(d.paragraphs)) {
          setParagraphs(d.paragraphs);
          setState("done");
        } else {
          setWhy(d.error ?? "");
          setState("failed");
        }
      })
      .catch(() => alive && setState("failed"));
    return () => { alive = false; };
  }, [u, polished, canPolish]);
  return (
    <>
      {state === "working" && <p className="reader-status">✨ AI가 번역을 매끄럽게 다듬고 있어요. 잠시만요…</p>}
      {state === "failed" && <p className="muted reader-status">{why ? `${why}. ` : ""}지금은 기계 번역으로 보여 드려요.</p>}
      <article className={`reader-body${state === "working" ? " dim" : ""}`}>{paragraphs.map((p, i) => <p key={i}>{p}</p>)}</article>
      <p className="muted reader-note">
        {state === "done" && (polished || canPolish) ? "AI가 다듬은 번역이에요. 숫자·이름은 원문과 같이 확인해 주세요." : "구글 기계 번역이라 어색한 문장이 있을 수 있어요."}
      </p>
    </>
  );
}
