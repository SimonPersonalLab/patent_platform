import { randomUUID } from "node:crypto";
import { createPdfParser } from "./pdf-parser";
import { ensureMastraStore, mastraStore } from "@/infrastructure/database/mastra-store";
import { commandSchema, initialState, sectionKeys, sectionLabels, stateSchema, type DisclosureCommand, type DisclosureState, type MaterialTarget, type ModelResult } from "../contracts";
import { extractDisclosureSections } from "../domain/material-sections";
import { applyModelResult, checkDisclosure } from "../domain/quality";
import { saveDisclosureWritingStep } from "../domain/writing-flow";
import { isPastedTableSource } from "../domain/disclosure-tables";
import { organizeDisclosureMaterials } from "./services/material-organization/service";
import { renderDisclosurePages } from "./services/disclosure-parse/page-renderer";
import { recognizeDisclosurePage, canReuseNativeText } from "./services/disclosure-parse/multimodal-parser";
import { claimDisclosure, commitDisclosure, getDisclosureTask, cancelDisclosure } from "./task-service";
import { assertOperationActive } from "@/infrastructure/operations/cancellation";
import { recordProcessError } from "@/infrastructure/observability/process-trace";
import { normalizePatentSpecification } from "../domain/patent-specification";
import { applyExtractedUserSolution } from "../domain/technical-solution-policy";
import { solutionTableIds } from "../domain/solution-findings";
import { reviewChapterState } from "./chapter-review";

async function ready() {
  await ensureMastraStore();
  await mastraStore.db.none(`CREATE TABLE IF NOT EXISTS mastra_agent.disclosure_material_jobs (
    task_id UUID PRIMARY KEY REFERENCES mastra_agent.disclosure_tasks(id) ON DELETE CASCADE,
    id UUID NOT NULL, resource_id TEXT NOT NULL, file_name TEXT NOT NULL, data BYTEA NOT NULL,
    status TEXT NOT NULL, error TEXT, warnings JSONB NOT NULL DEFAULT '[]', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  ); ALTER TABLE mastra_agent.disclosure_material_jobs ADD COLUMN IF NOT EXISTS progress JSONB NOT NULL DEFAULT '{}'`);
}
export async function materialJob(resource: string, task: string, payload=false) {
  await ready();
  return mastraStore.db.oneOrNone<{id:string;file_name:string;data:Buffer|null;status:string;error:string|null;warnings:string[];progress?:{phase:string;targets?:MaterialTarget[];summary?:string;completed?:number;total?:number;operationId?:string}}>(
    `SELECT j.id,j.file_name,j.status,j.error,j.warnings,j.progress,CASE WHEN $3 THEN j.data ELSE NULL END AS data
     FROM mastra_agent.disclosure_material_jobs j JOIN mastra_agent.disclosure_tasks t ON t.id=j.task_id
     WHERE j.task_id=$1 AND j.resource_id=$2 AND t.expires_at>NOW()`, [task, resource, payload]);
}
export async function updateMaterialProgress(resource:string,task:string,id:string,progress:{phase:string;completed?:number;total?:number;operationId?:string}) {
  await mastraStore.db.none(`UPDATE mastra_agent.disclosure_material_jobs SET progress=(progress - 'completed' - 'total') || $4::jsonb,updated_at=NOW() WHERE task_id=$1 AND resource_id=$2 AND id=$3`,[task,resource,id,JSON.stringify(progress)]);
}

