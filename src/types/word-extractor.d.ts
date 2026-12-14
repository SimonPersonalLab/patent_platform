declare module "word-extractor" {
  export default class WordExtractor {
    extract(input: Buffer): Promise<{ getBody(options?: { filterUnicode?: boolean }): string; getTextboxes(options?: { includeHeadersAndFooters?: boolean; includeBody?: boolean; filterUnicode?: boolean }): string }>;
  }
}

declare module "word-extractor/lib/buffer-reader" {
  export default class BufferReader { constructor(buffer: Buffer); }
}
declare module "word-extractor/lib/ole-compound-doc" {
  import { Readable } from "node:stream";
  import BufferReader from "word-extractor/lib/buffer-reader";
  export default class OleCompoundDoc {
    constructor(reader: BufferReader);
    read(): Promise<this>;
    stream(name: string): Readable;
  }
}
