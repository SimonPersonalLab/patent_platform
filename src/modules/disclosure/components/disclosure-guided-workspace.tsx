"use client";
import { AlertMessage } from "@/shared/ui/alert";
import { extractionStepReady, isExtractionPending } from '@/modules/disclosure/domain/extraction-readiness';
import { optimizationNotNeeded } from "@/modules/disclosure/domain/optimization-value";
import { imageTextAnchor, imageTextOffset, moveImageOffset } from "@/modules/disclosure/domain/inline-image-layout";
import { SolutionInlineEditor } from "./solution-inline-editor";
import { DisclosureSectionTables } from "./disclosure-section-tables";
import { limits, proseSections } from "./guided/constants";
import {
  ChapterEditor,
  InlineFigure,
  notifyCursorRequired,
  SectionEditor,
  UndoOptimizationButton,
  type ChapterSection,
} from "./guided/chapter-editor";
import {
  ChapterSuggestion,
  SolutionSuggestion,
} from "./guided/chapter-suggestion";
import {
  GenerationDirectionInput,
  KeywordEditor,
} from "./guided/keyword-editor";
import { DocumentPreview } from "./guided/document-preview";
import { MaterialUploadDialog } from "./guided/material-upload-dialog";
import { MaterialStatusBanner, type MaterialProgress } from "./guided/material-status-banner";
import { SolutionFindings } from "./guided/problem-finding-content";
import { RevisionContent } from "./guided/revision-content";
import { reflowDisclosureProse } from "@/modules/disclosure/domain/prose-layout";
import { isSectionImpactReminder } from "@/modules/disclosure/domain/dependencies";
import { readDisclosureResponse } from "@/modules/disclosure/client/response";
import { isOperationAbort, useCancellableOperation } from "@/shared/hooks/use-cancellable-operation";

import { v4 as uuidv4 } from "uuid";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ImagePlus,
  Loader2,
  Plus,
  Sparkles,
} from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { WorkflowSteps } from "@/shared/ui/workflow-steps";
import { WorkspaceHeader } from "@/modules/workspace/components/workspace-header";
import { Input } from "@/shared/ui/input";
import {
  MAX_DISCLOSURE_IMAGES,
  initialState,
  sectionKeys,
  sectionLabels,
  type DisclosureTask,
  type DisclosureState,
  type MaterialTarget,
  type SectionKey,
} from "@/modules/disclosure/contracts";
import {
  inspectTechnicalSolution,
  getUserTechnicalSolution,
} from "@/modules/disclosure/domain/technical-solution-policy";
import { findDisclosureSuggestion } from "@/modules/disclosure/domain/chapter-policy";
import {
  writingSteps,
  getDisclosureWritingStep,
  getDisclosureReviewedStep,
  writingDraftKey,
  missingWritingFields,
  shouldCheckOnFirstSolutionEntry,
} from "@/modules/disclosure/domain/writing-flow";
import {
  DisclosureTools,
  type DisclosureAction,
  type DisclosureTool,
} from "./disclosure-tools";

type Sections = DisclosureState["sections"];
type Blocks = NonNullable<DisclosureState["solutionBlocks"]>;
type Keywords = NonNullable<DisclosureState["keywords"]>;
type TaskSummary = {
  id: string;
  title: string;
  version: number;
  updatedAt: string;
};
export type DisclosureWorkspaceHandle = {
  flushDraft: () => Promise<boolean>;
};
const disclosureSteps = writingSteps.map((label, index) => ({
  label,
  shortLabel: ["信息", "背景", "方案", "效果", "文档"][index],
}));
const sectionStep = (section: SectionKey) =>
  section === "techBackground"
    ? 1
    : section === "technicalSolution"
      ? 2
      : ["beneficialEffects", "protectionPoints"].includes(section)
        ? 3
        : 0;
const inferredStep = (task: DisclosureTask) =>
  getDisclosureWritingStep(task.state);
const blocksFor = (state: DisclosureState): Blocks =>
  state.solutionBlocks?.length &&
  state.solutionBlocks.map((block) => block.content).join("\n") ===
    state.sections.technicalSolution
    ? state.solutionBlocks
    : [{ id: "solution", content: state.sections.technicalSolution }];