/** 原生正文阶段不渲染页面、不调用视觉模型。扫描件留给后续识别。 */
export async function readNativeMaterial(name:string,data:Buffer):Promise<string> {
  if(/\.pdf$/i.test(name)) {
    const parser = await createPdfParser(data);
    try{return normalizePatentSpecification((await parser.getText()).text);}finally{await parser.destroy();}
  }
  const {extractDisclosureText,extractLegacyDocText}=await import('./services/disclosure-parse/service');
  return normalizePatentSpecification(/\.docx$/i.test(name)?await extractDisclosureText(data):await extractLegacyDocText(data));
}
export async function saveMaterialJob(resource:string, task:string, name:string, data:Buffer, targets?:MaterialTarget[]) {
  await ready();
  const id=randomUUID();
  await mastraStore.db.none(`INSERT INTO mastra_agent.disclosure_material_jobs(task_id,id,resource_id,file_name,data,status,progress)
    VALUES($1,$2,$3,$4,$5,'pending',$6::jsonb) ON CONFLICT(task_id) DO UPDATE SET id=$2,file_name=$4,data=$5,status='pending',error=NULL,progress=EXCLUDED.progress,warnings='[]'::jsonb,updated_at=NOW()`,
    [task,id,resource,name,data,JSON.stringify(targets ? {phase:"extract",targets} : {})]);
  return id;
}
export async function claimMaterialJob(resource:string, task:string, id:string) {
  return mastraStore.db.oneOrNone(`UPDATE mastra_agent.disclosure_material_jobs SET status='running',error=NULL,updated_at=NOW()
    WHERE task_id=$1 AND resource_id=$2 AND id=$3 AND (status IN ('pending','failed') OR (status='running' AND updated_at<NOW()-INTERVAL '1 hour')) RETURNING id`,[task,resource,id]);
}
export async function finishMaterialJob(resource:string, task:string, id:string, error?:string, warnings:string[]=[], summary?:string) {
  await mastraStore.db.none(`UPDATE mastra_agent.disclosure_material_jobs SET status=$4,error=$5,warnings=$6::jsonb,progress=progress || $7::jsonb,updated_at=NOW()
    WHERE task_id=$1 AND resource_id=$2 AND id=$3`,[task,resource,id,error?'failed':'done',error||null,JSON.stringify(warnings),JSON.stringify({summary})]);
}

/** 先读可用文字层；扫描件仅识别前两页，剩余页面留给后台。 */
export async function readBasicMaterial(name:string, data:Buffer) {
  if(/\.docx$/i.test(name) && data.subarray(0,2).toString()==='PK') {
    const {extractDisclosureText}=await import('./services/disclosure-parse/service');
    return normalizePatentSpecification(await extractDisclosureText(data));
  }
  if(/\.pdf$/i.test(name) && data.subarray(0,5).toString()==='%PDF-') {
    const parser = await createPdfParser(data);
    try {
      const native=(await parser.getText()).text;
      if(canReuseNativeText({page:1,mime:'image/jpeg',data:Buffer.alloc(0),nativeText:native})) return normalizePatentSpecification(native);
    } finally { await parser.destroy(); }
  }
  const pages=await renderDisclosurePages(name,data);
  const native=pages.filter(canReuseNativeText).map(page=>page.nativeText).join("\n\n");
  if(native.trim()) return normalizePatentSpecification(native.slice(0,120000));
  const text:string[]=[];
  for(const page of pages.slice(0,2)) {
    try {
      const result=await recognizeDisclosurePage(page);
      text.push(...result.blocks.filter(block=>block.kind==='text').map(block=>block.text));
    } catch(error) {
      assertOperationActive();
      recordProcessError('disclosure.basic_page',error);
      // 基本信息读取失败也允许手填，完整识别在后台继续，不能声称本页已读完。
    }
  }
  return text.join("\n\n");
}

/** 只评估已经逐字核验的提取结果。评估在文稿锁外进行，失败不改变提取结果。 */
async function reviewImportedSolution(
  baseline: DisclosureState, source: DisclosureState["sources"][number], result: ModelResult,
): Promise<DisclosureState["chapterReview"]> {
  if (!result.technicalSolutionQuotes?.length || source.id.endsWith(":text")) return;
  const candidate = applyExtractedUserSolution({
    ...initialState(),
    sources: [...baseline.sources.filter(item => isPastedTableSource(item.id)), source],
    tablePlacements: baseline.tablePlacements?.filter(item => isPastedTableSource(item.sourceId)),
    problemDetection: baseline.problemDetection,
    solutionDetectionFailure: baseline.solutionDetectionFailure,
    chapterReview: baseline.chapterReview,
  }, result);
  const text = candidate.sections.technicalSolution;
  if (!text.trim()) return;
  const tableIds = solutionTableIds(candidate);
  try {
    return { text, tableIds, result: await reviewChapterState(candidate, "message") };
  } catch (error) {
    assertOperationActive();
    recordProcessError("disclosure.import_review", error);
    return { text, tableIds, result: { error: "完整度评估暂未完成，已保留方案原文，请稍后重试。" } };
  }
}

