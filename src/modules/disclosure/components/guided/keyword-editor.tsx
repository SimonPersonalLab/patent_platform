import { useId } from "react";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import type { DisclosureState } from "@/modules/disclosure/contracts";
import type { ChapterSection } from "./chapter-editor";

type Keywords = NonNullable<DisclosureState["keywords"]>;

const directionPlaceholders: Record<ChapterSection, string> = {
  techBackground: "例如：重点说明现有控制方式的不足，以及需要解决的响应问题。",
  beneficialEffects: "例如：重点说明温度控制稳定性和能耗方面的效果。",
  protectionPoints: "例如：重点归纳传感器与控制器的配合关系。",
};

/** 章节生成方向输入；仅在用户请求生成初稿时展示。 */
export function GenerationDirectionInput({
  section,
  direction,
  disabled,
  onDirectionChange,
  onStart,
  onCancel,
}: {
  section: ChapterSection;
  direction: string;
  disabled: boolean;
  onDirectionChange: (value: string) => void;
  onStart: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-3 rounded-lg border bg-muted/40 p-3">
      <label
        htmlFor={`generation-direction-${section}`}
        className="text-sm font-medium"
      >
        生成方向
      </label>
      <Textarea
        id={`generation-direction-${section}`}
        value={direction}
        placeholder={directionPlaceholders[section]}
        maxLength={2000}
        disabled={disabled}
        className="min-h-24"
        onChange={(event) => onDirectionChange(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={disabled || !direction.trim()}
          onClick={onStart}
        >
          开始生成
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onCancel}>
          取消
        </Button>
      </div>
    </div>
  );
}

/** 关键术语释义编辑列表。 */
export function KeywordEditor({
  keywords,
  disabled,
  canExtract,
  extracting,
  feedback,
  onExtract,
  onChange,
}: {
  keywords: Keywords;
  disabled: boolean;
  canExtract: boolean;
  extracting: boolean;
  feedback: string;
  onExtract: () => void;
  onChange: (next: Keywords) => void;
}) {
  const id = useId();
  const edit = (index: number, patch: Partial<Keywords[number]>) =>
    onChange(keywords.map((entry, i) => i === index ? { ...entry, ...patch } : entry));
  const focusEntry = (index: number) => {
    requestAnimationFrame(() => {
      const target = document.getElementById(index < 0 ? `${id}-add` : `${id}-term-${index}`);
      target?.focus({ preventScroll: true });
      target?.closest("li")?.scrollIntoView({ block: "nearest" });
    });
  };
  const field = "min-w-0 scroll-mt-16 resize-none rounded-md border-0 px-2 py-1.5 leading-6 shadow-none dark:bg-transparent hover:bg-background focus:bg-card focus-visible:ring-2 focus-visible:ring-ring/70";
  const hint = !canExtract ? "填写技术方案后可以提取术语，也可以手动添加。"
    : keywords.length ? "提取的释义仅供参考，可直接修改。"
    : "可以从技术方案提取术语和参考释义，也可以手动添加。";
  return (
    <section className="min-w-0" aria-label="关键术语释义">
      <div className="sticky -top-4 z-10 -mt-4 flex flex-wrap items-center justify-between gap-2 bg-card pt-4 pb-2 [[data-slot=sheet-content]_&]:bg-background">
        <h3 className="text-[15px] font-semibold">关键术语释义</h3>
        <div className="flex gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            className="text-primary hover:bg-accent"
            disabled={disabled || !canExtract || keywords.length >= 30}
            aria-busy={extracting}
            onClick={onExtract}
          >
            <Sparkles aria-hidden="true" className="size-3.5" />
            {extracting ? "正在提取…" : "提取术语"}
          </Button>
          <Button
            id={`${id}-add`}
            size="sm"
            variant="outline"
            className="border-border bg-card shadow-none"
            disabled={disabled || keywords.length >= 30}
            onClick={() => {
              onChange([...keywords, { term: "", definition: "" }]);
              focusEntry(keywords.length);
            }}
          >
            <Plus aria-hidden="true" />
            添加
          </Button>
        </div>
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground" role="status">
        {extracting ? "正在从技术方案中提取术语，已有释义将保留。"
          : feedback || (keywords.length >= 30 ? "已达到 30 个术语的上限。" : hint)}
      </p>
      <ol className="mt-3 space-y-3">
        {keywords.map((item, index) => (
          <li key={index} className="relative min-w-0 scroll-mt-16 rounded-xl border bg-card transition-colors focus-within:border-ring/70">
            <div className="flex items-start gap-1 rounded-t-[inherit] bg-accent/70 py-1 pr-11 pl-3">
              <label htmlFor={`${id}-term-${index}`} className="mt-2.5 shrink-0 border-r border-primary/20 pr-2 text-xs font-medium text-primary">
                术语
              </label>
              <Textarea
                id={`${id}-term-${index}`}
                aria-label={`术语 ${index + 1}`}
                value={item.term}
                rows={1}
                enterKeyHint="next"
                maxLength={300}
                disabled={disabled}
                placeholder="输入术语或缩写"
                className={`${field} max-h-32 min-h-9 flex-1 font-semibold text-primary placeholder:font-normal md:text-[15px]`}
                onChange={event => edit(index, { term: event.target.value.replace(/\n/g, " ") })}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  document.getElementById(`${id}-definition-${index}`)?.focus();
                }}
              />
            </div>
            <div className="flex items-start gap-1 py-1.5 pr-2 pl-3">
              <label htmlFor={`${id}-definition-${index}`} className="mt-2.5 shrink-0 border-r pr-2 text-xs text-muted-foreground">
                释义
              </label>
              <Textarea
                id={`${id}-definition-${index}`}
                aria-label={`释义 ${index + 1}`}
                value={item.definition}
                rows={2}
                maxLength={3000}
                disabled={disabled}
                placeholder="说明该术语在方案中的含义"
                className={`${field} max-h-64 min-h-14 flex-1`}
                onChange={event => edit(index, { definition: event.target.value })}
              />
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              className="absolute top-1.5 right-1.5 scroll-mt-16 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              aria-label={`删除术语 ${index + 1}`}
              title="删除此术语和释义"
              disabled={disabled}
              onClick={() => {
                onChange(keywords.filter((_, i) => i !== index));
                focusEntry(Math.min(index, keywords.length - 2));
              }}
            >
              <Trash2 aria-hidden="true" className="size-4" />
            </Button>
          </li>
        ))}
      </ol>
    </section>
  );
}
