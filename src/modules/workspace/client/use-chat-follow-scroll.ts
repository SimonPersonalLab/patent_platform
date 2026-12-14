"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** 生成期间跟随正文末尾；引用卡片不参与跟随位置。 */
export function useChatFollowScroll(
  containerRef: RefObject<HTMLDivElement | null>,
  revision: unknown,
  lastMessageId: string | undefined,
  conversationId: string | null,
  streaming: boolean,
) {
  const enabled = useRef(true);
  const previousTop = useRef(0);
  const [following, setFollowing] = useState(true);
  const setEnabled = useCallback((value: boolean) => {
    enabled.current = value;
    setFollowing(value);
  }, []);
  const target = useCallback(() => {
    const container = containerRef.current;
    if (!container) return 0;
    const anchors = container.querySelectorAll<HTMLElement>("[data-answer-end]");
    const end = streaming ? anchors[anchors.length - 1] : undefined;
    return end
      ? Math.max(0, container.scrollTop + end.getBoundingClientRect().bottom -
          container.getBoundingClientRect().top - container.clientHeight + 32)
      : container.scrollHeight - container.clientHeight;
  }, [containerRef, streaming]);
  const follow = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    container.scrollTop = target();
    previousTop.current = container.scrollTop;
  }, [containerRef, target]);
  const resume = useCallback(() => {
    setEnabled(true);
    follow();
  }, [follow, setEnabled]);

  useEffect(() => { setEnabled(true); }, [lastMessageId, conversationId, setEnabled]);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) setEnabled(false); };
    let touchY = 0;
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY || 0; };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY || 0;
      if (y > touchY + 2) setEnabled(false);
      touchY = y;
    };
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) setEnabled(false);
    };
    const onScroll = () => {
      if (container.scrollTop < previousTop.current - 2) setEnabled(false);
      else if (Math.abs(container.scrollTop - target()) < 48) setEnabled(true);
      previousTop.current = container.scrollTop;
    };
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("touchstart", onTouchStart, { passive: true });
    container.addEventListener("touchmove", onTouchMove, { passive: true });
    container.addEventListener("keydown", onKey);
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      container.removeEventListener("keydown", onKey);
      container.removeEventListener("scroll", onScroll);
    };
  }, [containerRef, target, setEnabled]);
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (enabled.current) follow(); });
    };
    schedule();
    const container = containerRef.current;
    const observer = new ResizeObserver(schedule);
    if (container) {
      observer.observe(container);
      const bodies = container.querySelectorAll("[data-answer-body]");
      const body = bodies[bodies.length - 1];
      if (body) observer.observe(body);
    }
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [revision, follow, containerRef]);
  return { following, resume };
}
