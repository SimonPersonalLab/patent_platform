import AdmZip from "adm-zip";
import { DOMParser } from "@xmldom/xmldom";
import { posix } from "node:path";
import type { ParsedDisclosure } from "@/modules/disclosure/contracts/parsed";
import type { DisclosureTable } from "@/modules/disclosure/contracts";
import { disclosureTableCaption } from "@/modules/disclosure/domain/disclosure-tables";

type SourceBlock = NonNullable<ParsedDisclosure["sourceBlocks"]>[number];
type CellContext = NonNullable<SourceBlock["tableContext"]>;
type TableCell = DisclosureTable["rows"][number]["cells"][number];
type TableParagraph = TableCell["paragraphs"][number];
type TableRun = TableParagraph["runs"][number];
type TableFormatting = Pick<DisclosureTable, "columns" | "borders"> & {
  isDisclosureTable?: boolean;
  rows: Array<Pick<DisclosureTable["rows"][number], "header" | "height">>;
};
const W = [
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
];
const children = (node: Node) =>
  Array.from(node.childNodes).filter(
    (item): item is Element => item.nodeType === 1,
  );
const word = (node: Element, name: string) =>
  W.includes(node.namespaceURI || "") && node.localName === name;
const child = (node: Element | undefined, name: string) =>
  node && children(node).find((item) => word(item, name));
const attr = (node: Element | undefined, name = "val") =>
  node ? W.map((ns) => node.getAttributeNS(ns, name)).find(Boolean) || "" : "";
const descendants = (node: Element, name: string) =>
  Array.from(node.getElementsByTagName("*")).filter((item) => word(item, name));
const integer = (value: string, fallback: number) =>
  /^\d+$/.test(value) ? Number(value) : fallback;
const enabled = (node: Element | undefined) => !!node && !["0", "false", "off"].includes(attr(node));
const positive = (value: string, max: number) => {
  const number = integer(value, 0);
  return number > 0 && number <= max ? number : undefined;
};
const color = (value: string) => /^[0-9a-f]{6}$/i.test(value) ? value : undefined;

function xml(source: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source))
    throw new Error("DOCX XML 含不支持的实体声明。");
  let invalid = false;
  const document = new DOMParser({
    errorHandler: {
      warning: () => {
        invalid = true;
      },
      error: () => {
        invalid = true;
      },
      fatalError: () => {
        invalid = true;
      },
    },
  }).parseFromString(source, "application/xml");
  if (invalid || !document.documentElement)
    throw new Error("DOCX XML 结构损坏，无法可靠读取。");
  return document.documentElement;
}

