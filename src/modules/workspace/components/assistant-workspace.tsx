"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { clearSearchErrors, createAgentStreamConsumer, searchError } from "../client/agent-stream";
import { useChatFollowScroll } from "../client/use-chat-follow-scroll";
import type { RagResult } from "../../qa/contracts/rag";
import type { Approval, Patent, Strategy } from "../contracts";
import { EMPTY_SEARCH_MESSAGE } from "../../patent-search/domain/messages";
import { v4 as uuidv4 } from "uuid";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useEventCallback } from "@/shared/hooks/use-event-callback";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Layers } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { uniqueMessagesById } from "@/modules/conversations/domain/chat-message-identity";
import { ChatInput } from "@/modules/qa/components/chat-input";
import {
  DisclosureGuidedWorkspace,
  type DisclosureWorkspaceHandle,
} from "@/modules/disclosure/components/disclosure-guided-workspace";
import { ReportWorkspace } from "@/modules/report/components/report-workspace";
import type { ReportTool } from "@/modules/report/components/report-tools";
import type { NewTaskKind } from "@/modules/conversations/components/new-task-menu";
import { PatentAnalysisWorkspace } from "@/modules/patents/components/patent-analysis-workspace";
import { PatentSearchWorkbench } from "@/modules/patent-search/components/patent-search-workbench";
import { WorkspaceHeader, WorkspaceTitleBar } from "@/modules/workspace/components/workspace-header";
import {
  readLatestPatentSearchResult,
  type PatentSearchSnapshot,
} from "@/modules/patent-search/client/result-history";
import { SearchFormulaWorkflow } from "@/modules/patent-search/components/search-formula-workflow";
import type { DisclosureTask } from "@/modules/disclosure/contracts";
import { ChatMessage, type Message } from "@/modules/qa/components/chat-message";
import {
  ChatSidebar,
  type SidebarConversation,
} from "@/modules/conversations/components/chat-sidebar";
import { Button } from "@/shared/ui/button";
import { patentSearchStrategySchema, type SearchStrategy } from "@/modules/patent-search/contracts/agent";

type StoredMessage = {
  id?: string;
  role: string;
  content: unknown;
  createdAt?: string;
};


function extractHistoryText(content: unknown): string {
  let value = content;
  if (typeof value === "string") {
    const raw = value;
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return raw;
    }
  }
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.parts)) {
    return record.parts
      .filter(
        (part): part is Record<string, unknown> =>
          Boolean(part) &&
          typeof part === "object" &&
          (part as Record<string, unknown>).type === "text",
      )
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return typeof record.content === "string" ? record.content : "";
}

