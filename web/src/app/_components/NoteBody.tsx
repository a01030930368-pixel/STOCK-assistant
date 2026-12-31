"use client";
// 일기장 메모 입력칸 + '다시 볼 날'. 글에 적은 날짜(1/4, 1/6~1/9 …)를 찾아 칩으로 보여 주고, 누르면 다시 볼 날에 넣어요.
import { useEffect, useRef, useState } from "react";
import { findDates, REVISIT_MAX, shortRevisit } from "@/lib/revisit";

export default function NoteBody({ body, revisit, day, rows, placeholder }: { body: string; revisit: string[]; day: string; rows: number; placeholder: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(body);
  const [noteDay, setNoteDay] = useState(day);
  const [picked, setPicked] = useState<string[]>(revisit);
  const [manual, setManual] = useState("");
  // 메모 날짜 칸은 이 칸 밖(같은 폼)에 있어서, 바뀔 때마다 읽어 와요.
  useEffect(() => {
    const form = ref.current?.closest("form");
    const input = form?.querySelector<HTMLInputElement>('input[name="day"]');
    if (!input) return;
    const read = () => { if (input.value) setNoteDay(input.value); };
    read();
    input.addEventListener("input", read);
    input.addEventListener("change", read);
    return () => { input.removeEventListener("input", read); input.removeEventListener("change", read); };
  }, []);
  const found = findDates(text, noteDay).filter((d) => !picked.includes(d));
  const keep = picked.filter((d) => d > noteDay);
  const add = (d: string) => setPicked((p) => (p.includes(d) || p.length >= REVISIT_MAX ? p : [...p, d].sort()));
  const drop = (d: string) => setPicked((p) => p.filter((x) => x !== d));
  return (
    <div ref={ref} className="note-body">
      <textarea name="body" required rows={rows} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
      <input type="hidden" name="revisit" value={keep.join(",")} />
      <div className="revisit-row">
        <span className="muted">📅 다시 볼 날</span>
        {keep.map((d) => (
          <button key={d} type="button" className="revisit-chip on" onClick={() => drop(d)} title="누르면 빼요">{shortRevisit(d, noteDay)} ✕</button>
        ))}
        {found.length > 0 && <span className="muted revisit-hint">글에서 찾은 날짜</span>}
        {found.map((d) => (
          <button key={d} type="button" className="revisit-chip" onClick={() => add(d)}>+ {shortRevisit(d, noteDay)}</button>
        ))}
        <span className="revisit-manual">
          <input type="date" value={manual} min={noteDay} onChange={(e) => setManual(e.target.value)} aria-label="다시 볼 날 직접 고르기" />
          <button type="button" className="revisit-chip" disabled={!manual || manual <= noteDay} onClick={() => { add(manual); setManual(""); }}>넣기</button>
        </span>
      </div>
      {keep.length > 0 && <div className="field-note muted">그날 아침 텔레그램으로 이 메모와 그때·지금 가격을 보내 드리고, 일정에도 표시해요.</div>}
    </div>
  );
}