/** 解析 OOXML 的实际正文树，不把布局表格拆成词语，也不读取未被文档引用的 media 文件。 */
export function readDocxStructure(buffer: Buffer, preserveTableFormatting = false) {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (
    entries.length > 5000 ||
    entries.reduce((sum, entry) => sum + entry.header.size, 0) >
      64 * 1024 * 1024
  )
    throw new Error("DOCX 解压内容过大，请拆分后上传。");
  const read = (name: string) =>
    zip.getEntry(name) ? xml(zip.readAsText(name)) : undefined;
  const root = read("word/document.xml");
  const body = root && child(root, "body");
  if (!body) throw new Error("DOCX 缺少有效的正文结构。");
  const sourceBlocks: SourceBlock[] = [],
    warnings: string[] = [];
  const visualReasons = new Set<string>();
  const images: Array<{ name: string; data: Buffer; locator: string }> = [];
  const imagePaths = new Set<string>();
  let externalVisual = false;
  const cells: CellContext[] = [];
  const tablesWithHeader = new Set<string>();
  const tableFormatting = new Map<string, TableFormatting>();
  const cellFormatting = new Map<CellContext, Pick<TableCell, "fill" | "vertical" | "borders" | "paragraphs">>();
  let paragraphs = 0,
    tables = 0;

  const relationships = (part: string) => {
    const rels = read(
      posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`),
    );
    return new Map(
      (rels ? children(rels) : []).map((item) => [
        item.getAttribute("Id"),
        {
          type: item.getAttribute("Type") || "",
          external: item.getAttribute("TargetMode") === "External",
          target: posix.normalize(
            (item.getAttribute("Target") || "").startsWith("/")
              ? item.getAttribute("Target")!.slice(1)
              : posix.join(
                  posix.dirname(part),
                  item.getAttribute("Target") || "",
                ),
          ),
        },
      ]),
    );
  };
  const numbering = read("word/numbering.xml");
  const nums = new Map(
    (numbering
      ? children(numbering).filter((item) => word(item, "num"))
      : []
    ).map((item) => [attr(item, "numId"), item]),
  );
  const abstracts = new Map(
    (numbering
      ? children(numbering).filter((item) => word(item, "abstractNum"))
      : []
    ).map((item) => [attr(item, "abstractNumId"), item]),
  );
  const counts = new Map<string, number[]>();
  const styles = read("word/styles.xml");
  const styleMap = new Map(
    (styles ? children(styles).filter((item) => word(item, "style")) : []).map(
      (item) => [attr(item, "styleId"), item],
    ),
  );
  const defaults = child(styles, "docDefaults");
  const defaultTableStyle = [...styleMap.values()].find(item =>
    attr(item, "type") === "table" && ["1", "true", "on"].includes(attr(item, "default")),
  );
  function styleChain(id: string) {
    const result: Element[] = [];
    const visited = new Set<string>();
    while (id && !visited.has(id)) {
      visited.add(id);
      const style = styleMap.get(id);
      if (!style) break;
      result.push(style);
      id = attr(child(style, "basedOn"));
    }
    return result;
  }
  const property = (layers: Array<Element | undefined>, name: string) =>
    layers.map(layer => child(layer, name)).find(Boolean);
  function readBorders(layers: Array<Element | undefined>, kind: "tblBorders" | "tcBorders"): NonNullable<DisclosureTable["borders"]> {
    const sets = layers.map(layer => child(layer, kind));
    const borders: NonNullable<DisclosureTable["borders"]> = {};
    for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"] as const) {
      const definition = property(sets, side) || property(sets, side === "left" ? "start" : side === "right" ? "end" : side);
      const value = attr(definition);
      if (!value) continue;
      const style = ["nil", "none"].includes(value) ? "nil"
        : value === "double" || value === "dashed" || value === "dotted" ? value : "single";
      borders[side] = { style, color: color(attr(definition, "color")) || "000000", size: positive(attr(definition, "sz"), 96) ?? 4 };
    }
    return borders;
  }
  function formattedRun(node: Element, inherited: Array<Element | undefined>, text: string): TableRun {
    const direct = child(node, "rPr");
    const layers = [direct, ...styleChain(attr(child(direct, "rStyle"))).map(style => child(style, "rPr")), ...inherited];
    const fonts = property(layers, "rFonts");
    const font = (/[\u2E80-\u9FFF]/.test(text) ? attr(fonts, "eastAsia") : "") || attr(fonts, "ascii") || attr(fonts, "hAnsi");
    const toggle = (name: string) => {
      const value = property(layers, name);
      return value ? enabled(value) : undefined;
    };
    const underline = property(layers, "u");
    const script = attr(property(layers, "vertAlign"));
    return {
      text, font: font.slice(0, 128) || undefined,
      size: positive(attr(property(layers, "sz")), 200),
      color: color(attr(property(layers, "color"))),
      bold: toggle("b"), italic: toggle("i"),
      underline: underline ? attr(underline) !== "none" : undefined,
      script: script === "superscript" || script === "subscript" ? script : undefined,
    };
  }
  function paragraphNumbering(p: Element) {
    const properties = child(p, "pPr");
    let num = child(properties, "numPr"),
      style = attr(child(properties, "pStyle"));
    const visited = new Set<string>();
    while (!num && style && !visited.has(style)) {
      visited.add(style);
      const item = styleMap.get(style);
      num = child(child(item, "pPr"), "numPr");
      style = attr(child(item, "basedOn"));
    }
    if (!num) return "";
    const id = attr(child(num, "numId")),
      level = integer(attr(child(num, "ilvl")), 0);
    if (id === "0") return "";
    const instance = nums.get(id),
      abstract = abstracts.get(attr(child(instance, "abstractNumId")));
    const override =
      instance &&
      children(instance).find(
        (item) =>
          word(item, "lvlOverride") && attr(item, "ilvl") === String(level),
      );
    const definition =
      child(override, "lvl") ||
      (abstract &&
        children(abstract).find(
          (item) => word(item, "lvl") && attr(item, "ilvl") === String(level),
        ));
    if (!definition) {
      visualReasons.add("无法还原的自动编号");
      return "";
    }
    const current = counts.get(id) || [];
    current[level] =
      current[level] === undefined
        ? integer(
            attr(child(override, "startOverride")),
            integer(attr(child(definition, "start")), 1),
          )
        : current[level] + 1;
    current.length = level + 1;
    counts.set(id, current);
    const format = attr(child(definition, "numFmt"));
    if (format === "bullet") return "• ";
    const formats = new Set([
      "decimal",
      "decimalZero",
      "lowerLetter",
      "upperLetter",
    ]);
    if (!formats.has(format)) {
      visualReasons.add("特殊自动编号格式");
      return "";
    }
    return (
      (attr(child(definition, "lvlText")) || `%${level + 1}.`).replace(
        /%(\d)/g,
        (_, raw: string) => {
          const index = Number(raw) - 1,
            number = current[index] || 1;
          const item =
            abstract &&
            children(abstract).find(
              (item) =>
                word(item, "lvl") && attr(item, "ilvl") === String(index),
            );
          const type = index === level ? format : attr(child(item, "numFmt"));
          if (type === "lowerLetter" || type === "upperLetter") {
            let value = number,
              label = "";
            while (value > 0) {
              label =
                String.fromCharCode(
                  (type === "lowerLetter" ? 97 : 65) + ((value - 1) % 26),
                ) + label;
              value = Math.floor((value - 1) / 26);
            }
            return label;
          }
          return type === "decimalZero"
            ? String(number).padStart(2, "0")
            : String(number);
        },
      ) + " "
    );
  }

  function selected(node: Element) {
    if (node.localName !== "AlternateContent") return children(node);
    // 优先使用 Office 原生分支；不重复读取其兼容副本。
    const branch =
      children(node).find((item) => item.localName === "Choice") ||
      children(node).find((item) => item.localName === "Fallback");
    return branch ? children(branch) : [];
  }
  function visual(node: Element, part: string, locator: string) {
    const rels = relationships(part);
    const nodes = [node, ...Array.from(node.getElementsByTagName("*"))];
    if (
      nodes.some((item) =>
        Array.from(item.attributes).some(
          (attribute) =>
            ["embed", "link", "id"].includes(attribute.localName) &&
            rels.get(attribute.value)?.external,
        ),
      )
    )
      externalVisual = true;
    const blips = nodes.filter((item) => item.localName === "blip");
    const simple =
      word(node, "drawing") &&
      nodes.some((item) => item.localName === "inline") &&
      blips.length === 1 &&
      !nodes.some(
        (item) =>
          [
            "grpSp",
            "wgp",
            "wsp",
            "sp",
            "cxnSp",
            "srcRect",
            "xfrm",
            "effectLst",
            "effectDag",
          ].includes(item.localName) &&
          (item.localName !== "xfrm" ||
            ["rot", "flipH", "flipV"].some((name) =>
              item.hasAttribute(name),
            )) &&
          (item.localName !== "srcRect" ||
            Array.from(item.attributes).some((a) => Number(a.value) !== 0)) &&
          (!["effectLst", "effectDag"].includes(item.localName) ||
            children(item).length > 0),
      );
    if (!simple) {
      visualReasons.add("流程图、形状、公式或组合绘图");
      return;
    }
    const ref = Array.from(blips[0].attributes).find((item) =>
      ["embed", "link"].includes(item.localName),
    )?.value;
    const rel = ref && rels.get(ref);
    if (rel && rel.external) externalVisual = true;
    if (
      !rel ||
      rel.external ||
      !rel.type.endsWith("/image") ||
      !rel.target.startsWith("word/media/")
    ) {
      visualReasons.add("外部图片或无效图片引用");
      return;
    }
    const entry = zip.getEntry(rel.target);
    if (!entry) {
      visualReasons.add("缺失的图片资源");
      return;
    }
    const data = entry.getData();
    if (
      !(
        data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
        data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      )
    ) {
      visualReasons.add("需要页面渲染的图片格式");
      return;
    }
    if (!imagePaths.has(rel.target)) {
      imagePaths.add(rel.target);
      images.push({ name: `DOCX内嵌图片${images.length + 1}`, data, locator });
    }
  }

  const referencedNotes = new Map<string, Set<string>>();
  function inline(node: Element, part: string, locator: string, recordRun?: (node: Element, text: string) => void): string {
    if (
      word(node, "del") ||
      word(node, "moveFrom") ||
      word(node, "instrText") ||
      word(node, "pPr") ||
      word(node, "rPr")
    )
      return "";
    if (
      word(node, "r") &&
      ["vanish", "webHidden"].some((name) => {
        const e = child(child(node, "rPr"), name);
        return e && !["0", "false", "off"].includes(attr(e));
      })
    )
      return "";
    if (word(node, "t")) return node.textContent || "";
    if (word(node, "tab")) return "\t";
    if (word(node, "br") || word(node, "cr")) return "\n";
    if (word(node, "noBreakHyphen")) return "\u2011";
    if (word(node, "softHyphen")) return "\u00ad";
    if (word(node, "sym")) {
      const code = attr(node, "char").toUpperCase(),
        font = attr(node, "font");
      if (
        /^Wingdings$/i.test(font) &&
        ["F0FE", "00FE", "F0A8", "00A8"].includes(code)
      )
        return /FE$/.test(code) ? "☑" : "☐";
      visualReasons.add("无法直接解码的字体符号");
      return "";
    }
    if (
      ["footnoteReference", "endnoteReference"].some((name) => word(node, name))
    ) {
      const kind = node.localName.replace("Reference", ""),
        id = attr(node, "id");
      if (!referencedNotes.has(kind)) referencedNotes.set(kind, new Set());
      referencedNotes.get(kind)!.add(id);
      return "";
    }
    if (
      ["drawing", "pict", "object"].some((name) => word(node, name)) ||
      ["oMath", "oMathPara"].includes(node.localName)
    ) {
      visual(node, part, locator);
      return "";
    }
    const text = selected(node)
      .map((item) => inline(item, part, locator, recordRun))
      .join("");
    if (recordRun && word(node, "r") && text) recordRun(node, text);
    return text;
  }

  function walk(node: Element, part: string, context?: CellContext, tableStyles: Element[] = []) {
    for (const item of selected(node)) {
      if (word(item, "del") || word(item, "moveFrom")) continue;
      if (word(item, "p")) {
        const locator = context
          ? `${context.tableId} 第${context.row}行第${context.column}列`
          : `DOCX段落${++paragraphs}`;
        const format = context && cellFormatting.get(context);
        const pPr = child(item, "pPr");
        const pStyles = format ? styleChain(attr(child(pPr, "pStyle")) || "Normal") : [];
        const runProperties = format ? [
          child(pPr, "rPr"), ...pStyles.map(style => child(style, "rPr")),
          ...tableStyles.map(style => child(style, "rPr")),
          child(child(defaults, "rPrDefault"), "rPr"),
        ] : [];
        const runs: TableRun[] = [];
        const numbering = paragraphNumbering(item);
        const content = inline(item, part, locator, format
          ? (node, text) => runs.push(formattedRun(node, runProperties, text))
          : undefined);
        const text = (numbering + content).trim();
        if (format) {
          const alignment = attr(property([
            pPr, ...pStyles.map(style => child(style, "pPr")),
            ...tableStyles.map(style => child(style, "pPr")), child(child(defaults, "pPrDefault"), "pPr"),
          ], "jc"));
          const align = alignment === "both" || alignment === "distribute" ? "justify"
            : alignment === "center" || alignment === "right" || alignment === "left" ? alignment : undefined;
          const visible = runs.map(run => run.text).join("");
          format.paragraphs.push({
            align,
            runs: visible !== content ? [{ ...runs[0], text: numbering + content }]
              : numbering ? [{ text: numbering }, ...runs] : runs,
          });
        }
        if (text)
          sourceBlocks.push({
            id: `DOCX-T${String(sourceBlocks.length + 1).padStart(4, "0")}`,
            text,
            locator,
            origin: "native_text",
            ...(context ? { tableContext: context } : {}),
          });
      } else if (word(item, "tbl")) table(item, part, context?.tableId);
      else if (word(item, "altChunk")) {
        visualReasons.add("嵌入的外部格式内容");
        externalVisual = true;
      } else if (
        ["sdt", "sdtContent", "customXml", "ins", "moveTo"].some((name) =>
          word(item, name),
        ) ||
        item.localName === "AlternateContent"
      )
        walk(item, part, context, tableStyles);
    }
  }
  function table(node: Element, part: string, parentTableId?: string) {
    const tableId = `DOCX表格${++tables}`;
    let previous = new Map<number, CellContext>();
    const rows = children(node).filter((item) => word(item, "tr"));
    const header = child(child(rows[0], "trPr"), "tblHeader");
    if (header && !["0", "false", "off"].includes(attr(header)))
      tablesWithHeader.add(tableId);
    const tblPr = child(node, "tblPr");
    const baseStyles = preserveTableFormatting
      ? styleChain(attr(child(tblPr, "tblStyle")) || attr(defaultTableStyle, "styleId"))
      : [];
    const grid = child(node, "tblGrid");
    if (preserveTableFormatting) {
      tableFormatting.set(tableId, {
        isDisclosureTable: attr(child(tblPr, "tblCaption")) === disclosureTableCaption,
        columns: grid ? children(grid).filter(item => word(item, "gridCol"))
          .map(item => positive(attr(item, "w"), 100000) ?? 0) : undefined,
        borders: readBorders([tblPr, ...baseStyles.map(style => child(style, "tblPr"))], "tblBorders"),
        rows: rows.map(row => ({
          header: enabled(child(child(row, "trPr"), "tblHeader")) || undefined,
          height: positive(attr(child(child(row, "trPr"), "trHeight")), 100000),
        })),
      });
    }
    rows.forEach((row, rowIndex) => {
      let column =
        integer(attr(child(child(row, "trPr"), "gridBefore")), 0) + 1;
      const active = new Map<number, CellContext>();
      const rowCells = children(row).filter((item) => word(item, "tc"));
      const look = child(tblPr, "tblLook");
      const firstRowStyled = rowIndex === 0 && (enabled(child(child(row, "trPr"), "tblHeader")) ||
        ["1", "true", "on"].includes(attr(look, "firstRow")) ||
        (!attr(look, "firstRow") && (Number.parseInt(attr(look), 16) & 0x20) !== 0));
      const rowStyles = firstRowStyled ? [
        ...baseStyles.flatMap(style => children(style).filter(item => word(item, "tblStylePr") && attr(item, "type") === "firstRow")),
        ...baseStyles,
      ] : baseStyles;
      if (
        descendants(row, "tc").filter((cell) => {
          let p = cell.parentNode;
          while (
            p &&
            p !== row &&
            !(p.nodeType === 1 && word(p as Element, "tbl"))
          )
            p = p.parentNode;
          return p === row;
        }).length !== rowCells.length
      )
        visualReasons.add("包含特殊包装单元格的表格");
      for (const cell of rowCells) {
        const properties = child(cell, "tcPr"),
          columnSpan = integer(attr(child(properties, "gridSpan")), 1);
        if (columnSpan < 1 || columnSpan > 1000)
          throw new Error("DOCX 表格列合并范围无效。");
        const merge = child(properties, "vMerge");
        const context: CellContext = {
          tableId,
          row: rowIndex + 1,
          column,
          rowSpan: 1,
          columnSpan,
          ...(parentTableId ? { parentTableId } : {}),
        };
        const above = previous.get(column);
        if (merge && attr(merge) !== "restart") {
          if (above && above.columnSpan === columnSpan) {
            above.rowSpan++;
            active.set(column, above);
          } else
            warnings.push(
              `${tableId}的纵向合并关系无法完整还原，已保留单元格文字。`,
            );
        } else if (merge) active.set(column, context);
        if (child(properties, "hMerge"))
          warnings.push(`${tableId}含旧式横向合并标记，需通过页面补充识别。`);
        if (child(properties, "hMerge")) visualReasons.add("旧式表格横向合并");
        cells.push(context);
        if (preserveTableFormatting) {
          const layers = [properties, ...rowStyles.map(style => child(style, "tcPr"))];
          const vertical = attr(property(layers, "vAlign"));
          const borders = readBorders(layers, "tcBorders");
          cellFormatting.set(context, {
            fill: color(attr(property(layers, "shd"), "fill")),
            vertical: vertical === "top" || vertical === "center" || vertical === "bottom" ? vertical : undefined,
            borders: Object.keys(borders).length ? borders : undefined,
            paragraphs: [],
          });
        }
        walk(cell, part, context, rowStyles);
        column += columnSpan;
      }
      previous = active;
    });
    // 不支持的包装行/单元格不能被当作空表格静默丢弃。
    if (
      descendants(node, "tr").filter((row) => {
        let p = row.parentNode;
        while (
          p &&
          p !== node &&
          !(p.nodeType === 1 && word(p as Element, "tbl"))
        )
          p = p.parentNode;
        return p === node;
      }).length !== rows.length
    )
      visualReasons.add("包含特殊包装行的表格");
  }
  walk(body, "word/document.xml");
  const mainRels = relationships("word/document.xml");
  for (const [kind, ids] of referencedNotes) {
    const rel = [...mainRels.values()].find(
      (item) =>
        item.type.endsWith(`/${kind}s`) &&
        !item.external &&
        item.target.startsWith("word/"),
    );
    const notes = rel && read(rel.target);
    if (!notes) {
      visualReasons.add("未读取的脚注或尾注");
      continue;
    }
    for (const note of children(notes).filter(
      (item) => word(item, kind) && ids.has(attr(item, "id")),
    ))
      walk(note, rel!.target);
  }
  const text = sourceBlocks.map((block) => block.text).join("\n\n");
  if (text.length > 120000)
    throw new Error("DOCX 正文超过12万字，请拆分后上传。");
  return {
    text,
    sourceBlocks,
    cells,
    tablesWithHeader,
    tableFormatting,
    cellFormatting,
    images,
    warnings: [...new Set(warnings)],
    visualReasons: [...visualReasons],
    tableCount: tables,
    externalVisual,
  };
}
