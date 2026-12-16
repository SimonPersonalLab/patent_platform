"use client";

import { useRef } from "react";

/** 只有工程师点击下载才导出，排除展示前已选项，不记录交底书全文。 */
export function RecommendationFeedback({ kind, offered, selected }: {
  kind: "ipc" | "keywords"; offered: string[]; selected: string[];
}) {
  const existing = useRef(new Set(selected));
  const candidates = offered.filter(term => !existing.current.has(term));
  if (!candidates.length) return null;
  const actual = {
    [kind]: offered, offered: candidates, accepted: candidates.filter(term => selected.includes(term)),
  };
  const payload = [{ id: kind, expected: {}, actual }];
  return <a className="inline-block text-primary underline underline-offset-2"
    href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(payload, null, 2))}
    download={`recommendation-${kind}.json`}>导出本次推荐与选择记录</a>;
}
