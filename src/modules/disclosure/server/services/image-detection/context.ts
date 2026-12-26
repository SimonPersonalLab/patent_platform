import { createHash } from "node:crypto";
import type { DisclosureState } from "../../../contracts";

type Figure = DisclosureState["images"][number];

/** 优先使用准确图号及插入位置，保留原文片段及其顺序，不拼接成一条虚构引文。 */
export function figureContext(
  text: string,
  figure: Pick<Figure, "caption" | "sourceFigureNumber" | "textOffset">,
  limit = 16000,
) {
  if (text.length <= limit) return { text, truncated: false };
  const number = figure.sourceFigureNumber || Number(figure.caption.match(/图\s*(\d+)/)?.[1]);
  const anchors: number[] = [];
  if (number) {
    for (const found of text.matchAll(new RegExp("图\\s*" + number + "(?!\\d)", "g")))
      anchors.push(found.index);
  }
  const title = figure.caption.replace(/^\s*(?:附?图\s*\d+)?[\s：:、.，-]*/, "").trim();
  if (title.length >= 3 && text.includes(title)) anchors.push(text.indexOf(title));
  if (figure.textOffset !== undefined) anchors.splice(1, 0, figure.textOffset);
  if (!anchors.length) return { text: text.slice(0, limit), truncated: true };

  const spans: [number, number][] = [];
  for (const center of anchors) {
    if (spans.every(([at]) => Math.abs(at - center) > 800)) spans.push([center, 0]);
    if (spans.length >= 6) break;
  }
  const width = Math.floor((limit - 3 * (spans.length - 1)) / spans.length);
  const ranges: [number, number][] = [];
  for (const [center] of spans.sort((a, b) => a[0] - b[0])) {
    const start = Math.max(0, Math.min(text.length - width, center - Math.floor(width / 2)));
    const previous = ranges.at(-1);
    if (previous && previous[1] >= start) previous[1] = start + width;
    else ranges.push([start, start + width]);
  }
  return { text: ranges.map(([from, to]) => text.slice(from, to)).join("\n…\n"), truncated: true };
}

export function figureInput(state: DisclosureState, image: Figure) {
  const section = image.section || "technicalSolution";
  const number =
    image.sourceFigureNumber ||
    Number(image.caption.match(/图\s*(\d+)/)?.[1]) ||
    state.images
      .filter((item) => (item.section || "technicalSolution") === section)
      .findIndex((item) => item.id === image.id) + 1;
  const context = figureContext(state.sections[section], { ...image, sourceFigureNumber: number }, 8000);
  // 资产以 UUID 只插入一次。记录跟随当前交底书版本，不在用户或项目间共享。
  const checkKey = createHash("sha256")
    .update(
      JSON.stringify([
        "figure-v2",
        process.env.OPENAI_VISION_MODEL,
        image.id,
        section,
        number,
        image.caption,
        context,
      ]),
    )
    .digest("hex");
  return { context, checkKey, number };
}

export function reusableFigure(image: Figure, key: string) {
  return (
    image.checkKey === key &&
    (image.detection === "passed" || image.detection === "warning") &&
    (image.review?.status === "passed" || image.review?.status === "warning")
  );
}

export function invalidateChangedFigures(state: DisclosureState) {
  for (const image of state.images) {
    if (!image.checkKey || image.checkKey === figureInput(state, image).checkKey) continue;
    image.detection = "pending";
    image.reason = "图注或相关正文已更新，请重新检测。";
    delete image.checkKey;
    delete image.checkStats;
    delete image.review;
    delete image.imageType;
  }
}
