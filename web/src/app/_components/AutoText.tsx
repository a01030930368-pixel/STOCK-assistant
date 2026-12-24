"use client";
// 한 줄처럼 보이지만 엔터로 줄을 바꿀 수 있는 입력칸. 글이 길어지면 저절로 높아져요.
// 접힌 칸(details) 안처럼 처음에 안 보이면 높이를 잴 수 없어서(0) 보일 때 다시 재요.
import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from "react";

function fit(el: HTMLTextAreaElement) {
  if (!el.offsetParent && el.getClientRects().length === 0) return false; // 안 보이는 중
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
  return true;
}

export default function AutoText(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (fit(el) || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (fit(el)) ro.disconnect(); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.value]);
  return <textarea rows={1} {...props} ref={ref} className={`autotext ${props.className ?? ""}`.trim()} />;
}
