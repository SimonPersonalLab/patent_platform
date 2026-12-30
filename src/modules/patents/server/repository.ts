import { getPatentPool as getPool } from "../../../infrastructure/database/patent-store";
import type { PatentComparisonMaterial } from "../contracts";
import { sortPatentDrawings } from "./figure-order";

/** 为旧问答引用补齐申请日，仅按主键批量读取著录字段。 */
export async function getPatentApplicationDates(ids: string[]) {
  const dates = new Map<string, string>();
  const valid = [...new Set(ids)].filter((id) =>
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id),
  );
  if (!valid.length) return dates;
  const query = {
    text: "SELECT id, app_date FROM cnipa.patent WHERE id = ANY($1::uuid[])",
    values: [valid],
    query_timeout: 5000,
  };
  const result = await getPool().query<{ id: string; app_date: string | Date | null }>(query);
  for (const row of result.rows)
    dates.set(row.id, row.app_date instanceof Date
      ? row.app_date.toISOString().slice(0, 10) : String(row.app_date || ""));
  return dates;
}

export async function getPatentImages(patentId: string) {
  const result = await getPool().query<{
    id: string;
    file_name: string | null;
    oss_key: string;
    content_type: string;
    width: number | null;
    height: number | null;
    is_abstract: boolean;
    image_role: string | null;
    source_section: string | null;
    figure_label: string | null;
    display_rotation: number | null;
  }>(
    `SELECT i.id, i.file_name, COALESCE(NULLIF(a.oss_key, ''), i.oss_key) AS oss_key,
      COALESCE(a.content_type, i.content_type) AS content_type,
      COALESCE(a.width, i.width) AS width, COALESCE(a.height, i.height) AS height,
      i.is_abstract, i.image_role, i.source_section, i.figure_label, i.display_rotation
     FROM cnipa.patent_image i
     LEFT JOIN cnipa.image_asset a ON a.id = i.asset_id
     WHERE i.patent_id = $1::uuid
     ORDER BY i.sort_order NULLS LAST, i.is_abstract DESC, i.file_name, i.id`,
    [patentId],
  );
  const images = result.rows.filter((image) => image.oss_key);
  if (images.length) return sortPatentDrawings(images);
  const fallback = await getPool().query<{ abstract_fig_key: string }>(
    "SELECT abstract_fig_key FROM cnipa.patent WHERE id = $1::uuid",
    [patentId],
  );
  const key = fallback.rows[0]?.abstract_fig_key;
  return key
    ? [
        {
          id: "abstract",
          file_name: null,
          oss_key: key,
          content_type: "",
          width: null,
          height: null,
          is_abstract: true,
          image_role: "abstract",
          source_section: null,
          figure_label: null,
          display_rotation: 0,
        },
      ]
    : [];
}

/** 专利文档导出的著录信息，按 ID 读取，不进行全文检索。 */
export async function getPatentExportBibliography(patentId: string) {
  const [patents, applicants, inventors] = await Promise.all([
    getPool().query<{ app_number: string; pub_country: string }>(
      "SELECT app_number, pub_country FROM cnipa.patent WHERE id = $1::uuid",
      [patentId],
    ),
    getPool().query<{ name: string; address: string }>(
      "SELECT name, address FROM cnipa.patent_applicant WHERE patent_id = $1::uuid ORDER BY id",
      [patentId],
    ),
    getPool().query<{ name: string }>(
      "SELECT name FROM cnipa.patent_inventor WHERE patent_id = $1::uuid ORDER BY id",
      [patentId],
    ),
  ]);
  return {
    applicationNumber: patents.rows[0]?.app_number || "",
    country: patents.rows[0]?.pub_country || "",
    applicants: applicants.rows,
    inventors: inventors.rows.map((row) => row.name),
  };
}

const contentColumnCandidates = {
  claims: ["claims", "claim_text", "claims_text", "claim_content", "claim"],
  description: [
    "description",
    "description_text",
    "specification",
    "specification_text",
    "full_text",
    "content",
  ],
  drawings: [
    "drawings",
    "drawings_text",
    "drawing_description",
    "figures",
    "figure_description",
  ],
} as const;

