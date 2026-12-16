"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Menu,
  FileText,
  Folder,
  House,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/shared/utils";
import { Button } from "@/shared/ui/button";
import { ScrollArea } from "@/shared/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetTitle,
  SheetDescription,
} from "@/shared/ui/sheet";
import { Input } from "@/shared/ui/input";
import { NewTaskMenu, type NewTaskKind } from "./new-task-menu";

export type SidebarConversation = {
  id: string;
  type:
    | "qa"
    | "search"
    | "report"
    | "disclosure"
    | "analysis"
    | "search_formula";
  title: string;
  status: string;
  updatedAt: string;
  lastMessagePreview?: string | null;
  hasSearchSnapshot?: boolean;
  pendingApproval?: unknown;
};

const folders = [
  "qa",
  "report",
  "disclosure",
  "analysis",
] as const;
type SidebarFolder = (typeof folders)[number];

const folderLabels: Record<SidebarConversation["type"], string> = {
  qa: "通用对话",
  search: "专利检索",
  search_formula: "检索式生成",
  report: "检索报告",
  disclosure: "交底书撰写",
  analysis: "专利解析",
};

const folderPaths: Record<SidebarConversation["type"], string> = {
  qa: "/qa",
  search: "/patent-search",
  search_formula: "/patent-search-formula",
  report: "/report",
  disclosure: "/disclosure",
  analysis: "/patent-parse",
};

function historyFolder(type: SidebarConversation["type"]): SidebarFolder {
  return type === "search" || type === "search_formula" ? "report" : type;
}