/** 后台运行期间用户可能继续编辑，评估只跟随实际写入的同一份原文和附表。 */
function attachImportedReview(state: DisclosureState, sourceId: string, review: DisclosureState["chapterReview"]) {
  if (!review || !state.technicalSolutionQuotes?.some(item => item.sourceId === sourceId) ||
      state.sections.technicalSolution !== review.text) return "";
  const ids = solutionTableIds(state);
  if (ids.length !== review.tableIds.length || ids.some((id, i) => id !== review.tableIds[i])) return "";
  state.chapterReview = review;
  delete state.solutionDetectionFailure;
  if ("error" in review.result) return "方案原文已保留，完整度评估暂未完成，可在技术方案页重试。";
  const { level, missingItems } = review.result.completeness;
  if (level === "complete") return "核心技术方案基本完整。";
  return (level === "partial" ? "核心技术方案部分完整。" : "请补充核心技术方案的具体做法。") +
    "已保留原文。" + missingItems[0];
}

/** 指定范围时只从新附件取材。旧客户端仍使用分阶段填空模式。 */
export async function importPreparedMaterial(resource:string, id:string, raw:DisclosureCommand, basic=false, replaceFrom?:string, targets?:MaterialTarget[]) {
  const baseline=await getDisclosureTask(resource,id);
  if(!baseline || !raw.source) throw new Error("材料任务不存在");
  if(baseline.state.sources.some(source=>source.id===raw.source!.id)) return baseline;
  const selected = targets && sectionKeys.filter(key => targets.includes(key));
  const input=selected ? initialState() : stateSchema.parse(baseline.state);
  input.sources=input.sources.filter(source=>!source.label.startsWith('基本信息预读：') && source.id!==raw.source!.id && source.id!==replaceFrom);
  input.sources.push(raw.source);
  const result:ModelResult=basic ? extractDisclosureSections(input) : await organizeDisclosureMaterials({
    state:input, sections:selected,
    instruction:selected ? `只提取以下栏目，未找到的栏目留空。\n${selected.map(key => sectionLabels[key]).join("、")}` : raw.message,
  });
  const extractionFailure=result.issues.find(issue=>/材料/.test(issue.message)&&/未完成|失败|异常/.test(issue.message));
  if(!basic && extractionFailure) throw new Error(extractionFailure.message);
  if(basic) {
    result.patches=result.patches.filter(patch=>['inventionName','contactPerson','applicationType','technicalField'].includes(patch.section));
    result.technicalSolutionQuotes=undefined;
  }
  // 先在独立空稿上执行原有引文、格式、表格校验，失败或缺失的项不能清空原稿。
  const extracted = selected && applyModelResult(input, {
    ...result,
    patches: result.patches.filter(patch => selected.includes(patch.section)),
    technicalSolutionQuotes: selected.includes("technicalSolution") ? result.technicalSolutionQuotes : undefined,
  }, raw);
  const importsSolution = selected ? selected.includes("technicalSolution")
    : !baseline.state.sections.technicalSolution.trim() ||
      (replaceFrom && baseline.state.technicalSolutionQuotes?.some(quote => quote.sourceId === replaceFrom));
  const review = !basic && importsSolution ? await reviewImportedSolution(baseline.state, raw.source, result) : undefined;
  for(let attempt=0;attempt<4;attempt++) {
    assertOperationActive();
    const current=await getDisclosureTask(resource,id);
    if(!current) throw new Error("材料任务不存在");
    const command=commandSchema.parse({...raw,operationId:randomUUID(),baseVersion:current.version});
    const claimed=await claimDisclosure(resource,id,command);
    if(!claimed) { await new Promise(resolve=>setTimeout(resolve,250)); continue; }
    try {
      let state=stateSchema.parse(claimed.state);
      if (selected && extracted && targets) {
        const filled = selected.filter(key => extracted.sections[key].trim());
        const changed = Object.fromEntries(filled.map(key => [key, extracted.sections[key]]));
        state = saveDisclosureWritingStep(state, {
          action: "save-step", operationId: command.operationId, baseVersion: command.baseVersion,
          sections: changed, message: "",
        });
        // 保留附件引文的可追溯性，避免把提取的方案标记为手工输入。
        const tables = extracted.tablePlacements || [];
        const replaced = new Set([...filled, ...tables.map(table => table.section)]);
        state.sources = state.sources.filter(source =>
          !filled.some(key => source.label === `用户编辑：${key}` || source.label === `用户材料：${key}`));
        state.sources.push(...extracted.sources.filter(source =>
          source.id === raw.source!.id || filled.some(key => source.label === `用户材料：${key}`)));
        if (filled.includes("technicalSolution")) {
          state.technicalSolutionQuotes = extracted.technicalSolutionQuotes;
          state.solutionBlocks = extracted.solutionBlocks;
        }
        state.tablePlacements = [
          ...(state.tablePlacements || []).filter(item => !replaced.has(item.section) || isPastedTableSource(item.sourceId)),
          ...tables,
        ];
        if (targets.includes("images")) state.images.push(...(raw.images || []));
        state.materialExtractionIssue = null;
        const assessment = attachImportedReview(state, raw.source.id, review);
        state.issues = checkDisclosure(state);
        state.stage = state.issues.length ? "draft" : "ready";
        const missing = selected.filter(key => !replaced.has(key)).map(key => sectionLabels[key]);
        const message = [
          selected.length ? `已提取 ${replaced.size} 项文字内容。` : "",
          missing.length ? `未提取到${missing.join("、")}，已保留原文。` : "",
          targets.includes("images") ? `新增 ${raw.images?.length || 0} 张附图。` : "",
          assessment,
        ].join("");
        state.messages = [...state.messages, {id:command.operationId,role:"assistant" as const,text:message}].slice(-300);
        assertOperationActive();
        return await commitDisclosure(resource,id,command,stateSchema.parse(state));
      }
      if(replaceFrom) {
        for(const section of ['techBackground','beneficialEffects','protectionPoints'] as const) {
          if(result.patches.some(p=>p.section===section) && !state.sources.some(s=>s.label===`用户编辑：${section}`) && state.sources.some(s=>s.label===`用户材料：${section}`&&s.id.endsWith(replaceFrom))) {
            state.sections[section]='';
            state.sources=state.sources.filter(s=>s.label!==`用户材料：${section}`);
          }
        }
        if(result.technicalSolutionQuotes?.length && state.technicalSolutionQuotes?.some(q=>q.sourceId===replaceFrom) && !state.sources.some(s=>s.label==='用户输入的技术方案'||s.label==='用户编辑：technicalSolution')) {
          state.sections.technicalSolution='';state.solutionBlocks=[];state.technicalSolutionQuotes=undefined;
        }
      }
      if(!basic) state.sources=state.sources.filter(source=>!source.label.startsWith('基本信息预读：'));
      if(!state.sources.some(source=>source.id===raw.source!.id)) state.sources.push(raw.source);
      const safe=structuredClone(result);
      safe.materialExtractionIssue=basic?null:result.issues.find(issue=>/材料/.test(issue.message)&&/未完成|失败|异常/.test(issue.message))||null;
      safe.patches=safe.patches.filter(patch=>!state.sections[patch.section].trim());
      if(state.sections.technicalSolution.trim()) safe.technicalSolutionQuotes=undefined;
      state=applyModelResult(state,safe,command);
      if(!basic) {
        const requiredBySource=[
          ['techBackground',/^\s*(?:\[\d{4}\]\s*)?(?:背景技术|技术背景(?:与问题)?)[：:]?\s*$/m],
          ['technicalSolution',/^\s*(?:\[\d{4}\]\s*)?(?:具体实施方式|技术方案(?:与实施方式)?)[：:]?\s*$/m],
          ['beneficialEffects',/^\s*(?:\[\d{4}\]\s*)?有益效果[：:]?\s*$/m],
          ['protectionPoints',/^\s*(?:技术关键点和欲保护点|技术保护点|权利要求书)[：:]?\s*$/m],
        ] as const;
        const missing=requiredBySource.filter(([section,heading])=>heading.test(raw.source!.text) && !state.sections[section].trim()).map(([section])=>section);
        if(missing.length) state.materialExtractionIssue={section:missing[0],severity:'warning',message:`附件章节提取未完成：${missing.map(section=>({techBackground:'技术背景',technicalSolution:'技术方案',beneficialEffects:'有益效果',protectionPoints:'保护点'})[section]).join('、')}原文存在但未填入。已保留其他结果，请重试后续提取。`};
      }
      state.images.push(...(raw.images||[]).filter(image=>!state.images.some(existing=>existing.id===image.id)));
      const assessment = attachImportedReview(state, raw.source.id, review);
      state.messages.push({id:randomUUID(),role:'assistant',text:basic?'基本信息提取完成，其余材料正在后台提取。':(state.materialExtractionIssue?.message || '附件内容提取完成，已填入各步骤的空白项。') + assessment});
      state.messages=state.messages.slice(-300);
      assertOperationActive();
      return await commitDisclosure(resource,id,command,stateSchema.parse(state));
    } catch(error) { await cancelDisclosure(resource,id,command.operationId); throw error; }
  }
  throw new Error("文稿版本已变化，请重试材料提取");
}
