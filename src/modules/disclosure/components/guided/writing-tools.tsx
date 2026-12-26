import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Check, ChevronDown, Ellipsis, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/shared/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { sectionLabels, type DisclosureState } from "../../contracts";
import type { DisclosureTool } from "../disclosure-tools";

export type EffectChapter = "beneficialEffects" | "protectionPoints";
export type ReviewTab = "issues" | "suggestion" | "terms" | "attachments";
const reviewTabs: Record<ReviewTab, string> = {
  issues: "问题", suggestion: "优化建议", terms: "术语", attachments: "图表",
};

export function WritingMenu({ onOpen, disabled, onComprehensive }: {
  onOpen: (tool: DisclosureTool) => void;
  disabled: boolean;
  onComprehensive?: () => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" aria-label="更多操作" disabled={disabled}><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {onComprehensive && <>
          <DropdownMenuItem onSelect={onComprehensive}>综合检查</DropdownMenuItem>
          <DropdownMenuSeparator />
        </>}
        <DropdownMenuItem onSelect={() => onOpen("sources")}>参考资料</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpen("patents")}>相关专利检索</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpen("images")}>附图与检查</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onOpen("versions")}>版本记录</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpen("history")}>我的交底书</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EffectTabs({ value, onSelect, sections, suggestions }: {
  value: EffectChapter;
  onSelect: (section: EffectChapter) => void;
  sections: DisclosureState["sections"];
  suggestions: DisclosureState["suggestions"];
}) {
  return (
    <Tabs value={value} onValueChange={next => onSelect(next as EffectChapter)}>
      <TabsList aria-label="效果与保护点章节" className="h-auto w-full justify-start gap-4 rounded-none border-b bg-transparent p-0 sm:gap-7">
        {(["beneficialEffects", "protectionPoints"] as const).map(section => (
          <TabsTrigger key={section} value={section} aria-controls={"chapter-" + section}
            className="h-10 min-w-0 flex-initial gap-1.5 rounded-none border-0 border-b-2 border-transparent px-0 text-muted-foreground data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none">
            <span className="truncate">{sectionLabels[section]}</span>
            {sections[section].trim()
              ? <Check aria-label="已填写" className="size-3.5 text-primary" />
              : <span aria-label="待填写" className="size-2 rounded-full border border-muted-foreground" />}
            {suggestions.some(item => item.section === section) && <span aria-label="有建议待查看" className="size-1.5 rounded-full bg-primary" />}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function useNarrowEditor(container: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 880));
    observer.observe(element);
    return () => observer.disconnect();
  }, [container]);
  return narrow;
}

export function ReviewPanel({ tab, narrow, onSelect, onClose, counts, children }: {
  tab: ReviewTab;
  narrow: boolean;
  onSelect: (tab: ReviewTab) => void;
  onClose: () => void;
  counts: Record<ReviewTab, number>;
  children: ReactNode;
}) {
  const body = (
    <Tabs value={tab} onValueChange={value => onSelect(value as ReviewTab)} className="min-h-0 flex-1 gap-0">
      <div className="flex shrink-0 items-center gap-1 border-b px-3">
        <TabsList aria-label="方案辅助工具" className="h-12 flex-1 gap-1 bg-transparent p-0">
          {(Object.keys(reviewTabs) as ReviewTab[]).map(key => (
            <TabsTrigger key={key} value={key} aria-controls={"review-" + key}
              className="h-full flex-auto gap-1 rounded-none border-0 border-b-2 border-transparent px-1 text-[13px] text-muted-foreground data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none">
              {reviewTabs[key]}{counts[key] > 0 && <span className="text-xs tabular-nums">{counts[key]}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
        {!narrow && <Button size="icon-sm" variant="ghost" aria-label="收起辅助面板" onClick={onClose}><X /></Button>}
      </div>
      <div key={tab} id={"review-" + tab} role="tabpanel" aria-label={reviewTabs[tab]}
        className="custom-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 text-sm leading-6 [overflow-wrap:anywhere]">
        {children}
      </div>
    </Tabs>
  );
  return narrow ? (
    <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
      <SheetContent className="w-full gap-0 sm:max-w-md" aria-describedby={undefined} onCloseAutoFocus={event => event.preventDefault()}>
        <SheetTitle className="px-4 pt-4 text-base">方案辅助工具</SheetTitle>
        {body}
      </SheetContent>
    </Sheet>
  ) : (
    <aside aria-label="方案辅助工具" className="sticky top-1 flex max-h-[calc(100dvh-15rem)] min-h-72 min-w-0 flex-col self-start overflow-hidden rounded-xl border bg-card">
      {body}
    </aside>
  );
}

export function SuggestionDisclosure({ children, label, expanded = false }: {
  children: ReactNode;
  label: string;
  expanded?: boolean;
}) {
  return (
    <details data-chapter-suggestion open={expanded} className="group scroll-mt-3 rounded-xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium">
        {label}<ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="border-t p-4">{children}</div>
    </details>
  );
}
