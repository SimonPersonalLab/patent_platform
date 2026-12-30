import { ChevronDown, Undo2 } from "lucide-react";
import { toast } from "@/shared/ui/sonner";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { figureCaption } from "@/modules/disclosure/domain/figure-names";
import { canUndoOptimization } from "@/modules/disclosure/domain/optimization-undo";
import {
  sectionLabels,
  type ClipboardRows,
  type DisclosureTask,
  type SectionKey,
} from "@/modules/disclosure/contracts";
import { DisclosureSectionTables } from "../disclosure-section-tables";
import { pasteDisclosureProse } from "../paste-disclosure-prose";
import { limits } from "./constants";
import { RevisionContent } from "./revision-content";
import { FigureTable } from "./figure-table";
import { FigureCheck } from "./figure-check";

export type ChapterSection =
  | "techBackground"
  | "beneficialEffects"
  | "protectionPoints";

/** 章节正文输入框，统一处理长度上限与粘贴重排。 */
export function SectionEditor({
  section,
  value,
  disabled,
  minHeight = "min-h-72",
  onChange,
  onPasteTable,
}: {
  section: SectionKey;
  value: string;
  disabled: boolean;
  minHeight?: string;
  onChange: (value: string) => void;
  onPasteTable?: (rows: ClipboardRows) => void;
}) {
  return (
    <Textarea
      id={`section-${section}`}
      aria-label={sectionLabels[section]}
      value={value}
      disabled={disabled}
      maxLength={limits[section]}
      placeholder={({
        techBackground: "描述现有技术的做法、存在的不足和需要解决的问题…",
        beneficialEffects: "说明方案带来的具体效果，以及哪些技术措施产生了这些效果…",
        protectionPoints: "概括希望保护的核心结构、方法步骤或关键配合关系…",
      } as Partial<Record<SectionKey, string>>)[section]}
      onChange={(event) => onChange(event.target.value)}
      onPaste={(event) => pasteDisclosureProse(event, onChange, onPasteTable)}
      className={`${minHeight} resize-y bg-background text-sm leading-7`}
    />
  );
}

/** 撤销优化入口；仅在存在可撤销记录时渲染。 */
export function UndoOptimizationButton({
  task,
  section,
  disabled,
  dirty,
  onUndo,
}: {
  task: DisclosureTask | null;
  section: SectionKey;
  disabled: boolean;
  dirty: boolean;
  onUndo: () => void;
}) {
  if (!task || !canUndoOptimization(task.state, section)) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={disabled || dirty}
      aria-label={`撤销修改（${sectionLabels[section]}）`}
      onClick={onUndo}
    >
      <Undo2 aria-hidden="true" />
      撤销修改
    </Button>
  );
}

/** 章节编辑器：修订模式开关、撤销入口、正文输入与章节表格。 */
export function ChapterEditor({
  section,
  task,
  value,
  disabled,
  revisionVisible,
  minHeight,
  onChange,
  onPasteTable,
  onRemoveTable,
}: {
  section: ChapterSection;
  task: DisclosureTask | null;
  value: string;
  disabled: boolean;
  revisionVisible: boolean;
  minHeight?: string;
  onChange: (value: string) => void;
  onPasteTable: (rows: ClipboardRows) => void;
  onRemoveTable: (id: string) => void;
}) {
  const base = task?.state.chapterRevisionBases?.[section];
  return (
    <div className="space-y-3">
      {revisionVisible ? (
        <div
          id={`section-${section}`}
          aria-label={`${sectionLabels[section]}修订对照`}
          className="min-h-40 whitespace-pre-wrap break-words rounded-lg border bg-background p-3 text-sm leading-7"
        >
          {base === undefined ? (
            "尚无已采用的优化记录。"
          ) : (
            <RevisionContent before={base} after={value} />
          )}
        </div>
      ) : (
        <SectionEditor
          section={section}
          value={value}
          disabled={disabled}
          minHeight={minHeight}
          onChange={onChange}
          onPasteTable={onPasteTable}
        />
      )}
      {task && <div data-chapter-tables tabIndex={-1} className="space-y-3 empty:hidden"><DisclosureSectionTables state={task.state} section={section} disabled={disabled}
        onRemove={revisionVisible ? undefined : onRemoveTable} /></div>}
    </div>
  );
}

/** 插图卡片：名称编辑、移动到光标位置与删除。 */
export function InlineFigure({
  task,
  imageId,
  caption,
  disabled,
  onCaptionChange,
  onMoveToCursor,
  onRemove,
  onCheck,
  perform,
  checking,
}: {
  task: DisclosureTask | null;
  imageId: string;
  caption: string | undefined;
  disabled: boolean;
  onCaptionChange: (value: string) => void;
  onMoveToCursor: () => void;
  onRemove: () => void;
  onCheck: () => void;
  perform: React.ComponentProps<typeof FigureTable>["perform"];
  checking: boolean;
}) {
  const index =
    task?.state.images.findIndex((image) => image.id === imageId) ?? -1;
  const image = task?.state.images[index];
  if (!image || !task) return null;
  return (
    <figure id={"figure-" + image.id} className="space-y-3 rounded-lg border bg-muted/20 p-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- 附件由浏览器携带当前会话凭据直接加载。 */}
      <img
        src={`/api/agent/disclosures/${task.id}/assets/${image.id}`}
        alt={caption || `图${index + 1}`}
        className="mx-auto max-h-96 max-w-full object-contain"
      />
      <figcaption className="text-center text-sm">
        {figureCaption(index, caption ?? image.caption)}
      </figcaption>
      <FigureCheck task={task} image={image} checking={checking} disabled={disabled} onCheck={onCheck} />
      <details className="group">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-sm text-muted-foreground">
          图片操作<ChevronDown className="size-3.5 group-open:rotate-180" />
        </summary>
        <Input className="my-2"
        aria-label={`图${index + 1}图片名称`}
        value={caption ?? image.caption}
        maxLength={1000}
        disabled={disabled}
        placeholder="请填写图片名称"
        onChange={(event) => onCaptionChange(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <FigureTable taskId={task.id} image={image} disabled={disabled} perform={perform} />
        {image.section !== "techBackground" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={onMoveToCursor}
          >
            移动到光标位置
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onRemove}>
          删除图片
        </Button>
      </div>
      </details>
    </figure>
  );
}

/** 光标缺失时提示用户先在正文中选择位置。 */
export function notifyCursorRequired() {
  toast.info("请先点击正文中需要放置图片的位置");
}
