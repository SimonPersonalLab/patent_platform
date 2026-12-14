export type RevisionPart = { kind: "unchanged" | "added" | "deleted"; text: string };

/** 对长文本限制计算量；超出上限时仍保留首尾相同内容。 */
export function solutionRevisions(before: string, after: string): RevisionPart[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const a = Array.from(before.slice(start, before.length - end));
  const b = Array.from(after.slice(start, after.length - end));
  const parts: RevisionPart[] = [];
  const push = (kind: RevisionPart["kind"], text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  push("unchanged", before.slice(0, start));
  if (a.length * b.length > 2_000_000) {
    push("deleted", a.join(""));
    push("added", b.join(""));
  } else {
    const width = b.length + 1;
    const dp = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        dp[i * width + j] = a[i] === b[j] ? dp[(i + 1) * width + j + 1] + 1 : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) { push("unchanged", a[i]); i++; j++; }
      else if (i < a.length && (j === b.length || dp[(i + 1) * width + j] >= dp[i * width + j + 1])) push("deleted", a[i++]);
      else push("added", b[j++]);
    }
  }
  push("unchanged", end ? before.slice(-end) : "");
  return parts;
}
