import { z } from "zod";
import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  formatPublicationNumber,
  parsePatentNumber,
} from "@/modules/patents/domain/patent-number";
import { getPatentComparisonMaterials } from "@/modules/patents/server/repository";
import { searchPatents } from "@/modules/patent-search/server/services/patent-search/service";
import type { PatentSearchResult } from "@/modules/patent-search/contracts/search";
import {
  descriptionParagraphs,
  splitExportClaims,
  storedText,
} from "@/modules/patents/server/export/model";
import {
  parsePatentContent,
  type PatentParseInput,
  patentParseRequestSchema,
  PatentModelResponseError,
  summarizePatentAnalyses,
} from "@/modules/patents/server/services/parse/service";

export const runtime = "nodejs";
export const maxDuration = 300;

const requestSchema = z.object({
  numbers: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
  customFocus: z.string().trim().max(2000).optional(),
});

async function parseNumbers(request: Request) {
  let stage = "读取数据库专利";
  try {
    const { numbers, customFocus } = requestSchema.parse(await request.json());
    const unique = new Map<string, string>();
    for (const raw of numbers) {
      const parsed = parsePatentNumber(raw);
      if (!parsed)
        return Response.json(
          { error: "公开号格式不正确，例如 CN224582269U" },
          { status: 400 },
        );
      unique.set(
        formatPublicationNumber({ docNumber: parsed.normalized }),
        parsed.normalized,
      );
    }
    if (request.headers.get("x-patent-background") === "true") {
      const { createAnalysisJob } =
        await import("@/modules/patents/server/analysis-jobs");
      const job = await createAnalysisJob(
        await getAnonymousResourceId(),
        Array.from(unique, ([name, number]) => ({ name, number })),
        customFocus,
      );
      return Response.json({ success: true, job }, { status: 202 });
    }
    const patents: PatentSearchResult[] = [];
    for (const [displayNumber, number] of unique) {
      const found = await searchPatents({
        docNumber: number,
        limit: 2,
        includeTotal: false,
        timeoutMs: 10000,
      });
      if (!found.items.length)
        return Response.json(
          {
            error: `数据库未收录 ${displayNumber}，请核对公开号或上传专利文件`,
          },
          { status: 404 },
        );
      if (found.items.length > 1)
        return Response.json(
          {
            error: `${displayNumber} 对应多份文献，请补全 A、B、U 等文献类型后缀`,
          },
          { status: 409 },
        );
      if (!patents.some((patent) => patent.id === found.items[0].id))
        patents.push(found.items[0]);
    }
    const materials = await getPatentComparisonMaterials(
      patents.map((patent) => patent.id),
      10000,
    );
    const inputs = patents.map((patent) => {
      const material = materials.get(patent.id);
      const publicationNumber = formatPublicationNumber(patent);
      return {
        publicationNumber,
        input: {
          bibliographicData: `数据库公开文献号：${publicationNumber}；文献类型：${patent.kind}\n申请人：${patent.applicant}\n申请日：${patent.appDate}\n公开日：${patent.pubDate}\nIPC：${patent.ipcCodes.join("、")}`,
          title: storedText(patent.title),
          abstract: storedText(patent.abstract),
          claims: splitExportClaims(material?.claims || "").join("\n"),
          description: descriptionParagraphs(material?.description || "")
            .map((part) => `${part.heading || ""}\n${part.text}`)
            .join("\n"),
          drawings: storedText(material?.drawings || ""),
        },
      };
    });
    for (const { publicationNumber, input } of inputs) {
      if (!patentParseRequestSchema.safeParse(input).success)
        return Response.json(
          {
            error: `${publicationNumber} 的数据库正文不足或格式异常，请上传专利文件`,
          },
          { status: 422 },
        );
    }
    const analyses = [];
    const summarySources: PatentParseInput[] = [];
    for (const { publicationNumber, input } of inputs) {
      stage = `解析 ${publicationNumber}`;
      const { result, meta } = await parsePatentContent(input, [], {
        customFocus,
      });
      summarySources.push(input);
      analyses.push({
        fileName: `${publicationNumber} · ${input.title}`.slice(0, 240),
        result,
        meta,
      });
    }
    stage = "生成多篇专利综合研判";
    return Response.json({
      success: true,
      data: {
        analyses,
        ...(analyses.length > 1
          ? {
              summary: await summarizePatentAnalyses(
                analyses,
                summarySources,
                customFocus,
              ),
            }
          : {}),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json(
        { error: "请输入 1–10 个有效的专利公开号" },
        { status: 400 },
      );
    if (error instanceof PatentModelResponseError)
      return Response.json(
        { error: `${stage}时模型返回格式异常，请重试` },
        { status: 502 },
      );
    console.error("Patent number analysis failed", { stage, error });
    return Response.json(
      { error: `${stage}失败，请稍后重试` },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  return cancellableRequest(
    request,
    await getAnonymousResourceId(),
    () => parseNumbers(request),
    { timeoutMs: 300_000 },
  );
}
