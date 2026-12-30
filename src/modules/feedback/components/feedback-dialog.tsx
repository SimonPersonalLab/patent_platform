"use client";

import { AlertMessage } from "@/shared/ui/alert";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ImagePlus, MessageSquarePlus, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { MAX_FEEDBACK_IMAGES, MAX_FEEDBACK_IMAGE_BYTES } from "@/modules/feedback/contracts";
import { Textarea } from "@/shared/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";

export function FeedbackDialog({ module }: { module: string }) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("bug");
  const [content, setContent] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const urls = images.map((image) => URL.createObjectURL(image));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [images]);

  function addImages(files: File[]) {
    if (busy) return;
    if (images.length + files.length > MAX_FEEDBACK_IMAGES) {
      setError("每条反馈最多上传 3 张图片。");
      return;
    }
    if (
      files.some(
        (file) =>
          !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
          !file.size ||
          file.size > MAX_FEEDBACK_IMAGE_BYTES,
      )
    ) {
      setError("请选择 PNG、JPG 或 WebP 图片，每张不超过 5 MB。");
      return;
    }
    setError("");
    setImages((current) => [...current, ...files]);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (content.trim().length < 5) {
      setError("请至少填写 5 个字，帮助我们了解问题。");
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.set("category", category);
      form.set("content", content);
      form.set("page", pathname);
      form.set("module", module);
      images.forEach((image) => form.append("images", image));
      const response = await fetch("/api/feedback", {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "提交失败，请重试");
      setReceipt(data.id);
      setContent("");
      setImages([]);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name !== "TimeoutError"
          ? cause.message
          : "提交超时，请稍后重试。",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0 gap-2 shadow-none"
      aria-label="意见反馈"
      aria-haspopup="dialog"
      title="意见反馈"
      disabled={!mounted}
    >
      <MessageSquarePlus className="h-4 w-4" />
      意见反馈
    </Button>
  );

  // 首次服务端与客户端渲染使用相同入口；挂载后才创建 Radix 的弹窗关联 ID。
  if (!mounted) return trigger;

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          if (value) {
            setReceipt("");
            setError("");
          }
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>意见反馈</DialogTitle>
          <DialogDescription>
            当前功能：{module}。欢迎告诉我们遇到的问题或改进建议。
          </DialogDescription>
        </DialogHeader>
        {receipt ? (
          <div className="space-y-4">
            <AlertMessage tone="success" heading="反馈已收到，感谢你的帮助！">
              反馈编号：{receipt}
            </AlertMessage>
            <Button className="w-full" onClick={() => setOpen(false)}>
              完成
            </Button>
          </div>
        ) : (
          <form
            onSubmit={submit}
            className="space-y-4"
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.items)
                .filter(
                  (item) =>
                    item.kind === "file" && item.type.startsWith("image/"),
                )
                .map((item) => item.getAsFile())
                .filter((file): file is File => Boolean(file));
              if (files.length) {
                event.preventDefault();
                addImages(files);
              }
            }}
          >
            <fieldset disabled={busy} className="space-y-4">
              <label className="grid gap-2 text-sm font-medium">
                反馈类型
                <select
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  className="h-10 w-full rounded-md border bg-background px-3"
                >
                  <option value="bug">功能异常</option>
                  <option value="result">结果不准确</option>
                  <option value="suggestion">改进建议</option>
                  <option value="other">其他意见</option>
                </select>
              </label>
              <label className="grid gap-2 text-sm font-medium">
                问题或建议（必填）
                <Textarea
                  required
                  minLength={5}
                  maxLength={5000}
                  rows={6}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="例如：在哪个步骤遇到问题？期望得到什么结果？实际发生了什么？"
                  aria-describedby="feedback-note"
                />
              </label>
              <p id="feedback-note" className="text-xs text-muted-foreground">
                {content.length}/5000 字。请勿填写密码、密钥或敏感业务资料。
              </p>
              <div className="space-y-3">
                <p className="text-sm font-medium">测试截图（选填）</p>
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  className="sr-only"
                  aria-label="选择测试截图"
                  disabled={busy}
                  onChange={(event) => {
                    addImages(Array.from(event.target.files || []));
                    event.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="w-full gap-2 border-dashed"
                  disabled={images.length >= MAX_FEEDBACK_IMAGES || busy}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImagePlus className="h-4 w-4" />
                  添加截图（{images.length}/3）
                </Button>
                <p className="text-xs text-muted-foreground">
                  支持 PNG、JPG、WebP，每张最多 5 MB。也可在表单中按 Ctrl+V
                  粘贴截图。
                </p>
                {images.length > 0 && (
                  <ul className="grid grid-cols-3 gap-2">
                    {images.map((image, index) => (
                      <li
                        key={`${image.name}-${index}`}
                        className="relative min-w-0 rounded-md border p-1"
                      >
                        {/* Local object URLs are revoked when the selection changes. */}
                        <a
                          href={previews[index]}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`查看截图 ${image.name}`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- 直接预览用户选择的图片，保持原图尺寸和本地地址。 */}
                          <img
                            src={previews[index]}
                            alt={`测试截图：${image.name}`}
                            className="h-24 w-full rounded object-contain"
                          />
                        </a>
                        <p
                          className="truncate px-1 text-xs text-muted-foreground"
                          title={image.name}
                        >
                          {image.name}
                        </p>
                        <Button
                          type="button"
                          variant="secondary"
                          size="icon"
                          className="absolute right-0 top-0 h-7 w-7 rounded-full shadow"
                          onClick={() =>
                            setImages((current) =>
                              current.filter((_, i) => i !== index),
                            )
                          }
                          aria-label={`移除截图 ${image.name}`}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </fieldset>
            {error && (
              <AlertMessage tone="error">{error}</AlertMessage>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={busy || content.trim().length < 5}
              >
                {busy ? "提交中…" : "提交反馈"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