export function DisclosureGuidedWorkspace({
  embedded = false,
  active = true,
  initialConversationId,
  initialTaskId,
  requestKey,
  onExit,
  onTaskChange,
  onBusyChange,
  ref,
}: {
  embedded?: boolean;
  active?: boolean;
  initialConversationId?: string | null;
  initialTaskId?: string | null;
  requestKey?: number;
  onExit?: () => void;
  onTaskChange?: (task: DisclosureTask) => void;
  onBusyChange?: (busy: boolean) => void;
  ref?: Ref<DisclosureWorkspaceHandle>;
}) {
  const searchParams = useSearchParams();
  const conversationId = embedded
    ? initialConversationId
    : searchParams.get("conversationId");
  const [task, setTask] = useState<DisclosureTask | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [step, setStep] = useState(0);
  const [logicCheck, setLogicCheck] = useState<{ key: string; status: "running" | "done" | "failed" } | null>(null);
  const [sections, setSections] = useState<Sections>(initialState().sections);
  const [blocks, setBlocks] = useState<Blocks>([
    { id: "solution", content: "" },
  ]);
  const [revisionMode, setRevisionMode] = useState(false);
  const [chapterRevisionMode, setChapterRevisionMode] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [optimizationFeedback, setOptimizationFeedback] = useState<string | null>(null);
  const [generationSection, setGenerationSection] = useState<SectionKey | null>(null);
  const [generationDirections, setGenerationDirections] = useState<Partial<Record<SectionKey, string>>>({});
  useEffect(() => {
    setGenerationSection(null);
    setGenerationDirections({});
  }, [task?.id]);
  const [keywords, setKeywords] = useState<Keywords>([]);
  const [activeCheck, setActiveCheck] = useState<DisclosureAction | null>(null);
  const [termFeedback, setTermFeedback] = useState("");
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [imageOffsets, setImageOffsets] = useState<Record<string, number>>({});
  const imageCursor = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [error, setError] = useState("");
  const [materialStatus, setMaterialStatus] = useState<{ taskId: string; progress: NonNullable<MaterialProgress> } | null>(null);
  const [materialPollRevision, setMaterialPollRevision] = useState(0);
  const materialProgress = materialStatus && materialStatus.taskId === task?.id
    ? materialStatus.progress
    : null;
  const materialPending = isExtractionPending(materialProgress);
  const [chapterOptimizationFeedback, setChapterOptimizationFeedback] = useState<{
    taskId: string;
    section: SectionKey;
    original: string;
    message: string;
  } | null>(null);
  const operation = useCancellableOperation();
  const requestJson = async (url: string, init?: RequestInit) =>
    readDisclosureResponse(await operation.request(url, init));
  const [cancellingTask, setCancellingTask] = useState(false);
  const commandInFlight = useRef<string | null>(null);
  const tableChangePending = useRef(false);
  const [panel, setPanel] = useState<DisclosureTool | null>(null);
  const content = useRef<HTMLElement>(null);
  const [uploadingTargets, setUploadingTargets] = useState<MaterialTarget[]>();
  const solutionImageInput = useRef<HTMLInputElement>(null);
  const solutionTail = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const activeId = useRef<string | null>(null);
  const savePromise = useRef<Promise<boolean> | null>(null);
  const failedDraft = useRef<string | null>(null);
  const operationBusy = busy || cancellingTask || operation.cancelling || task?.status === "running";
  const materialBlocksEditing = !!task && !extractionStepReady(task.state, step, materialProgress);
  const working = operationBusy || materialBlocksEditing;
  const lockedTargets = materialPending ? materialProgress?.progress?.targets : undefined;
  const fieldDisabled = (section: SectionKey) => uploadingTargets
    ? uploadingTargets.includes(section)
    : !!working || !!lockedTargets?.includes(section);
  const draft = {
    sections: {
      ...sections,
      technicalSolution: blocks.map((block) => block.content).join("\n"),
    },
    solutionBlocks: blocks,
    keywords: keywords.filter((item) => item.term.trim()),
    captions: (task?.state.images || []).map((image) => ({
      id: image.id,
      caption: captions[image.id] ?? image.caption,
      textOffset: imageOffsets[image.id],
    })),
    writingStep: step,
  };
  // 自动保存未锁定的输入时，不把编辑器自动排版的差异写回正在提取的章节。
  if (task && lockedTargets) {
    for (const target of lockedTargets) {
      if (target === "images") continue;
      Object.assign(draft.sections, { [target]: task.state.sections[target] });
      if (target === "technicalSolution") draft.solutionBlocks = blocksFor(task.state);
    }
  }
  const hasUnplacedImages = task?.state.images.some((image, index) =>
    image.section !== "techBackground" && imageOffsets[image.id] === undefined &&
    imageTextAnchor({ ...image, caption: captions[image.id] ?? image.caption }, index, draft.sections.technicalSolution) === undefined,
  );
  const draftKey = writingDraftKey(draft);
  const logicCheckKey = `${task?.id || ""}:${draftKey}`;
  const savedKey = (current: DisclosureTask | null) => {
    const state = current?.state || initialState();
    return writingDraftKey({
      sections: state.sections,
      solutionBlocks: blocksFor(state),
      keywords: state.keywords || [],
      captions: state.images.map((image) => ({
        id: image.id,
        caption: image.caption,
        textOffset: image.textOffset,
      })),
      writingStep: current ? inferredStep(current) : 0,
    });
  };
  const dirty = draftKey !== savedKey(task);
  // 自动保存只更新服务端基线，不能用返回的旧快照覆盖保存期间继续输入的内容。
  const latest = useRef({ task, draft, draftKey, working, operationBusy });
  latest.current = { task, draft, draftKey, working, operationBusy };
  const autosaveRef = useRef<() => Promise<boolean>>(async () => true);
  const refreshList = async () => {
    const data = await requestJson("/api/agent/disclosures");
    setTasks(data.items);
  };
  const applyTask = (next: DisclosureTask) => {
    setTermFeedback("");
    if (activeId.current !== next.id) { setRevisionMode(false); setChapterRevisionMode({}); setOptimizationFeedback(null); }
    if (activeId.current !== next.id && next.state.materialExtractionIssue)
      setError(next.state.materialExtractionIssue.message);
    latest.current.task = next;
    failedDraft.current = null;
    setSaveError("");
    activeId.current = next.id;
    setTask(next);
    setStep(inferredStep(next));
    const original = next.state.sections.technicalSolution;
    let originalStart = 0;
    let formattedStart = 0;
    const formattedBlocks = blocksFor(next.state).map((block) => {
      const formatted = reflowDisclosureProse(block.content);
      const result = { block: { ...block, content: formatted.text }, originalStart, formattedStart, mapOffset: formatted.mapOffset };
      originalStart += block.content.length + 1;
      formattedStart += formatted.text.length + 1;
      return result;
    });
    const editorSections = { ...next.state.sections };
    for (const section of proseSections) editorSections[section] = reflowDisclosureProse(editorSections[section]).text;
    editorSections.technicalSolution = formattedBlocks.map(({ block }) => block.content).join("\n");
    setSections(editorSections);
    setBlocks([{ id: "solution", content: editorSections.technicalSolution }]);
    setKeywords(next.state.keywords || []);
    setCaptions(
      Object.fromEntries(
        next.state.images.map((image) => [image.id, image.caption]),
      ),
    );
    setImageOffsets(Object.fromEntries(next.state.images.flatMap(image => {
      if (image.textOffset === undefined) return [];
      const offset = Math.min(image.textOffset, original.length);
      const block = formattedBlocks.findLast((item) => item.originalStart <= offset);
      return [[image.id, block ? block.formattedStart + block.mapOffset(offset - block.originalStart) : offset]];
    })));
    imageCursor.current = null;
    if (!embedded)
      window.history.replaceState(null, "", `/disclosure?id=${next.id}`);
  };
  const load = async (id: string) => {
    if (!(await flushDraft())) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const loadingOperation = operation.begin();
    try {
      const data = await requestJson(`/api/agent/disclosures/${id}`);
      applyTask(data.task);
      setPanel(null);
    } catch (err) {
      if (isOperationAbort(err)) return;
      setError((err as Error).message);
    } finally {
      operation.finish(loadingOperation);
      inFlight.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    let disposed = false;
    refreshList().catch((err) => {
      if (!disposed) setError(err.message);
    });
    const id = embedded
      ? initialTaskId
      : new URLSearchParams(window.location.search).get("id");
    if (id) void load(id);
    else if (conversationId) void loadConversation(conversationId);
    return () => {
      disposed = true;
    };
  }, [conversationId, initialTaskId, embedded, requestKey]);
  useEffect(() => {
    if (task) onTaskChange?.(task);
  }, [task?.id, task?.version, task?.status, onTaskChange]);
  useEffect(() => {
    onBusyChange?.(!!working || saving);
  }, [working, saving, onBusyChange]);
  useEffect(() => {
    if (task?.status !== "running" || cancellingTask) return;
    const id = task.id;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const data = await requestJson(`/api/agent/disclosures/${id}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && activeId.current === id) {
          if (latest.current.draftKey !== savedKey(latest.current.task)) {
            latest.current.task = data.task;
            setTask(data.task);
          } else applyTask(data.task);
        }
      } catch {
        /* 短暂断网后继续轮询。 */
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 3000);
      }
    };
    timer = setTimeout(poll, 3000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [task?.id, task?.status, cancellingTask]);
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [step, task?.id]);
  const create = async () => {
    const data = await requestJson("/api/agent/disclosures", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    return data.task as DisclosureTask;
  };
  const post = async (current: DisclosureTask, input: DisclosureAction) => {
    const command = {
      ...input,
      operationId: uuidv4(),
      baseVersion: current.version,
    };
    commandInFlight.current = command.operationId;
    const data = await requestJson(`/api/agent/disclosures/${current.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-disclosure-action": "true" },
      body: JSON.stringify(command),
    });
    applyTask(data.task);
    return data.task as DisclosureTask;
  };
  const save = async (current: DisclosureTask, nextStep?: number) => {
    const draft = {
      ...latest.current.draft,
      writingStep: nextStep ?? latest.current.draft.writingStep,
    };
    if (writingDraftKey(draft) === savedKey(current)) return current;
    const next = await post(current, {
      action: "save-step",
      ...draft,
    });
    return next;
  };
  const autosave = (): Promise<boolean> => {
    if (savePromise.current) return savePromise.current;
    const snapshot = latest.current;
    if (snapshot.draftKey === savedKey(snapshot.task)) {
      failedDraft.current = null;
      setSaveError("");
      return Promise.resolve(true);
    }
    if (inFlight.current || snapshot.working) return Promise.resolve(false);
    inFlight.current = true;
    setSaving(true);
    setSaveError("");
    const savingOperation = operation.begin();
    const pending = (async () => {
      try {
        let current = snapshot.task;
        if (!current) {
          current = await create();
          latest.current.task = current;
          activeId.current = current.id;
          setTask(current);
          if (!embedded)
            window.history.replaceState(
              null,
              "",
              `/disclosure?id=${current.id}`,
            );
        }
        const operationId = uuidv4();
        commandInFlight.current = operationId;
        const data = await requestJson(`/api/agent/disclosures/${current.id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save-step",
            ...snapshot.draft,
            operationId,
            baseVersion: current.version,
          }),
        });
        latest.current.task = data.task;
        activeId.current = data.task.id;
        setTask(data.task);
        failedDraft.current = null;
        void refreshList().catch(() => {});
        return true;
      } catch (err) {
        if (isOperationAbort(err)) return false;
        failedDraft.current = snapshot.draftKey;
        setSaveError((err as Error).message || "自动保存失败");
        // 响应丢失时服务端可能已经提交，刷新版本基线后再重试，保留本地输入。
        const current = latest.current.task;
        if (current)
          await requestJson(`/api/agent/disclosures/${current.id}`)
            .then((data) => {
              const live=latest.current;
              const liveTask=live.task;
              if(liveTask && liveTask.id===data.task.id) {
                const incoming=data.task as DisclosureTask;
                setSections(previous=>{
                  const merged={...previous};
                  for(const section of sectionKeys) {
                    if(live.draft.sections[section]===liveTask.state.sections[section] && section!=='technicalSolution') Object.assign(merged,{[section]:incoming.state.sections[section]});
                  }
                  return merged;
                });
                if(live.draft.sections.technicalSolution===liveTask.state.sections.technicalSolution) setBlocks(blocksFor(incoming.state));
              }
              latest.current.task = data.task;
              setTask(data.task);
            })
            .catch(() => {});
        if (latest.current.draftKey === savedKey(latest.current.task)) {
          failedDraft.current = null;
          setSaveError("");
          return true;
        }
        return false;
      } finally {
        operation.finish(savingOperation);
        inFlight.current = false;
        savePromise.current = null;
        setSaving(false);
      }
    })();
    savePromise.current = pending;
    return pending;
  };
  autosaveRef.current = autosave;
  const flushDraft = async () => {
    if (savePromise.current && !(await savePromise.current)) return false;
    while (latest.current.draftKey !== savedKey(latest.current.task)) {
      if (!(await autosaveRef.current())) return false;
    }
    return true;
  };
  useImperativeHandle(ref, () => ({ flushDraft }));
  const exit = async () => {
    if (await flushDraft()) onExit?.();
  };
  useEffect(() => {
    if (!dirty || working || saving || failedDraft.current === draftKey) return;
    const timer = setTimeout(
      () => void autosaveRef.current(),
      active ? 800 : 0,
    );
    return () => clearTimeout(timer);
  }, [draftKey, dirty, working, saving, active]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!tableChangePending.current && latest.current.draftKey === savedKey(latest.current.task)) return;
      // 保存尚未完成时避免刷新直接丢弃草稿；通常自动保存后不会出现提示。
      void autosaveRef.current();
      event.preventDefault();
      event.returnValue = "";
    };
    const visibilityChange = () => {
      if (document.visibilityState === "hidden") void autosaveRef.current();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", visibilityChange);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", visibilityChange);
    };
  }, []);
  const run = async (
    action: (current: DisclosureTask) => Promise<DisclosureTask>,
    preserveDraft = false,
  ) => {
    if (savePromise.current && !(await savePromise.current)) return;
    if (inFlight.current || operationBusy) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const runningOperation = operation.begin();
    let current = latest.current.task;
    try {
      current = current || (await create());
      if (latest.current.task?.id !== current.id) {
        latest.current.task = current;
        activeId.current = current.id;
        setTask(current);
      }
      const next = await action(current);
      // 按范围上传只创建后台任务，等待响应时未勾选的输入框仍可编辑。
      if (preserveDraft) {
        latest.current.task = next;
        setTask(next);
        if (!embedded) window.history.replaceState(null, "", `/disclosure?id=${next.id}`);
      } else applyTask(next);
      void refreshList().catch(() => {});
      return next;
    } catch (err) {
      if (isOperationAbort(err)) return;
      setError((err as Error).message);
      // 保存后的工具失败也保留已提交内容；输入未保存时不覆盖本地草稿。
      if (current) {
        const failedId = current.id;
        // 失败恢复不阻塞 finally；过期快照不得覆盖后来任务或未保存的草稿。
        void fetch(`/api/agent/disclosures/${failedId}`, { signal: AbortSignal.timeout(5_000) })
          .then(readDisclosureResponse)
          .then((data) => {
            if (activeId.current !== failedId || inFlight.current ||
              data.task.version < (latest.current.task?.version ?? 0)) return;
            latest.current.task = data.task;
            setTask(data.task);
          }).catch(() => {});
      }
    } finally {
      operation.finish(runningOperation);
      inFlight.current = false;
      setBusy(false);
    }
  };
  const loadConversation = async (id: string) => {
    if (!(await flushDraft())) return;
    if (id === task?.conversationId || inFlight.current || working) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const loadingOperation = operation.begin();
    try {
      const data = await requestJson(
        `/api/agent/disclosures?conversationId=${encodeURIComponent(id)}`,
      );
      applyTask(data.task);
      setPanel(null);
    } catch (err) {
      if (isOperationAbort(err)) return;
      setError((err as Error).message);
    } finally {
      operation.finish(loadingOperation);
      inFlight.current = false;
      setBusy(false);
    }
  };
  const newTask = async () => {
    if (!(await flushDraft())) return;
    if (inFlight.current || working) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const creatingOperation = operation.begin();
    try {
      applyTask(await create());
      setPanel(null);
      await refreshList();
    } catch (err) {
      if (isOperationAbort(err)) return;
      setError((err as Error).message);
    } finally {
      operation.finish(creatingOperation);
      inFlight.current = false;
      setBusy(false);
    }
  };
  const cancelRunning = async () => {
    if (cancellingTask) return;
    setCancellingTask(true);
    const current = latest.current.task;
    const expectedOperation = current?.pending?.operationId || commandInFlight.current;
    failedDraft.current = latest.current.draftKey;
    try {
      await operation.cancel();
      if (current) {
        if (expectedOperation) {
          await fetch(`/api/agent/disclosures/${current.id}/cancel`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ operationId: expectedOperation }), signal: AbortSignal.timeout(15_000),
          }).then(readDisclosureResponse);
        }
        const response = await fetch(`/api/agent/disclosures/${current.id}`, { signal: AbortSignal.timeout(15_000) });
        const data = await readDisclosureResponse(response);
        // 仅刷新版本与任务状态，不用服务端快照覆盖尚未保存的本地输入。
        latest.current.task = data.task;
        setTask(data.task);
      }
      setError("");
      toast.info("已取消，已保存的内容保留");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "取消未完成，请重试"); }
    finally { setCancellingTask(false); }
  };
  const perform = async (input: DisclosureAction) => {
    const checking = input.action === "explain-terms" || input.action === "check-images";
    const changesTable = input.action === "paste-table" || input.action === "remove-table";
    if (changesTable && tableChangePending.current) {
      toast.info("上一张表格仍在保存，请稍后重试。");
      return;
    }
    if (changesTable) tableChangePending.current = true;
    if (checking) setActiveCheck(input);
    try {
      const next = await run(async (current) => {
        // 等待之前的自动保存后，按最新草稿和已提交的版本重新判定是否需要保存。
        return post(await save(current), input);
      });
      if (input.action === "paste-table" && next) toast.success("已将表格添加到本章末尾。");
      if (input.action === "explain-terms" && next) {
        const reply = next.state.messages.at(-1);
        if (reply?.role === "assistant") setTermFeedback(reply.text);
      }
    } finally {
      if (changesTable) tableChangePending.current = false;
      if (checking) setActiveCheck(null);
    }
  };
  const nextStep = async () => {
    const draft = {
      ...(task?.state || initialState()),
      sections: {
        ...sections,
        technicalSolution: blocks.map((block) => block.content).join("\n"),
      },
    };
    const missing = missingWritingFields(draft, step + 1);
    if (missing.length) {
      setError(`请填写${missing.map((field) => sectionLabels[field]).join("、")}`);
      return;
    }
    await run(async (current) => {
      const checkSolution = shouldCheckOnFirstSolutionEntry(
        { ...current.state, sections: draft.sections },
        step + 1,
      );
      current = await save(current, step + 1);
      if (checkSolution && !materialPending) current = await post(current, { action: "check-solution" });
      return current;
    });
  };
  const goTo = async (index: number) => {
    await run((current) => save(current, index));
  };
  useEffect(() => {
    if (step !== 4) {
      if (logicCheck) setLogicCheck(null);
      return;
    }
    if (!task || working || saving || dirty || inFlight.current || materialPending || logicCheck?.key === logicCheckKey) return;
    const key = logicCheckKey;
    setLogicCheck({ key, status: "running" });
    void run(current => post(current, { action: "check" })).then(next => {
      const completed = next?.state.messages.at(-1)?.text.startsWith("章节逻辑核查完成");
      setLogicCheck(previous => previous?.key === key ? { key, status: completed ? "done" : "failed" } : previous);
    });
  }, [step, task?.id, working, saving, dirty, logicCheckKey, logicCheck, materialPending]);
  const optimize = async () => {
    setOptimizationFeedback(null);
    const next = await run(async (current) => {
      current = await save(current);
      return post(current, { action: "optimize-solution" });
    });
    if (!next) return;
    const optimized = findDisclosureSuggestion(next.state, "technicalSolution");
    const failures = next.state.issues.filter((item) => item.section === "technicalSolution" && /语言优化|语言和格式优化|核心技术方案的生成或改写|问题检测工具暂未完成|英文缩写提取暂未完成/.test(item.message)).map((item) => item.message);
    setOptimizationFeedback([optimized ? "已生成语言优化建议，请查看并选择是否采用。" : failures.length ? "本次部分处理未完成，不能据此确认技术方案无需修改。" : `${optimizationNotNeeded} AI 优化内容仅供参考。`, ...failures].join(" "));
  };
  const optimizeChapter = async (
    section: "techBackground" | "beneficialEffects" | "protectionPoints",
    direction?: string,
  ) => {
    if (!sections[section].trim() && !direction?.trim()) {
      setGenerationSection(section);
      return;
    }
    setChapterOptimizationFeedback(null);
    const assessment = inspectTechnicalSolution(
      blocks.map((block) => block.content).join("\n"),
    );
    if (section === "techBackground" && (!sections.inventionName.trim() || !sections.technicalField.trim())) {
      setError("请先填写发明名称和技术领域。");
      return;
    }
    if (!assessment.ready && section !== "techBackground") {
      setError("请先完善核心技术方案，再优化本章节。");
      return;
    }
    const next = await run(async (current) => {
      current = await save(current);
      return post(current, {
        action: "revise",
        section,
        message: direction?.trim()
          ? `根据已有资料生成本章节参考初稿。用户希望的生成方向：${direction.trim()}。该方向用于选择论述重点，具体事实与技术关系仍须由已有资料支撑。`
          : "修复上下文逻辑，改写明显的口语表达，并用原稿和核心方案补足本章的必要内容。",
      });
    });
    if (!next) return;
    if (findDisclosureSuggestion(next.state, section)) {
      setGenerationSection(null);
      return;
    }
    if (next.state.messages.at(-1)?.text === optimizationNotNeeded) {
      toast.info(optimizationNotNeeded, { description: "AI 优化内容仅供参考。" });
    } else {
      setChapterOptimizationFeedback({
        taskId: next.id,
        section,
        original: reflowDisclosureProse(next.state.sections[section]).text,
        message: next.state.issues.findLast((item) => item.section === section)?.message ||
          "章节优化未完成，已保留原稿。",
      });
    }
  };
  const trackMaterial = (taskId: string, progress: NonNullable<MaterialProgress>) => {
    setMaterialStatus({ taskId, progress });
    setMaterialPollRevision((previous) => previous + 1);
  };
  const upload = async (file: File, targets?: MaterialTarget[]) => {
    const currentStep = latest.current.draft.writingStep;
    const isTechnicalImage = /\.(?:png|jpe?g)$/i.test(file.name);
    if (currentStep !== 0 && !([1, 2].includes(currentStep) && isTechnicalImage)) {
      setError("文档材料请在基本信息步骤上传，技术方案步骤仅支持技术图片。");
      return;
    }
    const previousSections = { ...latest.current.draft.sections };
    const insertionOffset = imageCursor.current;
    let imageWarnings: string[] = [];
    let staged=false;
    setUploadingTargets(targets);
    if (targets && !(await flushDraft())) {
      setUploadingTargets(undefined);
      return;
    }
    const next = await run(async (current) => {
      if (!targets) current = await save(current);
      const form = new FormData();
      form.set("file", file);
      for (const target of targets || []) form.append("targets", target);
      if (currentStep === 2 && isTechnicalImage) form.set("textOffset", String(Math.min(insertionOffset ?? current.state.sections.technicalSolution.length, current.state.sections.technicalSolution.length)));
      form.set("baseVersion", String(current.version));
      commandInFlight.current = uuidv4();
      form.set("operationId", commandInFlight.current);
      const data = await requestJson(
        `/api/agent/disclosures/${current.id}/upload`,
        { method: "POST", body: form },
      );
      imageWarnings = Array.isArray(data.imageWarnings) ? data.imageWarnings : [];
      if (data.materialJob) {
        staged = true;
        trackMaterial(current.id, data.materialJob);
      }
      return data.task;
    }, !!targets);
    setUploadingTargets(undefined);
    if (!next) return;
    if (staged) { toast.success("已上传附件，正在后台提取内容"); return; }
    if (imageWarnings.length) toast.warning(imageWarnings.join("；"));
    if (/\.(?:doc|docx|pdf)$/i.test(file.name)) {
      const failure = next.state.issues.find(
        (issue) =>
          /材料/.test(issue.message) && /未完成|失败|异常/.test(issue.message),
      );
      if (failure) {
        setError(failure.message);
        toast.warning("材料已保存，内容提取未完成");
        return;
      }
      const imported = sectionKeys.filter(
        (section) =>
          next.state.sections[section].trim() &&
          next.state.sections[section] !== previousSections[section],
      );
      if (!imported.length) {
        setError(
          "材料已保存，未提取到可新增填入的内容。请核对材料或手动填写。",
        );
        toast.info("未新增填入内容");
        return;
      }
      toast.success(`已提取 ${imported.length} 项内容`);
      return;
    }
    toast.success("图片已保存");
  };
  useEffect(() => {
    const id = task?.id;
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let importedVersion = -1;
    // 附件状态查询独立于编辑和自动保存，未确认有附件任务时不锁定编辑。
    const fetchStatus = (path: string) => fetch(`/api/agent/disclosures/${id}${path}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
    }).then(readDisclosureResponse);
    const poll = async () => {
      let retry = true;
      try {
        const { materialJob } = await fetchStatus("/upload");
        if (controller.signal.aborted || activeId.current !== id) return;
        if (!materialJob) {
          setMaterialStatus(null);
          retry = false;
          return;
        }
        const terminal = ["done", "failed"].includes(materialJob.status);
        if (!terminal) setMaterialStatus({ taskId: id, progress: materialJob });
        if ((terminal || materialJob.progress?.phase === "visual") && !inFlight.current && (!latest.current.operationBusy || latest.current.task?.status === "running")) {
          const response = await fetchStatus("");
          if (controller.signal.aborted || inFlight.current || (latest.current.operationBusy && latest.current.task?.status !== "running")) return;
          const snapshot=latest.current, next=response.task as DisclosureTask;
          if (snapshot.task?.id !== id || next.version < snapshot.task.version) return;
          if(!terminal && importedVersion===next.version) return;
          const keepLocal = (section: SectionKey) =>
            snapshot.draft.sections[section] !== snapshot.task!.state.sections[section];
          const merged={...next.state.sections};
          for(const section of sectionKeys) {
            if(keepLocal(section)) Object.assign(merged,{[section]:snapshot.draft.sections[section]});
          }
          const keepBlocks=keepLocal("technicalSolution");
          const currentStep=snapshot.draft.writingStep;
          applyTask(next);
          setSections(merged);
          if(keepBlocks) setBlocks(snapshot.draft.solutionBlocks);
          if(JSON.stringify(snapshot.draft.keywords)!==JSON.stringify(snapshot.task.state.keywords)) setKeywords(snapshot.draft.keywords);
          const changedCaptions=snapshot.draft.captions.filter(image=>image.caption!==snapshot.task!.state.images.find(existing=>existing.id===image.id)?.caption);
          if(changedCaptions.length) setCaptions(previous=>({...previous,...Object.fromEntries(changedCaptions.map(image=>[image.id,image.caption]))}));
          setStep(currentStep);
          setMaterialStatus({ taskId: id, progress: materialJob });
          importedVersion = next.version;
          if (materialJob.warnings?.length) toast.warning(materialJob.warnings.join("；"));
          retry = !terminal;
        }
      } catch { /* 网络恢复后继续查询，提取任务保存在服务端。 */ }
      finally {
        if (retry && !controller.signal.aborted) timer = setTimeout(poll, 2500);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [task?.id, materialPollRevision]);
  const exportFile = async () => {
    if (!task || working || materialPending) return;
    if (logicCheck?.key !== logicCheckKey || logicCheck.status === "running") return;
    await run(async (current) => {
      if (dirty) throw new Error("请先保存修改后再下载");
      const response = await operation.request(
        `/api/agent/disclosures/${current.id}/export?version=${current.version}`,
      );
      if (!response.ok) await readDisclosureResponse(response);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `专利交底书-${current.state.sections.inventionName || current.version}.docx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return current;
    });
  };
  const retryMaterial = async () => {
    const id = task?.id;
    if (!id) return;
    const targets = materialProgress?.progress?.targets;
    setUploadingTargets(targets);
    try {
      if (targets && !(await flushDraft())) return;
      await requestJson(`/api/agent/disclosures/${id}/upload`, {
        method: "PATCH",
      });
      if (activeId.current !== id) return;
      trackMaterial(id, { status: "pending", progress: materialProgress?.progress });
      setError("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "重试请求失败，请稍后再试");
    } finally {
      setUploadingTargets(undefined);
    }
  };
  const cancelMaterialExtraction = async () => {
    try {
      await requestJson(`/api/agent/disclosures/${task!.id}/upload`, {
        method: "DELETE",
      });
      toast.info("已请求停止提取，已保存的正文将保留。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "取消失败，请重试");
    }
  };
  const openSection = (section: SectionKey, value?: string) => {
    setPanel(null);
    setStep(sectionStep(section));
    if (value !== undefined && !fieldDisabled(section)) {
      setSections((prev) => ({ ...prev, [section]: value }));
      if (section === "technicalSolution")
        setBlocks([{ id: "solution", content: value }]);
    }
  };
  const updateSection = (section: SectionKey, value: string) => {
    if (fieldDisabled(section)) return;
    setSections((prev) => ({ ...prev, [section]: value }));
    setError("");
  };
  const suggestion = task ? findDisclosureSuggestion(task.state, "technicalSolution") : undefined;
  const inlineFigure = (id: string) => (
    <InlineFigure
      task={task}
      imageId={id}
      caption={captions[id]}
      disabled={!!working}
      onCaptionChange={(value) =>
        setCaptions((prev) => ({ ...prev, [id]: value }))
      }
      onMoveToCursor={() => {
        if (imageCursor.current !== null)
          setImageOffsets((prev) => ({ ...prev, [id]: imageCursor.current! }));
        else notifyCursorRequired();
      }}
      onRemove={() => void perform({ action: "remove-image", imageId: id })}
      checking={activeCheck?.action === "check-images" && (!activeCheck.imageId || activeCheck.imageId === id)}
      onCheck={() => void perform({ action: "check-images", imageId: id })}
    />
  );
  const solutionSuggestion = () => (
    <SolutionSuggestion
      suggestion={suggestion}
      currentText={draft.sections.technicalSolution}
      disabled={!!working}
      dirty={dirty}
      onAccept={() => {
        setOptimizationFeedback(null);
        void perform({ action: "accept", section: "technicalSolution" });
      }}
    />
  );
  const assessment = inspectTechnicalSolution(
    task ? getUserTechnicalSolution(task.state) : "",
  );
  const hasSubmittedSolution =
    !!task?.state.sources.some(
      (source) =>
        (source.label === "用户编辑：technicalSolution" ||
          !source.label.startsWith("用户编辑：")) &&
        source.text.trim(),
    ) ||
    !!task?.state.technicalSolutionQuotes?.length ||
    !!task?.state.images.length;
  const maxStep = task ? getDisclosureReviewedStep(task.state) : 0;
  const shownCoreReminder =
    step === 2 &&
    hasSubmittedSolution &&
    !working &&
    !assessment.ready &&
    task?.status === "idle";
  const solutionMessages = hasSubmittedSolution
    ? (task?.state.issues || []).filter(issue => issue.section === "technicalSolution").map(issue => issue.message)
    : [];
  const solutionCheckFailure = solutionMessages.find(message => message.startsWith("问题检测工具暂未完成"));
  const solutionIssues = [...new Set(solutionMessages)].filter(message =>
    !isSectionImpactReminder(message) &&
    message !== "文稿或附图已修改，请复核章节一致性和图文关系" &&
    message !== solutionCheckFailure &&
    (!shownCoreReminder || message !== assessment.message),
  );
  const undoOptimizationButton = (section: SectionKey) => (
    <UndoOptimizationButton
      task={task}
      section={section}
      disabled={fieldDisabled(section)}
      dirty={dirty}
      onUndo={() => {
        if (section === "technicalSolution") setOptimizationFeedback(null);
        void perform({ action: "undo-optimization", section });
      }}
    />
  );
  const editor = (section: SectionKey, minHeight = "min-h-72") => (
    <SectionEditor
      section={section}
      value={sections[section]}
      disabled={fieldDisabled(section)}
      minHeight={minHeight}
      onChange={(value) => updateSection(section, value)}
    />
  );
  const chapterEditor = (
    section: ChapterSection,
    minHeight?: string,
  ) => (
    <ChapterEditor
      section={section}
      task={task}
      value={sections[section]}
      disabled={fieldDisabled(section)}
      dirty={dirty}
      revisionVisible={!!chapterRevisionMode[section]}
      minHeight={minHeight}
      onToggleRevision={() =>
        setChapterRevisionMode((prev) => ({ ...prev, [section]: !prev[section] }))
      }
      onChange={(value) => updateSection(section, value)}
      onPasteTable={tableRows => void perform({ action: "paste-table", section, tableRows })}
      onRemoveTable={tableId => void perform({ action: "remove-table", section, tableId })}
      onUndo={() => void perform({ action: "undo-optimization", section })}
    />
  );
  const chapterSuggestion = (section: SectionKey) => (
    <ChapterSuggestion
      task={task}
      section={section}
      currentText={sections[section]}
      feedback={chapterOptimizationFeedback}
      disabled={fieldDisabled(section)}
      dirty={dirty}
      onAccept={() => void perform({ action: "accept", section })}
    />
  );
  const generationDirectionInput = (section: ChapterSection) => {
    if (generationSection !== section) return null;
    return (
      <GenerationDirectionInput
        section={section}
        direction={generationDirections[section] || ""}
        disabled={fieldDisabled(section)}
        onDirectionChange={(value) =>
          setGenerationDirections((previous) => ({
            ...previous,
            [section]: value,
          }))
        }
        onStart={() => void optimizeChapter(section, generationDirections[section])}
        onCancel={() => setGenerationSection(null)}
      />
    );
  };

  return (
    <div
      className={`flex ${embedded ? "h-full" : "h-dvh bg-muted/30"} min-h-0 min-w-0 flex-col overflow-hidden text-foreground`}
      data-disclosure-guided
      data-disclosure-workbench
      aria-busy={!!working}
    >
      <WorkspaceHeader
        title="专利交底书"
        subtitle={
          sections.inventionName.trim() || "整理技术构想，逐步完善专利交底书"
        }
        onBack={onExit ? () => void exit() : undefined}
        backDisabled={!!working}
        actions={step === 0 && (
          <MaterialUploadDialog
            sections={draft.sections}
            hasImages={!!task?.state.images.length}
            disabled={!!working || materialPending || !!uploadingTargets}
            onUpload={(file, targets) => void upload(file, targets)}
          />
        )}
      />
      <WorkflowSteps
        label="交底书撰写步骤"
        className="px-3 py-3 sm:px-6 sm:py-4"
        steps={disclosureSteps}
        current={step}
        lastAvailable={maxStep}
        disabled={!!operationBusy}
        onChange={index => void goTo(index)}
      />
      <main
        ref={content}
        className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 sm:px-6"
        data-disclosure-content
      >
        <div className="mx-auto max-w-4xl space-y-5 py-3 sm:py-5">
          {error && (
            <AlertMessage tone="error">{error}</AlertMessage>
          )}
          {task?.status === "failed" && (
            <AlertMessage tone="error">
              <p>{task.error || "处理未完成，已保留当前内容。"}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 text-foreground"
                disabled={!!working}
                onClick={() => void load(task.id)}
              >
                重新加载
              </Button>
            </AlertMessage>
          )}
          <h2 className="text-xl font-semibold">{writingSteps[step]}</h2>
          <MaterialStatusBanner
            step={step}
            progress={uploadingTargets
              ? {status:"pending", progress:{phase:"upload",targets:uploadingTargets}}
              : materialProgress}
            pending={materialPending || !!uploadingTargets}
            working={!!working}
            editingBlocked={materialBlocksEditing}
            onRetry={() => void retryMaterial()}
            onCancel={() => void cancelMaterialExtraction()}
          />
          {step === 0 && (
            <section
              className="grid gap-5 rounded-xl border bg-card p-4 sm:grid-cols-2 sm:p-6"
              aria-label="基本信息表单"
            >
              {(
                ["inventionName", "contactPerson", "technicalField"] as const
              ).map((field) => (
                <div
                  key={field}
                  className={field === "technicalField" ? "sm:col-span-2" : ""}
                >
                  <label
                    htmlFor={`basic-${field}`}
                    className="mb-2 block text-sm font-medium"
                  >
                    {sectionLabels[field]}
                  </label>
                  {field === "technicalField" && <span className="mb-2 block text-sm">本发明创造技术方案所属技术领域为</span>}
                  <Input
                    id={`basic-${field}`}
                    placeholder={field === "technicalField" ? "本发明创造技术方案所属技术领域为……" : undefined}
                    disabled={fieldDisabled(field)}
                    maxLength={limits[field]}
                    value={sections[field]}
                    onChange={(event) =>
                      updateSection(field, event.target.value)
                    }
                  />
                </div>
              ))}
              <fieldset className="sm:col-span-2" disabled={fieldDisabled("applicationType")}>
                <legend className="mb-3 text-sm font-medium">申请类型</legend>
                <div className="flex flex-wrap gap-6">
                  {(["发明", "实用新型"] as const).map((type) => (
                    <label
                      key={type}
                      className="flex cursor-pointer items-center gap-2 text-sm"
                    >
                      <input
                        type="radio"
                        name="applicationType"
                        value={type}
                        checked={sections.applicationType === type}
                        onChange={() => updateSection("applicationType", type)}
                        className="size-4 accent-primary"
                      />
                      {type}
                    </label>
                  ))}
                </div>
              </fieldset>
            </section>
          )}
          {step === 1 && (
            <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
              <p className="text-sm text-muted-foreground">填写当前行业缺陷或待解决的问题，也可编辑完整背景。</p>
              {chapterEditor("techBackground")}
              <Button
                variant="outline"
                className="text-foreground"
                disabled={!!working}
                onClick={() => void optimizeChapter("techBackground")}
              >
                <Sparkles aria-hidden="true" />
                {sections.techBackground.trim() ? "AI 优化" : "AI 生成初稿"}
              </Button>
              <Button variant="outline" size="sm" disabled={!!working} onClick={() => solutionImageInput.current?.click()}><ImagePlus aria-hidden="true" />上传图片</Button>
              {(task?.state.images || []).filter(image => image.section === "techBackground").map(image => <div key={image.id}>{inlineFigure(image.id)}</div>)}
              <input ref={step === 1 ? solutionImageInput : undefined} type="file" accept=".png,.jpg,.jpeg" className="hidden" onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }} />
              {generationDirectionInput("techBackground")}
              {chapterSuggestion("techBackground")}
            </section>
          )}
          {step === 2 && (
            <>
              {shownCoreReminder && (
                <AlertMessage tone="warning">{assessment.message}</AlertMessage>
              )}
              <div className="space-y-4" aria-label="技术方案编辑区">
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="button" variant="outline" size="sm" aria-pressed={revisionMode} onClick={() => setRevisionMode(!revisionMode)}>
                    {revisionMode ? "退出修订模式" : "查看修订"}
                  </Button>
                  {undoOptimizationButton("technicalSolution")}
                  {revisionMode && <span className="text-sm text-muted-foreground">对照首次修改前的方案；绿色为新增，红色删除线为删除，相邻的删除和新增表示修改。</span>}
                </div>
                {!revisionMode && hasUnplacedImages && (
                  <AlertMessage>待定位的附图按材料顺序放在方案末尾。点击正文中的目标位置，再选择「移动到光标位置」。</AlertMessage>
                )}
                {revisionMode ? (
                  <div className="min-h-40 whitespace-pre-wrap rounded-xl border bg-card p-4 text-sm leading-7" aria-label="方案修订对照">
                    <RevisionContent
                      before={task?.state.solutionRevisionBase ?? task?.state.sections.technicalSolution ?? ""}
                      after={blocks.map(block => block.content).join("\n")}
                    />
                  </div>
                ) : (
                  <section
                    className="space-y-3 rounded-xl border bg-card p-4 sm:p-5"
                  >
                    <label htmlFor="solution-editor" className="text-sm font-medium">方案描述</label>
                    <SolutionInlineEditor id="solution-editor" text={draft.sections.technicalSolution} disabled={!!working} renderImage={inlineFigure} tailRef={solutionTail}
                      onPasteTable={tableRows => void perform({ action: "paste-table", section: "technicalSolution", tableRows })}
                      images={(task?.state.images || []).flatMap((image, imageIndex) => {
                        if (image.section === "techBackground") return [];
                        const offset = Math.min(draft.sections.technicalSolution.length, imageOffsets[image.id] ?? imageTextOffset({ ...image, caption: captions[image.id] ?? image.caption }, imageIndex, draft.sections.technicalSolution));
                        return [{ id: image.id, offset }];
                      })}
                      onCursor={offset => { imageCursor.current = offset; }}
                      onEdit={(start, end, value, followingImageId) => {
                        const text = draft.sections.technicalSolution;
                        const newText = text.slice(0, start) + value + text.slice(end);
                        if (newText.length > 40000) return;
                        setImageOffsets(prev => Object.fromEntries((task?.state.images || []).flatMap((image, imageIndex) => {
                          const offset = prev[image.id];
                          if (offset === undefined) return [];
                          const shiftEmpty = start === end && offset === start && followingImageId && imageIndex >= (task?.state.images.findIndex(item => item.id === followingImageId) ?? 0);
                          return [[image.id, shiftEmpty ? offset + value.length : moveImageOffset(offset, start, end, value.length)]];
                        })));
                        setBlocks([{ id: "solution", content: newText }]);
                      }} />
                    <p className="text-xs text-muted-foreground">可单独粘贴 Word 或 Excel 表格，表格将放在本章末尾。</p>
                    <Button
                      variant="outline"
                      className="text-foreground"
                      disabled={!!working || (!draft.sections.technicalSolution.trim() && !task?.state.images.length)}
                      onClick={() => void optimize()}
                    >
                      <Sparkles aria-hidden="true" />
                      问题检测与优化
                    </Button>
                    {optimizationFeedback && (
                      <AlertMessage>{optimizationFeedback}</AlertMessage>
                    )}
                  </section>
                )}
                {solutionSuggestion()}
              </div>
              {task && <DisclosureSectionTables state={task.state} section="technicalSolution" disabled={!!working}
                onRemove={revisionMode ? undefined : tableId => void perform({ action: "remove-table", section: "technicalSolution", tableId })} />}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!!working || revisionMode || draft.sections.technicalSolution.length >= 40000}
                  onClick={() => {
                    const tail = solutionTail.current;
                    if (!tail) return;
                    const text = draft.sections.technicalSolution;
                    const images = task?.state.images ?? [];
                    // 末尾未定位的附图先固定在原位置，续写内容才能保留在图后。
                    setImageOffsets(previous => {
                      const offsets = { ...previous };
                      images.forEach((image, index) => {
                        const captioned = { ...image, caption: captions[image.id] ?? image.caption };
                        if (image.section !== "techBackground" && offsets[image.id] === undefined && imageTextAnchor(captioned, index, text) === undefined) {
                          offsets[image.id] = text.length;
                        }
                      });
                      return offsets;
                    });
                    const appended = tail.value && !tail.value.endsWith("\n") ? `${text}\n` : text;
                    if (appended !== text) setBlocks([{ id: "solution", content: appended }]);
                    imageCursor.current = appended.length;
                    requestAnimationFrame(() => {
                      const editor = solutionTail.current;
                      if (!editor || editor.disabled) return;
                      editor.focus();
                      editor.setSelectionRange(editor.value.length, editor.value.length);
                    });
                  }}
                >
                  <Plus aria-hidden="true" />
                  插入描述
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="text-foreground"
                  disabled={!!working || (task?.state.images.length ?? 0) >= MAX_DISCLOSURE_IMAGES}
                  onClick={() => solutionImageInput.current?.click()}
                >
                  <ImagePlus aria-hidden="true" />
                  在光标处插入图片
                </Button>
                <input
                  ref={solutionImageInput}
                  type="file"
                  accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                  aria-label="上传方案技术图片"
                  className="hidden"
                  disabled={!!working || (task?.state.images.length ?? 0) >= MAX_DISCLOSURE_IMAGES}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void upload(file);
                  }}
                />
              </div>
              {solutionCheckFailure && <AlertMessage inline tone="error">{solutionCheckFailure}</AlertMessage>}
              <SolutionFindings issues={solutionIssues}
                stale={!!task?.state.problemDetection && task.state.problemDetection.sections.technicalSolution !== draft.sections.technicalSolution} />
              <KeywordEditor
                keywords={keywords}
                disabled={!!working}
                canExtract={blocks.some((block) => block.content.trim())}
                extracting={activeCheck?.action === "explain-terms"}
                feedback={dirty ? "" : termFeedback}
                onExtract={() => void perform({ action: "explain-terms" })}
                onChange={next => { setTermFeedback(""); setKeywords(next); }}
              />
            </>
          )}
          {step === 3 && (
            <>
              {(["beneficialEffects", "protectionPoints"] as const).map(
                (field) => (
                  <section
                    key={field}
                    className="space-y-3 rounded-xl border bg-card p-4 sm:p-6"
                  >
                    <label
                      htmlFor={`section-${field}`}
                      className="block text-sm font-medium"
                    >
                      {sectionLabels[field]}
                    </label>
                    {chapterEditor(field, "min-h-48")}
                    <Button
                      variant="outline"
                      className="text-foreground"
                      disabled={fieldDisabled(field)}
                      onClick={() => void optimizeChapter(field)}
                    >
                      <Sparkles aria-hidden="true" />
                      {sections[field].trim() ? "AI 优化" : "AI 生成初稿"}
                    </Button>
                    {generationDirectionInput(field)}
                    {chapterSuggestion(field)}
                  </section>
                ),
              )}
            </>
          )}
          {step === 4 && (
            <>
              <DocumentPreview task={task} />
              {(logicCheck?.key !== logicCheckKey || logicCheck.status === "running") && (
                <AlertMessage loading>正在核查章节逻辑…</AlertMessage>
              )}
              {logicCheck?.key === logicCheckKey && logicCheck.status === "failed" && (
                <Button variant="outline" disabled={!!working} onClick={() => setLogicCheck(null)}>重试逻辑核查</Button>
              )}
              {task?.state.messages.at(-1)?.text.startsWith("章节逻辑核查完成") && (
                <AlertMessage tone="success">{task.state.messages.at(-1)?.text}</AlertMessage>
              )}
              {(task?.state.issues || []).filter(issue => issue.message.startsWith("章节逻辑核查：")).map((issue, index) => (
                <AlertMessage key={index} tone="warning">{issue.message}</AlertMessage>
              ))}
            </>
          )}
        </div>
      </main>
      <div
        className="shrink-0 border-t bg-background px-4 py-3 sm:px-6"
        data-disclosure-stage-action
      >
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {step > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="text-foreground"
                disabled={!!operationBusy}
                onClick={() => void goTo(step - 1)}
              >
                <ArrowLeft aria-hidden="true" />
                上一步
              </Button>
            )}
            {saveError && !saving ? (
              <AlertMessage tone="error" className="w-fit px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  自动保存失败，内容仍在本页
                  <Button size="sm" variant="outline" disabled={!!working}
                    onClick={() => void autosaveRef.current()} title={saveError}>
                    重试保存
                  </Button>
                </div>
              </AlertMessage>
            ) : (
              <span role="status" className="text-xs text-muted-foreground">
                {saving ? "保存中…" : dirty ? "待保存" : task ? "已自动保存" : ""}
              </span>
            )}
          </div>
          {!uploadingTargets && (operationBusy || saving) && (
            <Button variant="outline" onClick={() => void cancelRunning()} disabled={cancellingTask || operation.cancelling}>
              {cancellingTask || operation.cancelling ? "取消中…" : "取消处理"}
            </Button>
          )}
          <Button
            disabled={
              !!working ||
              (step === 4 &&
                (!task || materialPending ||
                  logicCheck?.key !== logicCheckKey || logicCheck.status === "running" ||
                  dirty ||
                  !!(task && getDisclosureReviewedStep(task.state) < 4) ||
                  !!(task && missingWritingFields(task.state, 4).length)))
            }
            onClick={() => void (step === 4 ? exportFile() : nextStep())}
          >
            {working && !error ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : step === 4 ? (
              <Download aria-hidden="true" />
            ) : null}
            {step === 4 ? "下载 Word" : step === 3 ? "生成文档" : "下一步"}
            {step < 4 && <ArrowRight aria-hidden="true" />}
          </Button>
        </div>
      </div>
      <DisclosureTools
        panel={panel}
        onClose={() => setPanel(null)}
        task={task}
        tasks={tasks}
        working={!!working}
        editing={dirty}
        error={error}
        load={load}
        newTask={newTask}
        perform={perform}
        activeCheck={activeCheck}
        openSection={openSection}
      />
    </div>
  );
}
