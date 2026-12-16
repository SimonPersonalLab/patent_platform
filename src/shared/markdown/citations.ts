type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

/** 转换 Markdown 文本节点，不解析原始 HTML，不触碰代码或链接地址。 */
export function remarkCitationSuperscript(formatText?: (value: string) => string) {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (
        ["code", "inlineCode", "link", "linkReference", "html"].includes(
          node.type,
        ) ||
        !node.children
      )
        return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || !child.value) {
          visit(child);
          return [child];
        }
        if (formatText) child.value = formatText(child.value);
        const parts: MarkdownNode[] = [];
        let end = 0;
        for (const match of child.value.matchAll(
          /\[(?:(?:专利|发明|文献|资料)\s*)?\d{1,3}(?:\s*[,，、]\s*\d{1,3})*\]/g,
        )) {
          const start = match.index!;
          if (start > end)
            parts.push({ type: "text", value: child.value.slice(end, start) });
          parts.push({
            type: "citationSuperscript",
            data: {
              hName: "sup",
              hProperties: { "aria-label": `参考文献${match[0]}` },
            },
            children: [{ type: "text", value: match[0] }],
          });
          end = start + match[0].length;
        }
        if (!parts.length) return [child];
        if (end < child.value.length)
          parts.push({ type: "text", value: child.value.slice(end) });
        return parts;
      });
    };
    visit(tree);
  };
}
