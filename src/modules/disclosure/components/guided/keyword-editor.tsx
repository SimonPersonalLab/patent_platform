import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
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
  return (
    <section
      className="space-y-3"
      aria-label="关键术语释义"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-medium">关键术语释义</h3>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="text-primary"
            disabled={disabled || !canExtract || keywords.length >= 30}
            aria-busy={extracting}
            onClick={onExtract}
          >
            {extracting ? "正在提取…" : "提取术语"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-foreground"
            disabled={disabled || keywords.length >= 30}
            onClick={() => onChange([...keywords, { term: "", definition: "" }])}
          >
            <Plus aria-hidden="true" />
            添加
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground" role="status">
        {extracting ? "正在从技术方案中提取术语，已有释义将保留。"
          : feedback || (keywords.length >= 30 ? "已达到 30 个术语的上限。"
            : canExtract ? "AI 提取的术语会附上参考释义，手动添加的术语请自行填写。"
            : "填写技术方案后可以提取术语，也可以手动添加。")}
      </p>
      {keywords.map((item, index) => (
        <div key={index} className="flex min-w-0 items-start gap-2">
          <div className="grid min-w-0 flex-1 gap-1.5">
            <Input
              aria-label={`术语 ${index + 1}`}
              value={item.term}
              maxLength={300}
              disabled={disabled}
              placeholder="术语"
              onChange={(event) =>
                onChange(
                  keywords.map((entry, i) =>
                    i === index ? { ...entry, term: event.target.value } : entry,
                  ),
                )
              }
            />
            <Textarea
              aria-label={`释义 ${index + 1}`}
              value={item.definition}
              maxLength={3000}
              disabled={disabled}
              placeholder="填写术语含义"
              className="min-h-14 resize-y text-sm"
              onChange={(event) =>
                onChange(
                  keywords.map((entry, i) =>
                    i === index
                      ? { ...entry, definition: event.target.value }
                      : entry,
                  ),
                )
              }
            />
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`删除术语 ${index + 1}`}
            disabled={disabled}
            onClick={() => onChange(keywords.filter((_, i) => i !== index))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
    </section>
  );
}