type ComparisonSection = keyof typeof contentColumnCandidates;

function quoteIdentifier(identifier: string) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** 仅接受数据库实际存在的白名单字段，避免将配置值拼入 SQL。 */
export function resolvePatentTextColumns(
  availableColumns: string[],
  configuredColumns: Partial<Record<ComparisonSection, string>> = {},
) {
  const available = new Set(availableColumns);
  return Object.fromEntries(
    (Object.keys(contentColumnCandidates) as ComparisonSection[]).flatMap(
      (section) => {
        const configured = configuredColumns[section];
        const column =
          configured && available.has(configured)
            ? configured
            : contentColumnCandidates[section].find((item) =>
                available.has(item),
              );
        return column ? [[section, column]] : [];
      },
    ),
  ) as Partial<Record<ComparisonSection, string>>;
}

/**
 * 读取检索报告深度比对所需的权利要求、说明书和附图说明。
 * 当前支持正文存储在 cnipa.patent 的 ETL；字段名会自动识别，也可通过
 * CNIPA_PATENT_CLAIMS_COLUMN、CNIPA_PATENT_DESCRIPTION_COLUMN、
 * CNIPA_PATENT_DRAWINGS_COLUMN 显式指定。
 */
export async function getPatentComparisonMaterials(
  patentIds: string[],
  timeoutMs?: number,
  sections: ComparisonSection[] = ["claims", "description", "drawings"],
  checkVersion = false,
): Promise<Map<string, PatentComparisonMaterial>> {
  const ids = [...new Set(patentIds.filter(Boolean))];
  const result = new Map<string, PatentComparisonMaterial>();
  if (!ids.length) return result;
  const client = await getPool().connect();
  try {
    if (timeoutMs) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        String(timeoutMs),
      ]);
    }
    const columnsResult = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'cnipa' AND table_name = 'patent'`,
    );
    const columns = resolvePatentTextColumns(
      columnsResult.rows.map((row) => row.column_name),
      {
        claims: process.env.CNIPA_PATENT_CLAIMS_COLUMN,
        description: process.env.CNIPA_PATENT_DESCRIPTION_COLUMN,
        drawings: process.env.CNIPA_PATENT_DRAWINGS_COLUMN,
      },
    );
    const requested = (Object.keys(columns) as ComparisonSection[]).filter(
      (section) => sections.includes(section),
    );
    const selected = requested.map(
      (section) =>
        `COALESCE(p.${quoteIdentifier(columns[section]!)}::text, '') AS ${quoteIdentifier(section)}`,
    );
    if (!selected.length) {
      for (const id of ids) {
        result.set(id, {
          id,
          claims: "",
          description: "",
          drawings: "",
          availableSections: [],
        });
      }
      return result;
    }
    if (checkVersion && columnsResult.rows.some(row => row.column_name === "updated_at")) selected.push("p.updated_at");
    const rows = await client.query<Record<string, unknown>>(
      `SELECT p.id, ${selected.join(", ")} FROM cnipa.patent p WHERE p.id = ANY($1::uuid[])`,
      [ids],
    );
    for (const row of rows.rows) {
      const availableSections = requested.filter((section) =>
        String(row[section] || "").trim(),
      );
      result.set(String(row.id), {
        id: String(row.id),
        ...(row.updated_at instanceof Date ? { contentVersion: row.updated_at.toISOString() } : {}),
        claims: String(row.claims || "").trim(),
        description: String(row.description || "").trim(),
        drawings: String(row.drawings || "").trim(),
        availableSections,
      });
    }
    for (const id of ids) {
      if (!result.has(id)) {
        result.set(id, {
          id,
          claims: "",
          description: "",
          drawings: "",
          availableSections: [],
        });
      }
    }
    return result;
  } finally {
    try {
      if (timeoutMs) await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  }
}
