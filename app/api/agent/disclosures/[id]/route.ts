import { getAnonymousResourceId } from "@/modules/conversations/server/anonymous-session";
import {
  withProcessTrace,
  recordProcessError,
  traceStage,
} from "@/infrastructure/observability/process-trace";
import { getDisclosureTask } from "@/modules/disclosure/server/task-service";
import { executeDisclosure } from "@/modules/disclosure/server/runtime";
import { commandSchema } from "@/modules/disclosure/contracts";
import { disclosureError, uuid } from "@/modules/disclosure/server/http";
import { cancellableRequest } from "@/infrastructure/operations/cancellation";
import { disclosureActionTimeoutMs } from "@/infrastructure/ai/runtime-config";
import { materialJob } from "@/modules/disclosure/server/staged-material";
import { extractionSectionReady } from '@/modules/disclosure/domain/extraction-readiness';
import type { SectionKey } from '@/modules/disclosure/contracts';
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 3600;
type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
  try {
    const task = await getDisclosureTask(
      await getAnonymousResourceId(),
      uuid.parse((await context.params).id),
    );
    return task
      ? Response.json({ task })
      : Response.json({ error: "交底书不存在或已过期" }, { status: 404 });
  } catch (error) {
    return disclosureError(error);
  }
}
export async function POST(request: Request, context: Context) {
  let command;
  try {
    command = commandSchema.parse(await request.json());
  } catch (error) {
    return disclosureError(error);
  }
  return cancellableRequest(request, await getAnonymousResourceId(), () => withProcessTrace("disclosure-action", () =>
    handlePost(command, context),
  ), { timeoutMs: disclosureActionTimeoutMs(command.action) });
}

async function handlePost(command: ReturnType<typeof commandSchema.parse>, context: Context) {
  try {
    const resourceId=await getAnonymousResourceId();
    const id=uuid.parse((await context.params).id);
    const extraction=await materialJob(resourceId,id);
    if(extraction && ['pending','running'].includes(extraction.status)) {
      const task=await getDisclosureTask(resourceId,id);
      if(!task) return Response.json({error:'任务不存在'},{status:404});
      const changed={...command.sections,...(command.solutionBlocks?{technicalSolution:command.solutionBlocks.map(block=>block.content).join('\n')}:{})};
      const affected=command.action==='save-step'
        ? (Object.keys(changed) as SectionKey[]).filter(section=>changed[section]!==task.state.sections[section])
        : command.section?[command.section]:[];
      if((command.action!=='save-step'&&!command.section) || affected.some(section=>!extractionSectionReady(task.state,section,extraction)))
        return Response.json({error:'对应内容仍在提取，完成后可编辑。'},{status:409});
    }
    // 图片和材料只允许由上传端点创建，不能借此注入他人资产。
    if (
      command.source ||
      command.image ||
      command.images ||
      command.action === "image"
    )
      return Response.json(
        { error: "请通过上传入口添加材料" },
        { status: 400 },
      );
    return Response.json({
      task: await traceStage(`disclosure.action.${command.action}`, async () =>
        executeDisclosure(
          resourceId,
          id,
          command,
        ),
      ),
    });
  } catch (error) {
    recordProcessError("disclosure.action", error);
    return disclosureError(error);
  }
}
