import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import { NextRequest, NextResponse } from "next/server";
import { searchPatents } from "../../../../src/modules/patent-search/server/services/patent-search/service";
import { type PatentSortBy } from "../../../../src/modules/patent-search/contracts/search";
import { parsePatentFormula } from "../../../../src/modules/patent-search/domain/formula";

export const dynamic = "force-dynamic";

async function handleCancellablePost(request: NextRequest) {
  try {
    const body = await request.json();
    if (body.formula !== undefined) {
      try {
        if (typeof body.formula !== "string")
          throw new Error("检索式必须是文本");
        parsePatentFormula(body.formula);
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : "检索式无效" },
          { status: 400 },
        );
      }
      if (body.unified === true) {
        const { formulaPage } = await import("@/modules/patent-search/server/search/workspace-search");
        const { patentSearchStrategySchema } = await import("@/modules/patent-search/contracts/agent");
        const strategy = patentSearchStrategySchema.parse({
          topic: "检索式", formula: body.formula, keywords: [], ipcCodes: [], sortBy: "relevance",
        });
        return NextResponse.json({ success: true, ...await formulaPage(strategy, body) });
      }
      const result = await searchPatents({
        formula: body.formula,
        traceFormulaGroups: true,
        sortBy: "relevance",
        browseAll: body.browseAll === true,
        cursor: typeof body.cursor === "string" ? body.cursor : undefined,
        limit: 20,
        offset:
          Number.isSafeInteger(body.offset) && body.offset >= 0
            ? body.offset
            : 0,
      });
      return NextResponse.json({ success: true, ...result });
    }
    const {
      keywords,
      ipcCodes,
      applicant,
      dateFrom,
      dateTo,
      kind,
      sortBy,
      limit,
      offset,
      searchScope,
    } = body;

    if (searchScope !== undefined && !["title_abstract", "title_abstract_claims", "all"].includes(searchScope))
      return NextResponse.json({ error: "检索范围无效" }, { status: 400 });

    // 至少要有一个过滤条件
    const kw = Array.isArray(keywords) ? keywords.filter(Boolean) : [];
    const ipc = Array.isArray(ipcCodes) ? ipcCodes.filter(Boolean) : [];
    const hasApplicant = typeof applicant === "string" && applicant.trim();
    const hasDateFrom = typeof dateFrom === "string" && dateFrom.trim();
    const hasDateTo = typeof dateTo === "string" && dateTo.trim();
    const hasKind = typeof kind === "string" && kind.trim();

    if (
      kw.length === 0 &&
      ipc.length === 0 &&
      !hasApplicant &&
      !hasDateFrom &&
      !hasDateTo &&
      !hasKind
    ) {
      return NextResponse.json(
        {
          error:
            "至少需要提供 keywords / ipcCodes / applicant / dateFrom / dateTo / kind 中的一个过滤条件",
        },
        { status: 400 },
      );
    }

    const validSortBy: PatentSortBy[] = [
      "pub_date_desc",
      "pub_date_asc",
      "relevance",
    ];
    const finalSortBy: PatentSortBy = validSortBy.includes(sortBy)
      ? (sortBy as PatentSortBy)
      : "pub_date_desc";

    const finalLimit =
      typeof limit === "number" && limit > 0 && limit <= 100
        ? Math.floor(limit)
        : 20;
    const finalOffset =
      typeof offset === "number" && offset >= 0 ? Math.floor(offset) : 0;

    const result = await searchPatents({
      keywords: kw,
      ipcCodes: ipc,
      applicant: hasApplicant ? applicant.trim() : undefined,
      dateFrom: hasDateFrom ? dateFrom.trim() : undefined,
      dateTo: hasDateTo ? dateTo.trim() : undefined,
      kind: hasKind ? kind.trim() : undefined,
      sortBy: finalSortBy,
      limit: finalLimit,
      offset: finalOffset,
      searchScope,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("专利检索 API 处理错误:", error);
    return NextResponse.json({ error: "专利检索失败" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const keywords = sp.get("keywords");
    const ipcCodes = sp.get("ipcCodes");
    const applicant = sp.get("applicant");
    const dateFrom = sp.get("dateFrom");
    const dateTo = sp.get("dateTo");
    const kind = sp.get("kind");
    const sortBy = sp.get("sortBy");
    const limit = sp.get("limit");
    const offset = sp.get("offset");
    const searchScope = sp.get("searchScope");
    if (searchScope !== null && !["title_abstract", "title_abstract_claims", "all"].includes(searchScope))
      return NextResponse.json({ error: "检索范围无效" }, { status: 400 });

    const kw = keywords
      ? keywords
          .split(/[，、,\n\r]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const ipc = ipcCodes
      ? ipcCodes
          .split(/[，、,\n\r]/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    if (
      kw.length === 0 &&
      ipc.length === 0 &&
      !applicant &&
      !dateFrom &&
      !dateTo &&
      !kind
    ) {
      return NextResponse.json(
        {
          error:
            "至少需要提供 keywords / ipcCodes / applicant / dateFrom / dateTo / kind 中的一个过滤条件",
        },
        { status: 400 },
      );
    }

    const validSortBy: PatentSortBy[] = [
      "pub_date_desc",
      "pub_date_asc",
      "relevance",
    ];
    const finalSortBy: PatentSortBy = (
      validSortBy as readonly string[]
    ).includes(sortBy || "")
      ? (sortBy as PatentSortBy)
      : "pub_date_desc";

    const finalLimit =
      limit && !isNaN(+limit) && +limit > 0 && +limit <= 100
        ? Math.floor(+limit)
        : 20;
    const finalOffset =
      offset && !isNaN(+offset) && +offset >= 0 ? Math.floor(+offset) : 0;

    const result = await searchPatents({
      keywords: kw,
      ipcCodes: ipc,
      applicant: applicant || undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      kind: kind || undefined,
      sortBy: finalSortBy,
      limit: finalLimit,
      offset: finalOffset,
      searchScope: (searchScope || undefined) as "title_abstract" | "title_abstract_claims" | "all" | undefined,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("专利检索 API 处理错误:", error);
    return NextResponse.json({ error: "专利检索失败" }, { status: 500 });
  }
}

export async function POST(...args: Parameters<typeof handleCancellablePost>) {
return cancellableRequest(args[0], await getAnonymousResourceId(), () => handleCancellablePost(...args));
}
