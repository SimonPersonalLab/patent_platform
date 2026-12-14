/** 仅识别明确编号及单一引用；多项择一引用不得擅自拼成一个权利要求。 */
export function parseClaimTargets(text: string) {
  const lines = text.split(/\n(?=\s*(?:权利要求\s*)?\d+\s*[.、．:：])/).map(line => line.trim()).filter(Boolean);
  const claims = new Map<number, { number: number; text: string; parent?: number; issue?: string }>();
  for (const line of lines) {
    const heading = /^(?:权利要求\s*)?(\d+)\s*[.、．:：]\s*([\s\S]+)/.exec(line);
    if (!heading) return { claims: [], issues: ["权利要求未按编号分段，无法确定引用链"] };
    const number = Number(heading[1]);
    if (!number || claims.has(number)) return { claims: [], issues: ["权利要求编号重复或无效"] };
    const body = heading[2];
    const reference = /权利要求\s*(\d+)([^，。；;\n]*)/.exec(body);
    const suffix = reference?.[2] || "";
    const multiple = reference && (/\d/.test(suffix) || /任一|任意|之一|至|[-—]/.test(suffix));
    claims.set(number, { number, text: body, ...(reference && !multiple ? { parent: Number(reference[1]) } : {}), ...(multiple ? { issue: "多项或范围引用需人工拆分" } : {}) });
  }
  const issues: string[] = [];
  const results = [...claims.values()].map(claim => {
    const chain: typeof claim[] = [], seen = new Set<number>();
    let current: typeof claim | undefined = claim;
    while (current) {
      if (seen.has(current.number)) { issues.push(`权利要求${claim.number}存在循环引用`); return null; }
      if (current.issue) { issues.push(`权利要求${claim.number}：${current.issue}`); return null; }
      seen.add(current.number); chain.unshift(current);
      if (current.parent && !claims.has(current.parent)) { issues.push(`权利要求${claim.number}引用的权利要求${current.parent}缺失`); return null; }
      current = current.parent ? claims.get(current.parent) : undefined;
    }
    return { claimId: `C${claim.number}`, text: chain.map(item => `权利要求${item.number}：${item.text}`).join("\n") };
  }).filter((item): item is { claimId: string; text: string } => item !== null);
  return { claims: results, issues };
}
