// 检索报告的段间距由预览与 Word 的段落样式控制，原文中的连续空行只分隔段落。
const numbered = /^(?:[（(][一二三四五六七八九十百\d]+[）)]|[一二三四五六七八九十百\d]+[、．）)]|\d+\.(?!\d)|[•●▪]|[-*]\s)/;

export function reportBodyParagraphs(value: string) {
  return value.split(/\r\n?|\n/).filter(line => line.trim()).map(text => {
    const line = text.trim();
    const heading = /^[^。！？：:]{1,40}[:：]$/.test(line);
    return { text, indent: !heading && !numbered.test(line) };
  });
}
