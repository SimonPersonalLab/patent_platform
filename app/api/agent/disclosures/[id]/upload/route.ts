import { randomUUID, createHash } from "node:crypto";
import { after } from "next/server";
import { materialJob, saveMaterialJob, claimMaterialJob, finishMaterialJob, readBasicMaterial, readNativeMaterial, updateMaterialProgress, importPreparedMaterial } from "@/modules/disclosure/server/staged-material";
import { documentTimeoutMs } from '@/infrastructure/ai/runtime-config';
import { assertOperationActive, cancellableRequest, cancelOperation } from "@/infrastructure/operations/cancellation";
import {
  withProcessTrace,
  traceStage,
  recordProcessError,
} from "@/infrastructure/observability/process-trace";
import { z } from "zod";
import {
  extractDisclosureWritingMaterial,
  extractDocxImages,
  extractPdfDisclosureUpload,
  withWritingExtractionPolicy,
} from "@/modules/disclosure/server/material-parser";
import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  getDisclosureTask,
  putDisclosureAsset,
  getDisclosureAsset,
} from "@/modules/disclosure/server/task-service";
import { executeDisclosure } from "@/modules/disclosure/server/runtime";
import { commandSchema, materialTargetsSchema, MAX_DISCLOSURE_IMAGES, type MaterialTarget } from "@/modules/disclosure/contracts";
import { mapWithConcurrency } from "@/modules/disclosure/server/concurrency";
import { disclosureMaterialLength } from "@/modules/disclosure/domain/disclosure-tables";
import { imageSize } from "@/modules/disclosure/server/images";
import { extractLegacyDocAssets } from "@/modules/disclosure/server/services/disclosure-parse/legacy-doc-assets";
import { findFigureName, normalizeFigureName, readFigureTitle } from "@/modules/disclosure/domain/figure-names";
import { getDisclosureWritingStep } from "@/modules/disclosure/domain/writing-flow";
import { disclosureError, uuid } from "@/modules/disclosure/server/http";
export const runtime = "nodejs";
export const maxDuration = 3600;
export async function GET(_request:Request, context:{params:Promise<{id:string}>}) {
  const resource=await getAnonymousResourceId(), id=uuid.parse((await context.params).id);
  const job=await materialJob(resource,id);
  if(job?.status==='pending') after(()=>continueMaterial(resource,id,job.id));
  return Response.json({materialJob:job?{id:job.id,status:job.status,error:job.error,fileName:job.file_name,warnings:job.warnings,progress:job.progress}:null});
}
export async function PATCH(_request:Request, context:{params:Promise<{id:string}>}) {
  const resource=await getAnonymousResourceId(), id=uuid.parse((await context.params).id);
  const job=await materialJob(resource,id);
  if(!job) return Response.json({error:'没有待提取的材料'},{status:404});
  let jobId=job.id;
  if(job.status==='done' || (job.status==='failed' && job.progress?.targets)) {
    const original=await materialJob(resource,id,true);
    if(!original?.data) return Response.json({error:'原始附件已失效，请重新上传'},{status:404});
    jobId=await saveMaterialJob(resource,id,original.file_name,original.data,original.progress?.targets);
  }
  after(()=>continueMaterial(resource,id,jobId));
  return Response.json({ok:true});
}
async function continueMaterial(resource:string,id:string,jobId:string) {
  if(!await claimMaterialJob(resource,id,jobId)) return;
  try {
    const job=await materialJob(resource,id,true), task=await getDisclosureTask(resource,id);
    if(!job?.data || job.id!==jobId || !task) throw new Error('材料任务已失效');
    const operationId=randomUUID();
    const targets = job.progress?.targets;
    await updateMaterialProgress(resource,id,jobId,{phase:targets ? 'extract' : 'text',operationId});
    let text='';
    // 覆盖操作只在完整提取通过校验后提交一次。
    if (!targets) {
      try {text=await readNativeMaterial(job.file_name,job.data);}catch(error){recordProcessError('upload.native_text',error);}
    }
    const nativeReady=text.trim().length>=80 && !/[\uFFFD\u0000-\u0008]/u.test(text);
    if(nativeReady) {
      const request=new Request('http://localhost/material-text',{headers:{'x-operation-id':operationId}});
      await cancellableRequest(request,resource,async()=>{
        await importPreparedMaterial(resource,id,commandSchema.parse({operationId:randomUUID(),baseVersion:task.version,action:'message',message:'优先提取完整正文',source:{id:`${jobId}:text`,label:job.file_name,text}}));
        return Response.json({ok:true});
      },{timeoutMs:documentTimeoutMs()}).then(async response=>{if(!response.ok) throw new Error((await response.json()).error||'正文提取失败');});
    }
    const phase=targets?'extract':nativeReady?'visual':'scan';
    await updateMaterialProgress(resource,id,jobId,{phase,completed:0,operationId});
    const form=new FormData();
    form.set('file',new File([new Uint8Array(job.data)],job.file_name));
    form.set('baseVersion',String(task.version));
    form.set('operationId',jobId);
    const request=new Request('http://localhost/material-worker',{method:'POST',body:form,headers:{'x-operation-id':operationId}});
    const response=await cancellableRequest(request,resource,()=>withProcessTrace('disclosure-background-import',()=>withWritingExtractionPolicy((completed,total)=>updateMaterialProgress(resource,id,jobId,{phase,completed,total,operationId}),()=>handlePost(request,{params:Promise.resolve({id})},resource,targets))),{timeoutMs:documentTimeoutMs()});
    const data=await response.json();
    if(!response.ok) throw new Error(data.error||'材料提取失败');
    if(data.task?.state.materialExtractionIssue) throw new Error(data.task.state.materialExtractionIssue.message);
    const summary = targets ? data.task?.state.messages.at(-1)?.text : undefined;
    await finishMaterialJob(resource,id,jobId,undefined,data.imageWarnings,summary);
  } catch(error) {
    recordProcessError('upload.background',error);
    await finishMaterialJob(resource,id,jobId,error instanceof Error?error.message:'材料提取失败，请重试');
  }
}
export async function DELETE(_request:Request,context:{params:Promise<{id:string}>}) {
  const resource=await getAnonymousResourceId(),id=uuid.parse((await context.params).id);
  const job=await materialJob(resource,id);
  if(job?.progress?.operationId && ['pending','running'].includes(job.status)) await cancelOperation(resource,job.progress.operationId);
  return Response.json({ok:true});
}
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return cancellableRequest(request, await getAnonymousResourceId(), () => withProcessTrace("disclosure-upload", () =>
    handlePost(request, context),
  ));
}

