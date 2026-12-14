import OleCompoundDoc from "word-extractor/lib/ole-compound-doc";
import BufferReader from "word-extractor/lib/buffer-reader";
import { createHash } from "node:crypto";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";

export type DocImage = { data: Buffer; name: string };

function range(buffer: Buffer, start: number, length: number) {
  if (start < 0 || length < 0 || start + length > buffer.length) throw new Error("DOC 附图记录越界或损坏");
  return buffer.subarray(start, start + length);
}

/** 按 MS-ODRAW 记录读取活动图片，不按 PNG/JPEG 魔数盲扫整个文件。 */
export function readDocDrawingAssets(word: Buffer, table: Buffer, data: Buffer) {
  const images: DocImage[] = [], warnings = new Set<string>(), hashes = new Set<string>();
  let shapes = 0, unsupported = 0, visited = 0;
  function records(buffer: Buffer, start: number, end: number, depth = 0) {
    if (depth > 32) throw new Error("DOC 附图嵌套层级过深");
    while (start < end) {
      assertOperationActive();
      if (++visited > 100000) throw new Error("DOC 附图记录过多");
      const header = range(buffer, start, 8), options = header.readUInt16LE(0);
      const type = header.readUInt16LE(2), length = header.readUInt32LE(4);
      const next = start + 8 + length;
      if (next > end) throw new Error("DOC 附图记录长度无效");
      const payload = range(buffer, start + 8, length), instance = options >>> 4;
      if ((options & 15) === 15) records(buffer, start + 8, next, depth + 1);
      else if (type === 0xf007) {
        // OfficeArtFBSE：cRef=0 为未使用资源；foDelay 指向 WordDocument 流。
        if (payload.length < 36) throw new Error("DOC 图片引用损坏");
        if (payload.readUInt32LE(24)) {
          const embedded = 36 + payload[33];
          if (payload.length > embedded) records(payload, embedded, payload.length, depth + 1);
          else {
            const offset = payload.readUInt32LE(28);
            if (offset === 0xffffffff) unsupported++;
            else { const head = range(word, offset, 8); records(word, offset, offset + 8 + head.readUInt32LE(4), depth + 1); }
          }
        }
      } else if ([0xf01d, 0xf01e, 0xf02a].includes(type)) {
        const instances = type === 0xf01e ? [0x6e0, 0x6e1] : [0x46a, 0x46b, 0x6e2, 0x6e3];
        if (!instances.includes(instance)) { unsupported++; start = next; continue; }
        const image = range(payload, instance & 1 ? 33 : 17, payload.length - (instance & 1 ? 33 : 17));
        const hash = createHash("sha256").update(image).digest("hex");
        if (!hashes.has(hash)) { hashes.add(hash); images.push({ data: image, name: `DOC内嵌图像${images.length + 1}` }); }
      } else if (type >= 0xf018 && type <= 0xf117) unsupported++;
      else if (type === 0xf00a && instance !== 0 && instance !== 75) shapes++;
      start = next;
    }
  }
  function capture(action: () => void) {
    try { action(); } catch { assertOperationActive(); warnings.add("DOC 部分附图记录损坏或不受支持，已保留正文和其他可读取附图；未识别内容请单独提供图片。"); }
  }
  // FibRgFcLcb97.fcDggInfo / lcbDggInfo。绘图组后每个 WordDrawing 多一个 dgglbl 字节。
  capture(() => {
    range(word, 0x22a, 8);
    const size = word.readUInt32LE(0x22e);
    if (!size) return;
    const drawing = range(table, word.readUInt32LE(0x22a), size);
    let offset = 0;
    while (offset < drawing.length) {
      if (offset) offset++;
      const head = range(drawing, offset, 8), end = offset + 8 + head.readUInt32LE(4);
      records(drawing, offset, end); offset = end;
    }
  });
  // 活动 CHPX 中的 sprmCPicLocation 定位 Data 流中的行内图片，避免读入已删除的资源。
  capture(() => {
    const length = word.readUInt32LE(0xfe);
    if (!length) return;
    const plc = range(table, word.readUInt32LE(0xfa), length);
    const count = (length - 4) / 8;
    if (!Number.isInteger(count) || count < 0) throw new Error("DOC 字符属性表损坏");
    for (let i = 0; i < count; i++) {
      const fkp = range(word, plc.readUInt32LE((count + 1) * 4 + i * 4) * 512, 512), runs = fkp[511];
      for (let j = 0; j < runs; j++) {
        const offset = fkp[(runs + 1) * 4 + j] * 2;
        if (!offset) continue;
        const properties = range(fkp, offset + 1, fkp[offset]);
        let deleted = false; const locations: number[] = [];
        for (let p = 0; p + 2 <= properties.length;) {
          const sprm = properties.readUInt16LE(p); p += 2;
          const size = [1, 1, 2, 4, 2, 2, (properties[p] || 0) + 1, 3][sprm >>> 13];
          const value = range(properties, p, size);
          if (sprm === 0x0800 && value[0] === 1) deleted = true;
          if (sprm === 0x6a03) locations.push(value.readUInt32LE());
          p += size;
        }
        if (!deleted) for (const location of locations) capture(() => {
          const picf = range(data, location, 68), length = picf.readUInt32LE();
          if (picf.readUInt16LE(4) !== 68 || length < 68) throw new Error("DOC 行内图片头损坏");
          range(data, location, length);
          let begin = location + 68;
          if (picf.readUInt16LE(6) === 0x66) begin += 1 + range(data, begin, 1)[0];
          records(data, begin, location + length);
        });
      }
    }
  });
  if (unsupported) warnings.add(`DOC 有 ${unsupported} 项无法直接解码的附图资源（如 EMF/WMF 或链接图片），正文已保留，请单独提供对应图片。`);
  if (shapes) warnings.add(`DOC 有 ${shapes} 个原生绘制形状，其整体布局、箭头和组合关系未渲染；文本框文字已读取，请单独提供图示以补充识别。`);
  return { images, warnings: [...warnings] };
}

/** 固定版本 word-extractor 的 OLE 读取适配仅封装在此处，不启动 Office。 */
export async function extractLegacyDocAssets(buffer: Buffer) {
  const document = await new OleCompoundDoc(new BufferReader(buffer)).read();
  async function stream(name: string) {
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of document.stream(name)) {
      assertOperationActive(); size += chunk.length;
      if (size > buffer.length) throw new Error("DOC 资源流长度无效");
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  const word = await stream("WordDocument");
  if (word.length < 0x232 || word.readUInt16LE() !== 0xa5ec) throw new Error("DOC 文件头无效");
  const [table, data] = await Promise.all([stream(word.readUInt16LE(0xa) & 0x200 ? "1Table" : "0Table"), stream("Data")]);
  return readDocDrawingAssets(word, table, data);
}
