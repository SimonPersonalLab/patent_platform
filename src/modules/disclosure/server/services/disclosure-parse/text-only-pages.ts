import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";

type Graphics = { matrix: number[]; width: number; safe: boolean };

/** 只放行页边的细长水平描边；矩形、曲线、正文横线及未知路径仍交给视觉识别。 */
function marginRule(args: unknown[], view: number[], state: Graphics, stroke: number) {
  if (!state.safe || args[0] !== stroke || !Array.isArray(args[1])) return null;
  const path = args[1][0];
  if (!Array.isArray(path) && !ArrayBuffer.isView(path)) return null;
  const values = Array.from(path as ArrayLike<number>);
  const points: number[][] = [];
  let lines = 0;
  for (let i = 0; i < values.length;) {
    const op = values[i++];
    // pdfjs DrawOPS: moveTo=0, lineTo=1；拒绝曲线及闭合路径。
    if ((op !== 0 && op !== 1) || i + 1 >= values.length) return null;
    if (op === 1) lines++;
    const x = values[i++], y = values[i++], [a, b, c, d, e, f] = state.matrix;
    points.push([a * x + c * y + e, b * x + d * y + f]);
  }
  if (!lines || !points.length || points.some(point => point.some(value => !Number.isFinite(value)))) return null;
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  const [left, bottom, right, top] = view, height = top - bottom;
  const width = state.width * Math.max(Math.hypot(...state.matrix.slice(0, 2)), Math.hypot(...state.matrix.slice(2, 4)));
  if (Math.max(...ys) - Math.min(...ys) > 0.5 || !Number.isFinite(width) || width > 2 || width < 0 ||
      Math.min(...xs) < left || Math.max(...xs) > right || Math.max(...xs) - Math.min(...xs) < (right - left) * 0.5) return null;
  if (Math.min(...ys) >= top - height * 0.1 && Math.max(...ys) <= top) return "header";
  if (Math.max(...ys) <= bottom + height * 0.1 && Math.min(...ys) >= bottom) return "footer";
  return null;
}

/** 可读文字页可以包含一条页眉横线和一条页脚横线。 */
export async function textOnlyPages(buffer: Buffer, candidates: number[]) {
  const result = new Set<number>();
  if (!candidates.length) return result;
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const names = ["dependency", "save", "restore", "transform", "setGState", "setLineWidth", "setLineCap", "setLineJoin", "setMiterLimit", "setDash", "setRenderingIntent", "setFlatness", "setFillColorSpace", "setStrokeColorSpace", "setFillColor", "setStrokeColor", "setFillGray", "setStrokeGray", "setFillRGBColor", "setStrokeRGBColor", "setFillCMYKColor", "setStrokeCMYKColor", "beginText", "endText", "setCharSpacing", "setWordSpacing", "setHScale", "setLeading", "setFont", "setTextRenderingMode", "setTextRise", "moveText", "setLeadingMoveText", "setTextMatrix", "nextLine", "showText", "showSpacedText", "nextLineShowText", "nextLineSetSpacingShowText", "beginMarkedContent", "beginMarkedContentProps", "endMarkedContent", "markPoint", "markPointProps", "beginCompat", "endCompat"];
  const allowed = new Set(names.map(name => (OPS as Record<string, number>)[name]).filter(code => code !== undefined));
  const task = getDocument({ data: new Uint8Array(buffer), verbosity: 0, isEvalSupported: false, useSystemFonts: true, disableFontFace: true });
  try {
    const document = await task.promise;
    for (const number of candidates) {
      assertOperationActive();
      const page = await document.getPage(number);
      const operations = await page.getOperatorList();
      let state: Graphics = { matrix: [1, 0, 0, 1, 0, 0], width: 1, safe: true };
      const stack: Graphics[] = [], bands = new Set<string>();
      const textOnly = operations.fnArray.length > 0 && operations.fnArray.every((code, index) => {
        const args = operations.argsArray[index];
        if (code === OPS.save) stack.push({ ...state, matrix: [...state.matrix] });
        else if (code === OPS.restore) { const saved = stack.pop(); if (!saved) return false; state = saved; }
        else if (code === OPS.setLineWidth) state.width = Number(args[0]);
        else if (code === OPS.setGState) state.safe = false;
        else if (code === OPS.transform) {
          const [a, b, c, d, e, f] = state.matrix, [g, h, i, j, k, l] = args as number[];
          state.matrix = [a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f];
        }
        if (code === OPS.constructPath) {
          const band = marginRule(args, page.view, state, OPS.stroke);
          if (!band || bands.has(band)) return false;
          bands.add(band); return true;
        }
        return allowed.has(code);
      });
      if (textOnly) result.add(number);
      page.cleanup();
    }
    return result;
  } catch (error) { assertOperationActive(); recordProcessError("disclosure.text_page_detection", error); return new Set<number>(); }
  finally { await task.destroy(); }
}
