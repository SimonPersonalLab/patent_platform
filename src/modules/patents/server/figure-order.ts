type Figure = { figure_label: string | null; is_abstract: boolean; image_role: string | null };

/** 已识别的说明书图号按数值排列；无法识别的图保留原有相对顺序。 */
export function sortPatentDrawings<T extends Figure>(images: T[]): T[] {
  const isDrawing = (image: T) => !image.is_abstract && image.image_role !== "abstract" && image.image_role !== "inline";
  const number = (image: T) => {
    const match = image.figure_label?.trim().match(/^图\s*(\d+)$/);
    return match ? BigInt(match[1]) : null;
  };
  const drawings = images.filter(isDrawing).sort((a, b) => {
    const x = number(a), y = number(b);
    if (x === null) return y === null ? 0 : 1;
    if (y === null) return -1;
    return x < y ? -1 : x > y ? 1 : 0;
  });
  let index = 0;
  return images.map((image) => isDrawing(image) ? drawings[index++] : image);
}
