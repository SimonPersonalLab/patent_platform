const numberPattern = "(?:[0-9０-９]+|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])";
const prefix = new RegExp(`^图\\s*(${numberPattern})\\s*[：:、.．·\\-—]?\\s*`);
function numberValue(value: string) {
  value = value.replace(/[０-９]/g, (digit) =>
    String(digit.charCodeAt(0) - 0xff10),
  );
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = {
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    零: 0,
    〇: 0,
  };
  if (value === "十") return 10;
  if (value.includes("十")) {
    const [a, b] = value.split("十");
    return (a ? digits[a] : 1) * 10 + (b ? digits[b] : 0);
  }
  return digits[value];
}
/** 图号由系统统一生成；用户或正文图题中的旧图号不重复输出。 */
export function normalizeFigureName(value = "") {
  const name = value.trim().replace(prefix, "").trim();
  if (/^DOCX\s*内嵌附图\d+\.(?:png|jpe?g)$/i.test(name)) return "";
  return name;
}
export function readFigureTitle(line: string) {
  const text = line.trim();
  const match = prefix.exec(text);
  if (!match) return null;
  const number = numberValue(match[1]);
  const name = text
    .slice(match[0].length)
    .replace(/^(?:为|是|表示)\s*/, "")
    .replace(/[。；;]+$/, "")
    .trim();
  // “如图所示”等引用句不等于图片名称，不能把整段正文自动当作图题。
  if (
    !Number.isInteger(number) ||
    !number ||
    !name ||
    name.length > 200 ||
    /^(?:所示|中|的|可见|和图|及图|至图|到图|[，,。；;、])/.test(name) ||
    prefix.test(name) ||
    /[，,。；;\r\n]/.test(name)
  )
    return null;
  return { number, name: normalizeFigureName(name) };
}
export function readStandaloneFigureNumber(line: string) {
  const text = line.trim();
  const match = prefix.exec(text);
  if (!match || match[0] !== text) return undefined;
  const number = numberValue(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}
export function findFigureName(text: string, number: number) {
  const names = new Set(
    text.split(/\r?\n/).flatMap((line) => {
      const title = readFigureTitle(line);
      return title?.number === number && title.name ? [title.name] : [];
    }),
  );
  return names.size === 1 ? [...names][0] : "";
}
export function figureCaption(index: number, name: string) {
  const title = normalizeFigureName(name);
  return `图${index + 1}${title ? ` ${title}` : ""}`;
}
export function missingFigureNames(images: Array<{ caption: string }>) {
  return images.flatMap((image, index) =>
    normalizeFigureName(image.caption) ? [] : [index + 1],
  );
}