export function ChatSidebar({
  conversations,
  activeConversationId,
  onHome,
  onNewTask,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  mode,
  onOpenDisclosure,
  disclosureBusy = false,
  onOpenReport,
  reportBusy = false,
  inlineHistory = false,
}: {
  conversations: SidebarConversation[];
  activeConversationId: string | null;
  onHome?: () => void;
  onNewTask: (task: NewTaskKind) => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => Promise<void>;
  mode:
    | "qa"
    | "search"
    | "report"
    | "disclosure"
    | "analysis"
    | "search_formula";
  onOpenDisclosure?: (conversationId?: string) => void;
  disclosureBusy?: boolean;
  onOpenReport?: (conversationId?: string) => void;
  reportBusy?: boolean;
  inlineHistory?: boolean;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingConversation, setRenamingConversation] =
    useState<SidebarConversation | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Set<SidebarFolder>>(
    () => new Set([historyFolder(mode)]),
  );
  useEffect(() => {
    setExpandedFolders((current) => new Set([...current, historyFolder(mode)]));
  }, [mode]);
  const [searchFolders, setSearchFolders] = useState(() => new Set<SidebarFolder>(folders));
  const matchingConversations = useMemo(
    () =>
      conversations.filter((item) =>
        item.title.toLowerCase().includes(query.toLowerCase()),
      ),
    [conversations, query],
  );
  const counts = { qa: 0, disclosure: 0, report: 0, analysis: 0 };
  for (const item of conversations) counts[historyFolder(item.type)]++;
  const beginRename = (conversation: SidebarConversation) => {
    setRenamingConversation(conversation);
    setRenameTitle(conversation.title);
  };
  const submitRename = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renamingConversation || !onRenameConversation) return;
    const title = renameTitle.trim();
    if (!title) return;
    if (title === renamingConversation.title) {
      setRenamingConversation(null);
      return;
    }
    setRenaming(true);
    try {
      await onRenameConversation(renamingConversation.id, title);
      setRenamingConversation(null);
    } finally {
      setRenaming(false);
    }
  };
  const chooseTask = (task: NewTaskKind) => {
    setMobileOpen(false);
    onNewTask(task);
  };
  const homeLink = (
    <Button asChild variant="ghost" size="icon">
      <Link
        href="/"
        aria-label="返回首页"
        title="返回首页"
        onNavigate={onHome ? (event) => {
          event.preventDefault();
          onHome();
        } : undefined}
      >
        <House aria-hidden="true" />
      </Link>
    </Button>
  );
  const compactSidebar = (
    <aside className="relative z-20 flex h-full min-h-0 w-14 shrink-0 flex-col items-center overflow-hidden border-r bg-sidebar py-3">
      <Button
        variant="ghost"
        size="icon"
        className="mb-3"
        aria-label="展开菜单"
        title="展开菜单"
        onClick={() => setCollapsed(false)}
      >
        <PanelLeftClose className="h-4 w-4 rotate-180" />
      </Button>
      {homeLink}
      <NewTaskMenu compact disabled={disclosureBusy || reportBusy} onChoose={chooseTask} />
    </aside>
  );
  const sidebar = (
    <aside className="relative z-20 flex h-full min-h-0 w-full shrink-0 flex-col overflow-hidden border-r bg-sidebar">
      <div className="flex h-16 shrink-0 items-center border-b px-4 md:pr-2">
        {searchOpen ? (
          <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-card px-2 focus-within:ring-2 focus-within:ring-ring">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input autoFocus type="search" value={query} aria-label="搜索历史记录" placeholder="搜索历史记录…"
              onChange={event => { setQuery(event.target.value); setSearchFolders(new Set(folders)); }}
              onKeyDown={event => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                  setSearchOpen(false);
                  searchButton.current?.focus();
                }
              }}
              className="w-full min-w-0 bg-transparent text-sm outline-none" />
          </label>
        ) : (
          <>
            <div className="mr-auto flex items-center gap-2 whitespace-nowrap">
              <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-primary">
                <FileText className="size-4 text-primary-foreground" />
              </span>
              <span className="text-base font-semibold leading-5">专利助手</span>
            </div>
            {homeLink}
          </>
        )}
        <Button ref={searchButton} type="button" variant="ghost" size="icon"
          aria-label={searchOpen ? "关闭搜索" : "搜索历史记录"} title={searchOpen ? "关闭搜索" : "搜索历史记录"}
          aria-expanded={searchOpen}
          onClick={() => { setQuery(""); setSearchOpen(!searchOpen); }}>
          {searchOpen ? <X /> : <Search />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hidden md:inline-flex"
          aria-label="收起菜单"
          title="收起菜单"
          onClick={() => setCollapsed(true)}
        >
          <PanelLeftClose className="h-4 w-4" />
        </Button>
      </div>
      <div className="p-3">
        <NewTaskMenu disabled={disclosureBusy || reportBusy} onChoose={chooseTask} />
      </div>
      <ScrollArea
        type="always"
        className="chat-history-scroll h-0 min-h-0 flex-1 overflow-hidden px-2 py-3"
      >
        <p className="px-2 pb-2 text-xs font-medium text-muted-foreground">
          历史记录
        </p>
        <div className="space-y-1">
          {query && !matchingConversations.length && <p className="px-2 py-4 text-sm text-muted-foreground">没有匹配的历史记录，请调整搜索词</p>}
          {folders.map((folder) => {
            const folderConversations = matchingConversations.filter(
              (item) => historyFolder(item.type) === folder,
            );
            if (query && !folderConversations.length) return null;
            const expanded = (query ? searchFolders : expandedFolders).has(folder);
            return (
              <div key={folder} className="mb-2">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() =>
                    (query ? setSearchFolders : setExpandedFolders)((previous) => {
                      const next = new Set(previous);
                      if (next.has(folder)) next.delete(folder);
                      else next.add(folder);
                      return next;
                    })
                  }
                  className={cn(
                    "flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-sidebar-accent",
                    historyFolder(mode) === folder && "bg-sidebar-accent font-semibold text-primary",
                  )}
                >
                  <Folder className="h-4 w-4 text-muted-foreground" />
                  <span className="flex-1">{folderLabels[folder]}历史</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {query ? folderConversations.length : counts[folder]}
                  </span>
                </button>
                {expanded && (
                  <div className="ml-4 border-l pl-2">
                    {folderConversations.map((item) => (
                      <div
                        key={item.id}
                        className={cn(
                          "group/item relative flex w-full items-start gap-1 rounded-lg hover:bg-sidebar-accent",
                          item.id === activeConversationId &&
                            "bg-sidebar-accent",
                        )}
                      >
                        {inlineHistory ||
                        item.type === mode ||
                        (folder === "disclosure" && onOpenDisclosure) ||
                        ((item.type === "report" || item.hasSearchSnapshot) && (onOpenReport || mode === "report")) ? (
                          <button
                            disabled={
                              ((inlineHistory || folder === "disclosure") && disclosureBusy) ||
                              ((inlineHistory || folder === "report") && reportBusy)
                            }
                            onClick={() => {
                              if (folder === "disclosure" && onOpenDisclosure)
                                onOpenDisclosure(item.id);
                              else if ((item.type === "report" || item.hasSearchSnapshot) && onOpenReport)
                                onOpenReport(item.id);
                              else onSelectConversation(item.id);
                              setMobileOpen(false);
                            }}
                            aria-current={item.id === activeConversationId ? "true" : undefined}
                            className="flex min-w-0 flex-1 items-start gap-2 rounded-lg pr-9 py-2 pl-2 text-left text-sm aria-[current=true]:font-semibold aria-[current=true]:text-primary"
                          >
                            <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <HistoryItem item={item} />
                          </button>
                        ) : (
                          <Link
                            href={`${folderPaths[item.hasSearchSnapshot ? "report" : item.type]}?conversationId=${encodeURIComponent(item.id)}`}
                            aria-current={item.id === activeConversationId ? "true" : undefined}
                            className="flex min-w-0 flex-1 items-start gap-2 rounded-lg pr-9 py-2 pl-2 text-left text-sm aria-[current=true]:font-semibold aria-[current=true]:text-primary"
                          >
                            <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <HistoryItem item={item} />
                          </Link>
                        )}
                        <DropdownMenu
                          open={openMenuId === item.id}
                          onOpenChange={(open) =>
                            setOpenMenuId(open ? item.id : null)
                          }
                        >
                          <DropdownMenuTrigger
                            aria-label={`操作历史记录：${item.title}`}
                            className="absolute right-2 top-2 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-foreground shadow-sm transition-[color,opacity] hover:bg-sidebar-accent md:opacity-0 group-hover/item:opacity-100 group-focus-within/item:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {onRenameConversation && (
                              <DropdownMenuItem
                                onSelect={() => beginRename(item)}
                              >
                                <Pencil className="h-4 w-4" />
                                重命名
                              </DropdownMenuItem>
                            )}
                            {onDeleteConversation && (
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => onDeleteConversation(item.id)}
                              >
                                <Trash2 className="h-4 w-4" />
                                删除
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    ))}
                    {folderConversations.length === 0 && (
                      <p className="px-2 py-4 text-sm text-muted-foreground">
                        暂无历史记录
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
      <div className="border-t p-3 text-xs text-muted-foreground">
        <p>匿名会话 · 自动保留 30 天</p>
      </div>
      <Dialog
        open={Boolean(renamingConversation)}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenamingConversation(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名历史记录</DialogTitle>
          </DialogHeader>
          <form onSubmit={submitRename} className="space-y-4">
            <Input
              value={renameTitle}
              onChange={(event) => setRenameTitle(event.target.value)}
              maxLength={80}
              autoFocus
              disabled={renaming}
              aria-label="历史记录名称"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renaming}
                onClick={() => setRenamingConversation(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={renaming || !renameTitle.trim()}>
                {renaming ? "保存中…" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </aside>
  );
  return (
    <>
      <div
        className={cn(
          "hidden h-full shrink-0 md:block",
          collapsed ? "w-14" : "w-60",
        )}
        data-history-sidebar
        data-side="left"
      >
        {collapsed ? compactSidebar : sidebar}
      </div>
      <div className="w-12 shrink-0 border-r bg-card px-1 py-2 md:hidden">
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetTrigger asChild aria-controls={`workspace-menu-${mode}`}>
            <Button variant="ghost" size="icon" aria-label="打开菜单">
              <Menu className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent
            id={`workspace-menu-${mode}`}
            side="left"
            className="w-[min(288px,90vw)] gap-0 p-0"
          >
            <SheetTitle className="sr-only">功能导航与历史记录</SheetTitle>
            <SheetDescription className="sr-only">
              选择功能，或打开已保存的历史记录。
            </SheetDescription>
            <div
              className="h-full min-h-0"
              onClick={(event) => {
                const target = event.target as HTMLElement;
                if (target.closest("a")) setMobileOpen(false);
              }}
            >
              {sidebar}
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </>
  );
}

function HistoryItem({ item }: { item: SidebarConversation }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate" title={item.title}>
        {item.title}
      </span>
      <span className="mt-0.5 block text-xs text-muted-foreground">
        {folderLabels[item.type] || "已停用功能"}
        {item.status === "awaiting_approval" ? " · 待确认" : ""}
      </span>
      {item.lastMessagePreview?.startsWith("上次请求") && (
        <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={item.lastMessagePreview}>
          {item.lastMessagePreview}
        </span>
      )}
    </span>
  );
}
