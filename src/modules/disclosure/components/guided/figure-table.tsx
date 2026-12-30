"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Textarea } from "@/shared/ui/textarea";
import {
  clipboardRowsSchema,
  sectionLabels,
  type ClipboardRows,
  type DisclosureState,
} from "../../contracts";
import { pastedTable } from "../../domain/pasted-tables";
import { readDisclosureResponse } from "../../client/response";
import type { DisclosureAction } from "../disclosure-tools";

export function FigureTable({
  taskId,
  image,
  disabled,
  perform,
}: {
  taskId: string;
  image: DisclosureState["images"][number];
  disabled: boolean;
  perform: (action: DisclosureAction) => Promise<boolean | undefined>;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ClipboardRows>();
  const [qualification, setQualification] = useState("");
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const section = image.section || "technicalSolution";
  const url = `/api/agent/disclosures/${taskId}/assets/${image.id}`;
  const recognize = async () => {
    controller.current?.abort();
    const current = (controller.current = new AbortController());
    setOpen(true);
    setRows(undefined);
    setError("");
    try {
      const draft = await readDisclosureResponse(
        await fetch(url + "/table", {
          method: "POST",
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(610000)]),
        }),
      );
      if (current.signal.aborted) return;
      const parsed = clipboardRowsSchema.parse(draft.rows);
      pastedTable(image.id, parsed);
      setQualification(draft.qualification || "");
      setRows(parsed);
    } catch (cause) {
      if (!current.signal.aborted)
        setError(cause instanceof Error ? cause.message : "表格识别未完成，请重试。");
    }
  };
  const close = () => {
    controller.current?.abort();
    setOpen(false);
    setRows(undefined);
  };
  const confirm = async () => {
    if (!rows) return;
    if (
      await perform({
        action: "paste-table",
        section,
        imageId: image.id,
        tableRows: rows,
        tableQualification: qualification,
      })
    )
      close();
    else setError("表格未保存。请检查表格内容及章节状态后重试。");
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        type="button"
        disabled={disabled}
        onClick={() => void recognize()}
      >
        识别为表格
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>核对图片中的表格</DialogTitle>
            <DialogDescription>
              请对照原图核实行列、单位、符号和数据性质。确认后表格将加到“{sectionLabels[section]}
              ”末尾，原图仍会保留。
            </DialogDescription>
          </DialogHeader>
          {/* eslint-disable-next-line @next/next/no-img-element -- 附件由浏览器携带当前会话凭据直接加载。 */}
          <img
            src={url}
            className="mx-auto max-h-60 max-w-full object-contain"
            alt={image.caption || image.name}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {!rows && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              正在识别表格…
            </p>
          )}
          {rows && (
            <>
              <div className="max-h-[38dvh] overflow-auto">
                <table aria-label="待核对的表格" className="w-full border-collapse">
                  <tbody>
                    {rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, c) => (
                          <td
                            key={c}
                            rowSpan={cell.rowSpan}
                            colSpan={cell.columnSpan}
                            className="min-w-32 border p-1"
                          >
                            <Textarea
                              rows={1}
                              className="min-h-9 resize-y border-0 shadow-none"
                              maxLength={3000}
                              aria-label={`第${r + 1}行第${c + 1}个单元格`}
                              value={cell.text}
                              disabled={disabled}
                              onChange={(event) => {
                                const text = event.target.value;
                                setRows(
                                  rows.map((line, i) =>
                                    i !== r ? line : line.map((v, j) => (j === c ? { ...v, text } : v)),
                                  ),
                                );
                              }}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <label className="space-y-1 text-sm">
                表格说明及数据限定
                <Textarea
                  maxLength={1000}
                  value={qualification}
                  disabled={disabled}
                  onChange={(event) => setQualification(event.target.value)}
                />
              </label>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" onClick={close} disabled={disabled}>
              取消
            </Button>
            {rows ? (
              <Button type="button" onClick={() => void confirm()} disabled={disabled}>
                已核对，添加表格
              </Button>
            ) : (
              error && (
                <Button type="button" disabled={disabled} onClick={() => void recognize()}>
                  重新识别
                </Button>
              )
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