function AssistantWorkspaceContent({
  mode: initialMode,
  initialWorkspace,
}: {
  mode: "qa" | "search";
  initialWorkspace?: "disclosure" | "report" | "analysis" | "search_formula";
}) {
  // 浏览器后退可能复用内嵌工作台的旧路由树，以当前地址初始化，避免先显示问答首页。
  const pathname = usePathname();
  const router = useRouter();
  const [mode, setMode] = useState(
    pathname === "/patent-search" ? "search" : initialMode,
  );
  const searchParams = useSearchParams();
  const requestedConversationId = searchParams.get("conversationId");
  const requestedSearchPage = Number(searchParams.get("searchPage") || 1);
  const requestedDisclosureTaskId =
    initialWorkspace === "disclosure" ? searchParams.get("id") : null;
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversations, setConversations] = useState<SidebarConversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  // 返回详情前的会话时，首屏即进入恢复状态，避免历史读取期间显示欢迎页。
  const [loadingConversation, setLoadingConversation] = useState<string | null>(
    initialWorkspace ? null : requestedConversationId,
  );
  const [conversationLoadError, setConversationLoadError] = useState<
    string | null
  >(null);
  const [isLoading, setIsLoading] = useState(false);
  const [chatStreaming, setChatStreaming] = useState(false);
  const chatOperation = useRef<{ id: string; controller: AbortController; conversationId: string | null; cancelDone?: Promise<void> } | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [searchActivity, setSearchActivity] = useState<
    "generating" | "grouping" | "searching" | null
  >(null);
  const [results, setResults] = useState<Patent[]>([]);
  const [searchSnapshot, setSearchSnapshot] =
    useState<PatentSearchSnapshot | null>(null);
  const displayedResults = searchSnapshot?.result.items ?? results;
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const { following, resume: resumeFollowing } = useChatFollowScroll(
    scrollAreaRef, messages, messages.at(-1)?.id, conversationId, mode === "qa",
  );
  const messageRefs = useRef(new Map<string, HTMLDivElement>());
  const [messageStops, setMessageStops] = useState<
    { id: string; position: number; label: string }[]
  >([]);
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [disclosureOpen, setDisclosureOpen] = useState(
    initialWorkspace === "disclosure",
  );
  const [disclosureMounted, setDisclosureMounted] = useState(
    initialWorkspace === "disclosure",
  );
  const [selectedDisclosureId, setSelectedDisclosureId] = useState<
    string | null
  >(initialWorkspace === "disclosure" ? requestedConversationId : null);
  const [selectedDisclosureTaskId, setSelectedDisclosureTaskId] = useState(
    requestedDisclosureTaskId,
  );
  const [activeDisclosureId, setActiveDisclosureId] = useState<string | null>(
    null,
  );
  const [disclosureBusy, setDisclosureBusy] = useState(false);
  const [disclosureRequestKey, setDisclosureRequestKey] = useState(0);
  const [disclosureSessionKey, setDisclosureSessionKey] = useState(0);
  const disclosureRef = useRef<DisclosureWorkspaceHandle>(null);
  // 首页内嵌报告使用独立参数，避免把报告 ID 当成问答记录读取。
  const initialReportId = !initialWorkspace && !requestedConversationId ? searchParams.get("reportId") : null;
  const [reportOpen, setReportOpen] = useState(initialWorkspace === "report" || !!initialReportId);
  const [reportMounted, setReportMounted] = useState(
    initialWorkspace === "report" || !!initialReportId,
  );
  const [selectedReportConversationId, setSelectedReportConversationId] =
    useState<string | null>(
      initialWorkspace === "report" ? requestedConversationId : initialReportId,
    );
  const [activeReportConversationId, setActiveReportConversationId] = useState<
    string | null
  >(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportRequestKey, setReportRequestKey] = useState(0);
  const [incomingSearch, setIncomingSearch] = useState<SearchStrategy>();
  const [reportSessionKey, setReportSessionKey] = useState(0);
  const [reportTool, setReportTool] = useState<ReportTool>(() => {
    const tool = initialWorkspace === "report" ? searchParams.get("tool") : null;
    return tool === "search" || tool === "report" ? tool : "formula";
  });
  useEffect(() => {
    if (initialWorkspace && initialWorkspace !== "report") return;
    if (!initialWorkspace && requestedConversationId) return;
    if (initialWorkspace === "report" && !reportOpen) return;
    if (reportOpen && selectedReportConversationId && selectedReportConversationId !== activeReportConversationId) return;
    const url = new URL(window.location.href);
    const key = initialWorkspace === "report" ? "conversationId" : "reportId";
    const id = reportOpen ? activeReportConversationId : null;
    if (url.searchParams.get(key) === id) return;
    if (id) url.searchParams.set(key, id);
    else url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", url);
  }, [initialWorkspace, requestedConversationId, reportOpen, selectedReportConversationId, activeReportConversationId]);
  const startingNewChat = useRef(false);
  const [chatSessionKey, setChatSessionKey] = useState(0);
  const [inlineTool, setInlineTool] = useState<
    "analysis" | "search_formula" | null
  >(
    initialWorkspace === "analysis" || initialWorkspace === "search_formula"
      ? initialWorkspace
      : null,
  );
  const [analysisMounted, setAnalysisMounted] = useState(
    initialWorkspace === "analysis",
  );
  const [formulaMounted, setFormulaMounted] = useState(
    initialWorkspace === "search_formula",
  );
  const [analysisConversationId, setAnalysisConversationId] = useState<
    string | null
  >(initialWorkspace === "analysis" ? requestedConversationId : null);
  const [activeAnalysisId, setActiveAnalysisId] = useState<string | null>(null);
  const [formulaConversationId, setFormulaConversationId] = useState<
    string | null
  >(initialWorkspace === "search_formula" ? requestedConversationId : null);
  const [analysisKey, setAnalysisKey] = useState(0);
  const [formulaKey, setFormulaKey] = useState(0);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const [formulaBusy, setFormulaBusy] = useState(false);
  const chatSessions = useRef<
    Partial<
      Record<
        "qa" | "search",
        {
          messages: Message[];
          conversationId: string | null;
          results: Patent[];
          searchSnapshot?: PatentSearchSnapshot | null;
          approval?: Approval | null;
        }
      >
    >
  >({});
  const workspaceRunning =
    isLoading ||
    searchActivity === "grouping" ||
    disclosureBusy ||
    reportBusy ||
    analysisBusy ||
    formulaBusy;
  // 待确认的检索条件已保存在所属会话中，只有执行任务或读取历史时才阻止切换。
  const workspaceBusy = workspaceRunning || Boolean(loadingConversation);

  const switchChatMode = (next: "qa" | "search", fresh = false) => {
    if (workspaceBusy) return;
    setConversationLoadError(null);
    setDisclosureOpen(false);
    setReportOpen(false);
    setInlineTool(null);
    if (next === mode && !fresh) return;
    chatSessions.current[mode] = {
      messages,
      conversationId,
      results,
      searchSnapshot,
      approval,
    };
    if (fresh) {
      delete chatSessions.current[next];
      setChatSessionKey((key) => key + 1);
      setApproval(null);
    }
    const saved = chatSessions.current[next];
    setMessages(saved?.messages || []);
    setConversationId(saved?.conversationId || null);
    setResults(saved?.results || []);
    setSearchSnapshot(saved?.searchSnapshot || null);
    setApproval(saved?.approval || null);
    setMode(next);
  };

  const updateMessageNavigator = useCallback(() => {
    const container = scrollAreaRef.current;
    if (!container) return;

    const stops = messages.flatMap((message) => {
      const element = messageRefs.current.get(message.id);
      if (!element) return [];
      return [
        {
          id: message.id,
          position: Math.min(
            1,
            Math.max(
              0,
              element.offsetTop / Math.max(container.scrollHeight, 1),
            ),
          ),
          label: (message.content || message.requestError || "").replace(/\s+/g, " ").trim().slice(0, 48),
        },
      ];
    });
    setMessageStops(stops);

    const viewportFocus = container.scrollTop + container.clientHeight * 0.38;
    const closest = stops.reduce<{ id: string; distance: number } | undefined>(
      (current, stop) => {
        const element = messageRefs.current.get(stop.id);
        const distance = Math.abs((element?.offsetTop || 0) - viewportFocus);
        return !current || distance < current.distance
          ? { id: stop.id, distance }
          : current;
      },
      undefined,
    );
    setActiveMessageId(closest?.id || null);
  }, [messages]);

  const loadConversations = async (currentId?: string) => {
    const response = await fetch(
      currentId
        ? `/api/agent/conversations?id=${encodeURIComponent(currentId)}`
        : "/api/agent/conversations?summary=1",
      { signal: AbortSignal.timeout(5_000) },
    );
    if (!response.ok) throw new Error("读取历史失败");
    const items = ((await response.json()) as { items: SidebarConversation[] })
      .items;
    setConversations((previous) =>
      currentId
        ? [...items, ...previous.filter((item) => item.id !== currentId)]
        : items,
    );
  };

  useEffect(() => {
    loadConversations().catch(() => toast.error("无法读取历史对话"));
  }, [mode]);
  useEffect(() => {
    const container = scrollAreaRef.current;
    if (!container) return;
    let frame = requestAnimationFrame(updateMessageNavigator);
    const handleScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateMessageNavigator);
    };
    const observer = new ResizeObserver(handleScroll);
    observer.observe(container);
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      container.removeEventListener("scroll", handleScroll);
    };
  }, [updateMessageNavigator, approval, results]);

  const setMessageRef = useCallback(
    (id: string, element: HTMLDivElement | null) => {
      if (element) messageRefs.current.set(id, element);
      else messageRefs.current.delete(id);
    },
    [],
  );

  const scrollToMessage = (id: string) => {
    const container = scrollAreaRef.current;
    const element = messageRefs.current.get(id);
    if (!container || !element) return;
    container.scrollTo({
      top: Math.max(0, element.offsetTop - 20),
      behavior: "smooth",
    });
  };

  const consumeStream = createAgentStreamConsumer({
    conversationId, setConversationId, setMessages, setApproval, setResults,
    setSearchSnapshot, loadConversations,
    onConversation: (id) => { if (chatOperation.current) chatOperation.current.conversationId = id; },
  });

  const stopChat = () => {
    const operation = chatOperation.current;
    if (!operation || operation.cancelDone) return;
    operation.cancelDone = fetch(`/api/agent/operations/${operation.id}/cancel`, {
      method: "POST", signal: AbortSignal.timeout(5_000),
    }).then((response) => { if (!response.ok) throw new Error("停止请求未完成"); });
    operation.controller.abort();
    setChatStreaming(false);
  };
  useEffect(() => () => {
    const operation = chatOperation.current;
    if (!operation) return;
    operation.controller.abort();
    void fetch(`/api/agent/operations/${operation.id}/cancel`, { method: "POST", keepalive: true }).catch(() => {});
  }, []);

  const handleSend = async (content: string) => {
    if (isLoading || (approval && mode !== "search")) return;
    const operation = { id: uuidv4(), controller: new AbortController(), conversationId, cancelDone: undefined as Promise<void> | undefined };
    chatOperation.current = operation;
    const timeout = setTimeout(() => {
      if (chatOperation.current === operation) {
        toast.error("请求超时，已停止本次生成，可重新发起。");
        stopChat();
      }
    }, 110_000);
    setChatStreaming(true);
    setIsLoading(true);
    if (mode === "search") setSearchActivity("generating");
    if (mode !== "search") setResults([]);
    setMessages((current) => [
      ...current,
      {
        id: uuidv4(),
        role: "user",
        content,
        timestamp: new Date(),
        tool: mode === "search" ? "专利检索" : undefined,
      },
    ]);
    try {
      const response = await fetch("/api/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-operation-id": operation.id },
        signal: operation.controller.signal,
        body: JSON.stringify({
          conversationId: conversationId || undefined,
          message: content,
          mode,
        }),
      });
      if (!response.ok)
        throw new Error((await response.json()).error || "请求失败");
      // 服务端接受新需求后，旧的检索待确认条件失效；请求失败时仍保留旧条件。
      if (mode === "search") setApproval(null);
      await consumeStream(response);
    } catch (error) {
      if (!operation.controller.signal.aborted)
        toast.error(error instanceof Error ? error.message : "发送失败，请稍后重试");
    } finally {
      clearTimeout(timeout);
      if (operation.controller.signal.aborted && operation.cancelDone) {
        try {
          await operation.cancelDone;
          if (operation.conversationId) await handleSelectConversation(operation.conversationId, true);
          else await loadConversations();
        } catch { toast.error("停止请求或恢复历史失败，请稍后刷新会话"); }
      }
      if (chatOperation.current === operation) chatOperation.current = null;
      setChatStreaming(false);
      setIsLoading(false);
      setSearchActivity(null);
    }
  };

  const handleApproval = async (
    decision: "approve" | "edit-and-approve" | "cancel",
    editedStrategy?: Strategy,
  ) => {
    if (isLoading || !approval || !conversationId) return;
    if (decision !== "cancel") {
      const validation = patentSearchStrategySchema.safeParse(
        editedStrategy ?? approval.strategy,
      );
      if (!validation.success) {
        toast.error(
          validation.error.issues.map((issue) => issue.message).join("；"),
        );
        return;
      }
    }
    const operation = { id: uuidv4(), controller: new AbortController(), conversationId, cancelDone: undefined as Promise<void> | undefined };
    chatOperation.current = operation;
    setChatStreaming(true);
    const timeout = setTimeout(() => {
      if (chatOperation.current === operation) {
        toast.error("请求超时，已停止本次生成，可重新发起。");
        stopChat();
      }
    }, 110_000);
    setIsLoading(true);
    setSearchActivity(decision === "cancel" ? null : "searching");
    try {
      const response = await fetch("/api/agent/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-operation-id": operation.id },
        signal: operation.controller.signal,
        body: JSON.stringify({
          conversationId,
          runId: approval.runId,
          toolCallId: approval.toolCallId,
          decision,
          strategy:
            decision === "edit-and-approve"
              ? (editedStrategy ?? approval.strategy)
              : undefined,
        }),
      });
      if (!response.ok)
        throw new Error((await response.json()).error || "确认失败");
      setApproval(null);
      await consumeStream(response);
    } catch (error) {
      if (!operation.controller.signal.aborted)
        toast.error(error instanceof Error ? error.message : "确认失败");
    } finally {
      clearTimeout(timeout);
      if (operation.controller.signal.aborted && operation.cancelDone) {
        try {
          await operation.cancelDone;
          await handleSelectConversation(conversationId, true);
        } catch { toast.error("停止请求或恢复历史失败，请稍后刷新会话"); }
      }
      if (chatOperation.current === operation) chatOperation.current = null;
      setChatStreaming(false);
      setIsLoading(false);
      setSearchActivity(null);
    }
  };

  const handleWorkbenchSearch = async (strategy: Strategy) => {
    if (isLoading || loadingConversation) return;
    if (approval) return handleApproval("edit-and-approve", strategy);
    setIsLoading(true);
    setSearchActivity("searching");
    try {
      const response = await fetch("/api/agent/patent-search/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conversationId || undefined,
          strategy,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "检索未完成");
      setConversationId(data.conversationId);
      setSearchSnapshot(readLatestPatentSearchResult(data.searchResults));
      setResults(data.searchResults.items || []);
      setMessages(clearSearchErrors);
      await loadConversations(data.conversationId);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "检索未完成，已有结果已保留",
      );
    } finally {
      setIsLoading(false);
      setSearchActivity(null);
    }
  };

  const goHome = async () => {
    if (workspaceBusy) {
      toast.info("当前任务正在处理，请等待完成或停止后再返回首页");
      return;
    }
    if (disclosureRef.current && !(await disclosureRef.current.flushDraft())) {
      toast.error("交底书草稿尚未保存，请稍后再试");
      return;
    }
    // 从首页打开的内嵌工具不改变地址，单独跳转到 / 无法关闭它们。
    if (pathname === "/") switchChatMode("qa", Boolean(conversationId || messages.length));
    if (pathname !== "/" || searchParams.size) router.push("/");
  };

  const handleNewChat = async () => {
    if (startingNewChat.current || workspaceBusy) return;
    setConversationLoadError(null);
    startingNewChat.current = true;
    try {
      if (
        disclosureRef.current &&
        !(await disclosureRef.current.flushDraft())
      ) {
        toast.error("交底书尚未保存，保存完成后再新建问答");
        return;
      }
      setDisclosureOpen(false);
      setDisclosureMounted(false);
      setSelectedDisclosureId(null);
      setSelectedDisclosureTaskId(null);
      setActiveDisclosureId(null);
      setDisclosureBusy(false);
      setDisclosureRequestKey(0);
      setReportOpen(false);
      setReportMounted(false);
      setSelectedReportConversationId(null);
      setActiveReportConversationId(null);
      setReportBusy(false);
      setReportRequestKey(0);
      setConversationId(null);
      setMessages([]);
      setResults([]);
      setSearchSnapshot(null);
      setApproval(null);
      setChatSessionKey((key) => key + 1);
      chatSessions.current = {};
      setAnalysisMounted(inlineTool === "analysis");
      setFormulaMounted(inlineTool === "search_formula");
      setAnalysisKey((key) => key + 1);
      setFormulaKey((key) => key + 1);
      setAnalysisConversationId(null);
      setActiveAnalysisId(null);
      setFormulaConversationId(null);
    } finally {
      startingNewChat.current = false;
    }
  };

  const handleDeleteConversation = async (id: string) => {
    try {
      const response = await fetch(`/api/agent/conversations/${id}`, {
        method: "DELETE",
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "删除对话失败");
      if (id === conversationId) handleNewChat();
      if (id === activeDisclosureId) {
        setDisclosureOpen(false);
        setDisclosureMounted(false);
        setSelectedDisclosureId(null);
        setSelectedDisclosureTaskId(null);
        setActiveDisclosureId(null);
      }
      if (id === activeReportConversationId) {
        setReportOpen(false);
        setReportMounted(false);
        setSelectedReportConversationId(null);
        setActiveReportConversationId(null);
      }
      if (id === activeAnalysisId) {
        setInlineTool(null);
        setAnalysisMounted(false);
        setAnalysisConversationId(null);
        setActiveAnalysisId(null);
      }
      if (id === formulaConversationId) {
        setInlineTool(null);
        setFormulaMounted(false);
        setFormulaConversationId(null);
      }
      for (const saved of Object.values(chatSessions.current)) {
        if (saved.conversationId === id) {
          saved.conversationId = null;
          saved.messages = [];
          saved.results = [];
          saved.searchSnapshot = null;
          saved.approval = null;
        }
      }
      await loadConversations();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除对话失败");
    }
  };

  const handleRenameConversation = async (id: string, title: string) => {
    try {
      const response = await fetch(`/api/agent/conversations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "重命名失败");
      setConversations((current) =>
        current.map((item) =>
          item.id === id ? { ...item, title: payload.title } : item,
        ),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "重命名失败";
      toast.error(message);
      throw error;
    }
  };

  const handleSelectConversation = async (id: string, force = false) => {
    // 从详情返回时 loadingConversation 已由 URL 初始化，仍需发起首次读取。
    if (workspaceRunning && !force) return;
    const item = conversations.find((conversation) => conversation.id === id);
    if (item?.type === "report") {
      openReport(id);
      return;
    }
    if (item?.type === "disclosure") {
      openDisclosure(id);
      return;
    }
    if (item?.type === "analysis" || item?.type === "search_formula") {
      openInlineTool(item.type, id);
      return;
    }
    setDisclosureOpen(false);
    setReportOpen(false);
    setInlineTool(null);
    setLoadingConversation(id);
    setConversationLoadError(null);
    try {
      const response = await fetch(`/api/agent/conversations/${id}`, {
        signal: AbortSignal.timeout(force ? 5_000 : 30_000),
      });
      if (!response.ok) throw new Error("读取对话失败");
      const data = (await response.json()) as {
        conversation: SidebarConversation;
        messages: StoredMessage[];
        ragSources?: Record<string, RagResult>;
        searchResults?: { items?: Patent[]; history?: unknown };
      };
      if (data.conversation.type === "report") {
        openReport(id);
        return;
      }
      if (data.conversation.type === "disclosure") {
        openDisclosure(id);
        return;
      }
      if (
        data.conversation.type === "analysis" ||
        data.conversation.type === "search_formula"
      ) {
        openInlineTool(data.conversation.type, id);
        return;
      }
      setMode(data.conversation.type === "search" ? "search" : "qa");
      setConversationId(id);
      setApproval(
        (data.conversation.pendingApproval as Approval | null) || null,
      );
      setSearchSnapshot(
        data.conversation.type === "search"
          ? readLatestPatentSearchResult(data.searchResults)
          : null,
      );
      setResults(
        data.conversation.type === "search"
          ? data.searchResults?.items || []
          : [],
      );
      setMessages(
        uniqueMessagesById(data.messages)
          .filter((item) => item.role === "user" || item.role === "assistant")
          .map((item, index) => ({
            id: item.id || `${id}-${index}`,
            role: item.role as "user" | "assistant",
            content:
              (item.id ? data.ragSources?.[item.id]?.fallbackAnswer : "") ||
              extractHistoryText(item.content) ||
              "",
            timestamp: new Date(item.createdAt || Date.now()),
            rag: item.id ? data.ragSources?.[item.id] : undefined,
          }))
          .filter((item) => item.content)
          .concat(
            data.conversation.type === "search" &&
              data.searchResults?.items?.length === 0
              ? [
                  {
                    id: `${id}-empty-search`,
                    role: "assistant" as const,
                    content: EMPTY_SEARCH_MESSAGE,
                    timestamp: new Date(),
                    rag: undefined,
                  },
                ]
              : [],
          ),
      );
    } catch {
      setConversationLoadError(id);
      toast.error("无法打开该对话");
    } finally {
      setLoadingConversation(null);
    }
  };

  const openRequestedChat = useEventCallback((id: string) => {
    if (id !== conversationId) void handleSelectConversation(id);
  });
  useEffect(() => {
    if (
      initialWorkspace === "analysis" ||
      initialWorkspace === "search_formula"
    ) {
      setDisclosureOpen(false);
      setReportOpen(false);
      setInlineTool(initialWorkspace);
      if (initialWorkspace === "analysis") {
        setAnalysisConversationId(requestedConversationId);
        setActiveAnalysisId(requestedConversationId);
        setAnalysisMounted(true);
      } else {
        setFormulaConversationId(requestedConversationId);
        setFormulaMounted(true);
      }
      return;
    }
    if (initialWorkspace === "report") {
      setSelectedReportConversationId(requestedConversationId);
      setReportMounted(true);
      setReportOpen(true);
      setDisclosureOpen(false);
      setInlineTool(null);
      return;
    }
    if (initialWorkspace === "disclosure") {
      setSelectedDisclosureId(requestedConversationId);
      setSelectedDisclosureTaskId(requestedDisclosureTaskId);
      setDisclosureMounted(true);
      setDisclosureOpen(true);
      setReportOpen(false);
      setInlineTool(null);
      return;
    }
    if (requestedConversationId) openRequestedChat(requestedConversationId);
  }, [initialWorkspace, requestedConversationId, requestedDisclosureTaskId, openRequestedChat]);

  const openDisclosure = async (id?: string) => {
    if (workspaceRunning) return;
    if (id) {
      setSelectedDisclosureId(id);
      setSelectedDisclosureTaskId(null);
      setDisclosureRequestKey((key) => key + 1);
    } else if (!(await startNewDisclosure())) {
      return;
    }
    setReportOpen(false);
    setInlineTool(null);
    setDisclosureMounted(true);
    setDisclosureOpen(true);
  };
  const openReport = (id?: string, newTool?: ReportTool) => {
    if (workspaceRunning) return;
    if (id) {
      setSelectedReportConversationId(id);
      setReportRequestKey((key) => key + 1);
    } else {
      setReportTool(newTool ?? "formula");
      // 从新建菜单明确指定工具时打开空白任务，问答页的快捷入口仍可恢复未提交的草稿。
      if (newTool || selectedReportConversationId || activeReportConversationId) startNewReport();
    }
    setDisclosureOpen(false);
    setInlineTool(null);
    setReportMounted(true);
    setReportOpen(true);
  };
  const startNewDisclosure = async () => {
    if (workspaceBusy || startingNewChat.current) return false;
    startingNewChat.current = true;
    try {
      if (
        disclosureRef.current &&
        !(await disclosureRef.current.flushDraft())
      ) {
        toast.error("交底书尚未保存，请重试保存后再新建");
        return false;
      }
      setSelectedDisclosureId(null);
      setSelectedDisclosureTaskId(null);
      setActiveDisclosureId(null);
      setDisclosureRequestKey(0);
      setDisclosureSessionKey((key) => key + 1);
      return true;
    } finally {
      startingNewChat.current = false;
    }
  };
  const startNewReport = () => {
    if (workspaceBusy) return;
    setIncomingSearch(undefined);
    setSelectedReportConversationId(null);
    setActiveReportConversationId(null);
    setReportRequestKey(0);
    setReportSessionKey((key) => key + 1);
  };
  const openInlineTool = (tool: "analysis" | "search_formula", id?: string) => {
    if (workspaceRunning) return;
    setDisclosureOpen(false);
    setReportOpen(false);
    if (tool === "analysis") {
      setAnalysisConversationId(id || null);
      setActiveAnalysisId(id || null);
      setAnalysisKey((key) => key + 1);
      setAnalysisMounted(true);
    } else {
      setFormulaConversationId(id || null);
      setFormulaKey((key) => key + 1);
      setFormulaMounted(true);
    }
    setInlineTool(tool);
  };
  const createTask = async (task: NewTaskKind) => {
    if (workspaceBusy || startingNewChat.current) return;
    // 交底书自己的新建流程会先保存草稿。
    if (task === "disclosure") return openDisclosure();
    startingNewChat.current = true;
    try {
      if (disclosureOpen && disclosureRef.current && !(await disclosureRef.current.flushDraft())) {
        toast.error("交底书草稿尚未保存，请稍后再试");
        return;
      }
      if (task === "qa") switchChatMode("qa", true);
      else if (task === "analysis") openInlineTool("analysis");
      else openReport(undefined, task);
    } finally {
      startingNewChat.current = false;
    }
  };
  const handleDisclosureTask = useCallback((next: DisclosureTask) => {
    setActiveDisclosureId(next.conversationId);
    if (next.status === "idle") void loadConversations().catch(() => {});
  }, []);

  return (
    <div className="flex h-dvh min-h-0 overflow-hidden bg-background">
      <ChatSidebar
        conversations={conversations}
        onHome={goHome}
        activeConversationId={
          inlineTool === "analysis"
            ? activeAnalysisId
            : inlineTool === "search_formula"
              ? formulaConversationId
              : disclosureOpen
                ? activeDisclosureId
                : reportOpen
                  ? activeReportConversationId
                  : conversationId
        }
        onNewTask={createTask}
        onSelectConversation={handleSelectConversation}
        onDeleteConversation={handleDeleteConversation}
        onRenameConversation={handleRenameConversation}
        onOpenDisclosure={openDisclosure}
        disclosureBusy={workspaceBusy}
        onOpenReport={openReport}
        reportBusy={workspaceBusy}
        inlineHistory
        mode={
          inlineTool ||
          (disclosureOpen ? "disclosure" : reportOpen ? "report" : mode)
        }
      />
      <div className="studio-workspace flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {!reportOpen &&
          !disclosureOpen &&
          !inlineTool &&
          (mode === "search" ? (
            <WorkspaceHeader
              title="专利检索"
              subtitle="设置筛选条件，查询相关专利"
              onBack={() => switchChatMode("qa")}
              backDisabled={workspaceBusy}
            />
          ) : (
            <WorkspaceTitleBar title="通用问答" as="span" />
          ))}
        {mode === "search" && !disclosureOpen && !reportOpen && !inlineTool && (
          <PatentSearchWorkbench
            key={chatSessionKey}
            conversationId={conversationId}
            approvalStrategy={approval?.strategy}
            snapshot={searchSnapshot}
            initialPage={
              conversationId === requestedConversationId &&
              Number.isSafeInteger(requestedSearchPage) &&
              requestedSearchPage > 0
                ? requestedSearchPage
                : 1
            }
            results={displayedResults}
            errorMessage={searchError(messages.findLast(message => message.role === "assistant"))}
            busy={isLoading}
            activity={searchActivity}
            onGroupingChange={grouping => setSearchActivity(grouping ? "grouping" : null)}
            restoring={Boolean(loadingConversation)}
            loadError={Boolean(conversationLoadError)}
            onGenerate={handleSend}
            onApply={handleWorkbenchSearch}
            onExplore={query => { openReport(undefined, "search"); setIncomingSearch(query); }}
            onRetry={() => {
              if (conversationLoadError)
                void handleSelectConversation(conversationLoadError);
            }}
          />
        )}
        <main
          className={`${mode === "search" || disclosureOpen || reportOpen || inlineTool ? "hidden" : "flex"} min-h-0 flex-1 flex-col overflow-hidden`}
          data-chat-workspace
        >
          <div className="relative h-0 min-h-0 flex-1 overflow-hidden">
            <div
              className="h-full overflow-y-auto overscroll-contain custom-scrollbar [overflow-anchor:none]"
              ref={scrollAreaRef}
            >
              {loadingConversation ? (
                <div className="flex min-h-full items-center justify-center px-5 py-10">
                  <AlertMessage loading className="max-w-md">
                    {mode === "search" ? "正在恢复检索结果…" : "正在恢复对话…"}
                  </AlertMessage>
                </div>
              ) : conversationLoadError ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-4 px-5 py-10">
                  <AlertMessage tone="error" className="max-w-md">无法恢复该会话，请重试。</AlertMessage>
                  <Button
                    variant="outline"
                    onClick={() =>
                      void handleSelectConversation(conversationLoadError)
                    }
                  >
                    重新加载
                  </Button>
                </div>
              ) : messages.length === 0 &&
                results.length === 0 &&
                !searchSnapshot &&
                !approval ? (
                <div className="studio-welcome flex min-h-full flex-col items-center justify-center px-5 py-10 text-center sm:px-8">
                  <div className="studio-welcome-mark" aria-hidden="true">
                    <Layers className="size-7" strokeWidth={1.5} />
                  </div>
                  <h1 className="mb-3">
                    {mode === "qa"
                      ? "专利知识问答"
                      : "发现与你的技术相关的专利"}
                  </h1>
                  <p className="max-w-md text-base leading-7 text-muted-foreground">
                    {mode === "qa"
                      ? "结合知识库与专利文献，理解技术要点，探索创新思路。"
                      : "输入技术主题或关键词，确认检索条件后查询专利库。"}
                  </p>
                  {mode !== "qa" && (
                    <p className="mt-3 max-w-lg text-sm leading-6 text-muted-foreground">
                      例如：电池低温预热控制方法，重点关注温度检测与加热策略。
                    </p>
                  )}
                </div>
              ) : (
                <div>
                  {messages.map((message) => (
                    <div
                      key={message.id}
                      ref={(element) => setMessageRef(message.id, element)}
                    >
                      <ChatMessage
                        message={message}
                        onAsk={mode === "qa" ? handleSend : undefined}
                        busy={isLoading || !!approval}
                      />
                    </div>
                  ))}
                </div>
              )}
              {isLoading && (
                <div className="studio-chat-column pb-4">
                  <AlertMessage loading>智能体正在处理…</AlertMessage>
                </div>
              )}
            </div>
            {mode === "qa" && chatStreaming && !following && (
              <Button
                type="button"
                variant="outline"
                className="absolute bottom-4 right-8 z-20 shadow-sm"
                onClick={resumeFollowing}
              >
                跟随回答
              </Button>
            )}
            {!loadingConversation &&
              !conversationLoadError &&
              messageStops.length > 1 && (
                <nav
                  aria-label="对话内容定位"
                  className="pointer-events-none absolute inset-y-6 right-2 z-10 hidden w-5 flex-col items-center justify-center gap-1.5 md:flex"
                >
                  {messageStops.map((stop, index) => (
                    <button
                      key={stop.id}
                      type="button"
                      title={`定位到第 ${index + 1} 条：${stop.label || "消息"}`}
                      aria-label={`定位到第 ${index + 1} 条消息`}
                      onClick={() => scrollToMessage(stop.id)}
                      className={`pointer-events-auto h-0.5 w-3 shrink-0 rounded-full transition-colors ${
                        activeMessageId === stop.id
                          ? "bg-primary"
                          : "bg-muted-foreground/30 hover:bg-muted-foreground/65"
                      }`}
                    />
                  ))}
                </nav>
              )}
          </div>
          <div className="studio-composer-dock shrink-0">
            <ChatInput
              key={chatSessionKey}
              onSend={handleSend}
              onStop={chatStreaming ? stopChat : undefined}
              mode={mode}
              disabled={
                workspaceBusy ||
                Boolean(approval) ||
                Boolean(conversationLoadError)
              }
              onSelectAnalysis={() => openInlineTool("analysis")}
              onExitMode={() => switchChatMode("qa")}
              onSelectDisclosure={() => openDisclosure()}
              onSelectReport={() => openReport()}
            />
          </div>
        </main>
        {analysisMounted && (
          <div
            className={`${inlineTool === "analysis" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
          >
            <PatentAnalysisWorkspace
              key={analysisKey}
              conversationId={analysisConversationId}
              onExit={() => switchChatMode("qa")}
              onBusyChange={setAnalysisBusy}
              onSaved={(id) => {
                setActiveAnalysisId(id);
                void loadConversations().catch(() =>
                  toast.error("无法刷新历史记录"),
                );
              }}
            />
          </div>
        )}
        {formulaMounted && (
          <div
            className={`${inlineTool === "search_formula" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
          >
            <SearchFormulaWorkflow
              key={formulaKey}
              embedded
              conversationId={formulaConversationId}
              onBack={() => setInlineTool(null)}
              onBusyChange={setFormulaBusy}
              onSaved={(id) => {
                setFormulaConversationId(id);
                void loadConversations().catch(() =>
                  toast.error("无法刷新历史记录"),
                );
              }}
            />
          </div>
        )}
        {disclosureMounted && (
          <div
            className={`${disclosureOpen ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
            data-inline-disclosure
          >
            <DisclosureGuidedWorkspace
              key={disclosureSessionKey}
              ref={disclosureRef}
              embedded
              active={disclosureOpen}
              initialConversationId={selectedDisclosureId}
              initialTaskId={selectedDisclosureTaskId}
              requestKey={disclosureRequestKey}
              onExit={() => setDisclosureOpen(false)}
              onTaskChange={handleDisclosureTask}
              onBusyChange={setDisclosureBusy}
            />
          </div>
        )}
        {reportMounted && (
          <div
            className={`${reportOpen ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
            data-inline-report
          >
            <ReportWorkspace
              key={reportSessionKey}
              embedded
              active={reportOpen}
              landingTool={reportTool}
              initialSearch={incomingSearch}
              initialConversationId={selectedReportConversationId}
              requestKey={reportRequestKey}
              onExit={() => setReportOpen(false)}
              onActiveConversationChange={setActiveReportConversationId}
              onBusyChange={setReportBusy}
              onRefreshConversations={() => void loadConversations()}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function AssistantWorkspace(
  props: Parameters<typeof AssistantWorkspaceContent>[0],
) {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          className="flex min-h-screen items-center justify-center"
        >
          正在加载…
        </div>
      }
    >
      <AssistantWorkspaceContent {...props} />
    </Suspense>
  );
}
