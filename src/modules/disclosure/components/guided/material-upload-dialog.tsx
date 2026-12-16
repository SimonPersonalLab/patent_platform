"use client";

import { useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import {
  materialTargets,
  sectionKeys,
  sectionLabels,
  type DisclosureState,
  type MaterialTarget,
} from "../../contracts";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";

export function MaterialUploadDialog({
  sections,
  hasImages,
  disabled,
  onUpload,
}: {
  sections: DisclosureState["sections"];
  hasImages: boolean;
  disabled: boolean;
  onUpload: (file: File, targets?: MaterialTarget[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [selected, setSelected] = useState<MaterialTarget[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const image = !!file && /\.(png|jpe?g)$/i.test(file.name);
  const filled = (target: MaterialTarget) =>
    target === "images" ? hasImages : !!sections[target].trim();
  const overwrite = sectionKeys.filter(
    (key) => selected.includes(key) && filled(key),
  );
  const option = (target: MaterialTarget) => {
    const checked = selected.includes(target);
    return (
      <label
        key={target}
        className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent"
      >
        <Checkbox
          checked={checked}
          onCheckedChange={(value) =>
            setSelected((previous) =>
              value
                ? [...previous, target]
                : previous.filter((key) => key !== target),
            )
          }
        />
        {target === "images" ? "文档附图（追加）" : sectionLabels[target]}
        {target !== "images" && filled(target) && (
          <span
            aria-hidden
            className="ml-auto shrink-0 text-xs text-muted-foreground"
          >
            {checked ? "将覆盖" : "已填写"}
          </span>
        )}
      </label>
    );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (value) {
          setFile(undefined);
          setSelected(materialTargets.filter((target) => !filled(target)));
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled}>
          <Paperclip aria-hidden />
          上传材料
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto bg-card p-4 sm:max-w-xl sm:p-6">
        <DialogHeader className="text-left">
          <DialogTitle>上传材料</DialogTitle>
          <DialogDescription>
            {image
              ? "图片将添加到技术方案，保留已有文字和附图。"
              : "提取期间将锁定所选字段。未勾选或未提取到的内容保留原文。"}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 items-center gap-3 rounded-lg border border-dashed p-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => picker.current?.click()}
          >
            {file ? "更换文件" : "选择文件"}
          </Button>
          <input
            ref={picker}
            type="file"
            aria-label="上传交底书材料"
            className="hidden"
            accept=".doc,.docx,.pdf,.png,.jpg,.jpeg"
            onChange={(event) => {
              const next = event.target.files?.[0];
              if (next) setFile(next);
              event.target.value = "";
            }}
          />
          <span className="min-w-0 break-all text-sm text-muted-foreground">
            {file?.name ?? "DOC、DOCX、PDF、PNG 或 JPEG，最大 10 MB"}
          </span>
        </div>
        {!image && (
          <fieldset className="min-w-0">
            <legend className="sr-only">提取范围</legend>
            <div className="flex items-center justify-between border-b pb-2 text-sm">
              <span className="font-medium">提取范围</span>
              <div className="flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={selected.length === materialTargets.length}
                  onClick={() => setSelected([...materialTargets])}
                >
                  全选
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!selected.length}
                  onClick={() => setSelected([])}
                >
                  清空
                </Button>
              </div>
            </div>
            <div className="grid py-1 sm:grid-cols-2">
              {sectionKeys.slice(0, 4).map(option)}
            </div>
            <div className="grid border-t pt-1 sm:grid-cols-2">
              {materialTargets.slice(4).map(option)}
            </div>
          </fieldset>
        )}
        {!image && !!overwrite.length && (
          <p
            role="status"
            className="text-sm text-amber-800 dark:text-amber-300"
          >
            提取成功后将覆盖
            {overwrite.map((key) => sectionLabels[key]).join("、")}的现有文字。
          </p>
        )}
        <DialogFooter className="flex-row max-sm:[&>button]:flex-1">
          <DialogClose asChild>
            <Button variant="outline">取消</Button>
          </DialogClose>
          <Button
            disabled={disabled || !file || (!image && !selected.length)}
            onClick={() => {
              if (!file) return;
              setOpen(false);
              onUpload(file, image ? undefined : selected);
            }}
          >
            {image ? "添加图片" : "开始提取"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
