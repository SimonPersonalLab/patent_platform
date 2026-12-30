"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

// 让定时器和事件订阅读取最近一次提交的回调，避免每次输入都重新订阅。
// 触发订阅的条件（任务 ID、路由等）仍需显式列在 effect 的依赖中。
export function useEventCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  }, [callback]);
  return useCallback((...args: Args) => latest.current(...args), []);
}