async function handlePost(
  request: Request,
  context: { params: Promise<{ id: string }> },
  backgroundResource?: string,
  targets?: MaterialTarget[],
) {
  try {
    const id = uuid.parse((await context.params).id),
      resourceId = backgroundResource || await getAnonymousResourceId();
    const task = await traceStage("disclosure.load_task", () =>
      getDisclosureTask(resourceId, id),
    );
    if (!task) return Response.json({ error: "任务不存在" }, { status: 404 });
    if(!backgroundResource) {
      const extraction=await materialJob(resourceId,id);
      if(extraction && ['pending','running'].includes(extraction.status))
        return Response.json({error:'材料正在提取，完成后可编辑。'},{status:409});
    }
    const writingStep = getDisclosureWritingStep(task.state);
    if (!backgroundResource && writingStep !== 0 && writingStep !== 1 && writingStep !== 2)
      return Response.json(
        {
          error: "文档材料请在基本信息步骤上传，技术图片可在技术方案步骤上传。",
        },
        { status: 409 },
      );
    const form = await traceStage("upload.read_form", () => request.formData()),
      file = form.get("file");
    if (!(file instanceof File) || file.size > 10 * 1024 * 1024 || !file.size)
      return Response.json(
        { error: "请上传不超过 10 MB 的 DOC、DOCX、PDF、PNG 或 JPEG 文件" },
        { status: 400 },
      );
    if (!backgroundResource && (writingStep === 1 || writingStep === 2) && !/\.(?:png|jpe?g)$/i.test(file.name))
      return Response.json(
        {
          error:
            "技术方案步骤仅支持 PNG、JPEG 技术图片，文档材料请返回基本信息步骤上传。",
        },
        { status: 409 },
      );
    const baseVersion = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(form.get("baseVersion"));
    const operationId = uuid.parse(form.get("operationId"));
    if (task.lastOperationId === operationId) return Response.json({ task });
    if (!backgroundResource && (task.version !== baseVersion || task.status === "running"))
      return Response.json(
        { error: "任务版本已变化或正在处理，请刷新" },
        { status: 409 },
      );
    const buffer = Buffer.from(
      await traceStage("upload.read_bytes", () => file.arrayBuffer()),
    );
    if (/\.(doc|docx|pdf)$/i.test(file.name)) {
      if (!backgroundResource) {
        const previous=await materialJob(resourceId,id);
        if(previous && ['pending','running'].includes(previous.status)) return Response.json({error:'上一份材料仍在提取，请完成或重试后再上传。'},{status:409});
        if (form.has("targets")) {
          const selection = materialTargetsSchema.safeParse(form.getAll("targets"));
          if (!selection.success) return Response.json({error:"请选择有效的提取范围。"},{status:400});
          const jobId = await saveMaterialJob(resourceId, id, file.name, buffer, selection.data);
          after(() => continueMaterial(resourceId, id, jobId));
          return Response.json({task, materialJob:{
            id: jobId, status: "pending", fileName: file.name,
            progress: {phase:"extract", targets:selection.data},
          }});
        }
        const text=await traceStage('upload.extract_basic',()=>readBasicMaterial(file.name,buffer));
        const next=await importPreparedMaterial(resourceId,id,commandSchema.parse({
          action:'message',operationId,baseVersion,message:'仅提取基本信息',
          source:{id:operationId,label:`基本信息预读：${file.name.slice(0,150)}`,text:text||'未找到可读取的基本信息，请手动填写。'},
        }),true);
        const jobId=await saveMaterialJob(resourceId,id,file.name,buffer);
        after(()=>continueMaterial(resourceId,id,jobId));
        return Response.json({task:next,materialJob:{id:jobId,status:'pending',fileName:file.name}});
      }
      const includeImages = !targets || targets.includes("images");
      const imagesOnly = targets?.length === 1 && targets[0] === "images";
      const material = await traceStage("upload.extract_material", async () => {
        // DOCX 图题和附图可直接从文档关系读取，纯图片文档不要求有正文。
        if (imagesOnly && /\.docx$/i.test(file.name))
          return { text: "", tables: [], images: [], warnings: [] };
        if (/\.pdf$/i.test(file.name))
          return extractPdfDisclosureUpload(buffer, includeImages ? MAX_DISCLOSURE_IMAGES - task.state.images.length : undefined, task.state.images.length, resourceId);
        return { ...await extractDisclosureWritingMaterial({ fileName: file.name, buffer, cacheScope: resourceId }), images: [] };
      });
      const { text, tables } = material;
      if (!imagesOnly && (!text.trim() || disclosureMaterialLength(material) > 120000))
        return Response.json(
          {
            error: "文档为空或超过 12 万字，请拆分材料。文档内附图请单独上传。",
          },
          { status: 422 },
        );
      let imageWarnings: string[] = [...(material.warnings || [])];
      let embeddedImages: Array<{ name: string; data: Buffer; mime: string; caption?: string; sourceFigureNumber?: number }> = includeImages ? material.images : [];
      if (includeImages && /\.docx$/i.test(file.name)) embeddedImages = extractDocxImages(buffer);
      if (includeImages && /\.doc$/i.test(file.name)) {
        try {
          const assets = await extractLegacyDocAssets(buffer);
          imageWarnings.push(...assets.warnings);
          for (const item of assets.images) {
            try {
              const { mime } = imageSize(item.data);
              embeddedImages.push({ ...item, mime });
            } catch {
              imageWarnings.push("DOC 中有图片格式或尺寸不受支持，请单独提供该图片。");
            }
          }
          // DOC 的资源顺序不保证等于版面顺序。仅在图题编号完整且唯一时
          // 提供按顺序推测的名称，并提示用户核对，不能声称已定位图下文字。
          const titles = text.split(/\r?\n/).map(readFigureTitle).filter((title) => title !== null);
          if (embeddedImages.length && titles.length === embeddedImages.length &&
              titles.every((title, index) => title.number === index + 1) &&
              titles.every((title) => findFigureName(text, title.number) === title.name)) {
            embeddedImages = embeddedImages.map((item, index) => ({ ...item, caption: titles[index]!.name }));
            imageWarnings.push("DOC 图名根据完整图号顺序推测，图片位置未还原，请核对图名与图片是否对应。");
          }
        } catch {
          assertOperationActive();
          imageWarnings.push("DOC 附图读取失败，正文已保留，请单独上传附图。");
        }
      }
      // 重新提取只补入遗漏图片，不能把已导入的同一资源再追加一遍。
      const candidates=await Promise.all(embeddedImages.map(async item=>{
        for(const existing of task.state.images.filter(image=>image.name===item.name)) {
          const asset=await getDisclosureAsset(resourceId,id,existing.id);
          if(asset?.data.equals(item.data)) return undefined;
        }
        return item;
      }));
      embeddedImages=candidates.filter((item):item is NonNullable<typeof item>=>!!item);
      const remaining = MAX_DISCLOSURE_IMAGES - task.state.images.length;
      if (embeddedImages.length > remaining)
        imageWarnings.push(`每份交底书最多保存 ${MAX_DISCLOSURE_IMAGES} 张附图，本次有 ${embeddedImages.length - remaining} 张超出剩余名额。`);
      const importedImages = await mapWithConcurrency(
        embeddedImages.slice(0, remaining),
        4,
        async (item, index) => {
          assertOperationActive();
          const hash=createHash('sha256').update(`${id}:${operationId}:${index}`).digest('hex');
          const assetId = `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
          await traceStage("upload.save_embedded_image", () =>
            putDisclosureAsset(resourceId, id, assetId, item.mime, item.data),
          );
          return {
            id: assetId,
            name: item.name,
            caption: item.caption || "",
            sourceFigureNumber: item.sourceFigureNumber,
            detection: "pending" as const,
            reason: "由文档内嵌附图导入，尚未完成图片格式检查",
          };
        },
      );
      return Response.json({
        imageWarnings: [...new Set(imageWarnings)],
        task: await importPreparedMaterial(
          resourceId,
          id,
          commandSchema.parse({
            operationId,
            baseVersion,
            action: "message",
            source: { id: operationId, label: file.name.slice(0, 200), text: imagesOnly ? "" : text, tables: !imagesOnly && tables.length ? tables : undefined },
            message: `已导入材料：${file.name.slice(0, 200)}${importedImages.length ? `，同时提取 ${importedImages.length} 张内嵌附图，未识别到图片名称的附图请在技术方案步骤补充` : ""}`,
            images: importedImages,
          }),
          false,
          backgroundResource ? `${operationId}:text` : undefined,
          targets,
        ),
      });
    }
    if (task.state.images.length >= MAX_DISCLOSURE_IMAGES)
      return Response.json(
        { error: `每份交底书最多 ${MAX_DISCLOSURE_IMAGES} 张附图` },
        { status: 400 },
      );
    let dimensions;
    try {
      dimensions = imageSize(buffer);
    } catch (error) {
      return Response.json(
        { error: (error as Error).message },
        { status: 400 },
      );
    }
    const assetId = randomUUID();
    await traceStage("upload.save_image", () =>
      putDisclosureAsset(resourceId, id, assetId, dimensions.mime, buffer),
    );
    return Response.json({
      task: await executeDisclosure(
        resourceId,
        id,
        commandSchema.parse({
          operationId,
          baseVersion,
          action: "image",
          image: {
            section: writingStep === 1 ? "techBackground" : "technicalSolution",
            id: assetId,
            name: file.name.slice(0, 200),
            textOffset: form.has("textOffset") ? z.coerce.number().int().min(0).max(task.state.sections.technicalSolution.length).parse(form.get("textOffset")) : undefined,
            caption: normalizeFigureName(String(form.get("caption") || "")).slice(0,1000) || findFigureName(
              task.state.sources.filter(source=>/\.(?:doc|docx|pdf)$/i.test(source.label)).at(-1)?.text || task.state.sections.technicalSolution,
              task.state.images.length+1,
            ),
            detection: "pending",
            reason: "图片尚未检测，请进入技术方案步骤或点击问题检测与优化。",
          },
        }),
      ),
    });
  } catch (error) {
    recordProcessError("upload.request", error);
    return disclosureError(error);
  }
}
