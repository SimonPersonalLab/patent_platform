import { getPatentPool } from "@/infrastructure/database/patent-store";

export type RelatedDocument = {
  relation: "application" | "priority" | "cited" | "citing";
  id: string | null; country: string; docNumber: string; kind: string; title: string | null;
};

// 申请号相同可追踪不同公开版本。优先权整组相同仅作为同族线索，不能替代正式同族数据。
export async function relatedPatents(id: string) {
  const query = {
    text: `WITH source AS (
      SELECT id, doc_number, pub_country, kind, app_country, app_number, priority_info
      FROM cnipa.patent WHERE id = $1::uuid
    ), related AS (
      SELECT CASE WHEN p.app_number = s.app_number AND p.app_country = s.app_country THEN 'application' ELSE 'priority' END AS relation,
        p.id, p.pub_country AS country, p.doc_number, p.kind, p.title
      FROM source s JOIN cnipa.patent p ON p.id <> s.id AND (
        (NULLIF(trim(s.app_number), '') IS NOT NULL AND p.app_number = s.app_number AND p.app_country = s.app_country)
        OR (s.priority_info IS NOT NULL AND s.priority_info::text NOT IN ('{}','[]','null','""') AND p.priority_info = s.priority_info))
      UNION ALL
      SELECT 'cited', p.id, c.country, c.doc_number, c.kind, p.title
      FROM source s JOIN cnipa.patent_citation c ON c.patent_id = s.id
        LEFT JOIN cnipa.patent p ON p.doc_number = c.doc_number AND p.pub_country = c.country
          AND (NULLIF(c.kind, '') IS NULL OR p.kind = c.kind)
      UNION ALL
      SELECT 'citing', p.id, p.pub_country, p.doc_number, p.kind, p.title
      FROM source s JOIN cnipa.patent_citation c ON c.doc_number = s.doc_number AND c.country = s.pub_country
        AND (NULLIF(c.kind, '') IS NULL OR s.kind = c.kind)
        JOIN cnipa.patent p ON p.id = c.patent_id
    )
    SELECT DISTINCT relation, id, country, doc_number AS "docNumber", kind, title
    FROM related WHERE NULLIF(doc_number, '') IS NOT NULL ORDER BY relation, "docNumber", kind LIMIT 101`,
    values: [id], query_timeout: 6000,
  };
  const result = await getPatentPool().query<RelatedDocument>(query);
  return { items: result.rows.slice(0, 100), more: result.rows.length > 100 };
}
