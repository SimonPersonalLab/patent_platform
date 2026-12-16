import { Undo2 } from "lucide-react";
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
  dirty,
  revisionVisible,
  minHeight,
  onToggleRevision,
  onChange,
  onPasteTable,
  onRemoveTable,
  onUndo,
}: {
  section: ChapterSection;
  task: DisclosureTask | null;
  value: string;
  disabled: boolean;
  dirty: boolean;
  revisionVisible: boolean;
  minHeight?: string;
  onToggleRevision: () => void;
  onChange: (value: string) => void;
  onPasteTable: (rows: ClipboardRows) => void;
  onRemoveTable: (id: string) => void;
  onUndo: () => void;
}) {
  const base = task?.state.chapterRevisionBases?.[section];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={revisionVisible}
          onClick={onToggleRevision}
        >
          {revisionVisible ? "退出修订模式" : "查看修订"}
        </Button>
        <UndoOptimizationButton
          task={task}
          section={section}
          disabled={disabled}
          dirty={dirty}
          onUndo={onUndo}
        />
        {revisionVisible && (
          <span className="text-sm text-muted-foreground">
            对照最近一次采用优化建议前的内容；绿色为新增，红色删除线为删除。
          </span>
        )}
      </div>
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
      {!revisionVisible && <p className="text-xs text-muted-foreground">可单独粘贴 Word 或 Excel 表格，表格将放在本章末尾。</p>}
      {task && <DisclosureSectionTables state={task.state} section={section} disabled={disabled}
        onRemove={revisionVisible ? undefined : onRemoveTable} />}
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
  checking: boolean;
}) {
  const index =
    task?.state.images.findIndex((image) => image.id === imageId) ?? -1;
  const image = task?.state.images[index];
  if (!image || !task) return null;
  return (
    <figure className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <img
        src={`/api/agent/disclosures/${task.id}/assets/${image.id}`}
        alt={caption || `图${index + 1}`}
        className="mx-auto max-h-96 max-w-full object-contain"
      />
      <figcaption className="text-center text-sm">
        {figureCaption(index, caption ?? image.caption)}
      </figcaption>
      <Input
        aria-label={`图${index + 1}图片名称`}
        value={caption ?? image.caption}
        maxLength={1000}
        disabled={disabled}
        placeholder="请填写图片名称"
        onChange={(event) => onCaptionChange(event.target.value)}
      />
      <FigureCheck image={image} checking={checking} disabled={disabled} onCheck={onCheck} />
      <div className="flex flex-wrap gap-2">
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
    </figure>
  );
}

/** 光标缺失时提示用户先在正文中选择位置。 */
export function notifyCursorRequired() {
  toast.info("请先点击正文中需要放置图片的位置");
}
