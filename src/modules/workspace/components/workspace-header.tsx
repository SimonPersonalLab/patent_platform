import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { FeedbackDialog } from "@/modules/feedback/components/feedback-dialog";

export function WorkspaceTitleBar({ title, as: Title = "h1" }: {
  title: string;
  as?: "h1" | "span";
}) {
  return (
    <header className="studio-header flex min-h-16 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-5 py-3 text-sm sm:px-7">
      <Title className="text-base font-semibold text-foreground">{title}</Title>
      <span className="ml-auto hidden text-xs text-muted-foreground lg:inline">
        历史记录保存 30 天
      </span>
      <div className="ml-auto lg:ml-2">
        <FeedbackDialog module={title} />
      </div>
    </header>
  );
}

export function WorkspaceBackButton({ title, onBack, disabled }: {
  title: string;
  onBack: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={`返回对话，退出${title}模式`}
      disabled={disabled}
      onClick={onBack}
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      返回对话
    </Button>
  );
}

export function WorkspaceHeader({
  title,
  subtitle,
  onBack,
  backDisabled = false,
  actions,
}: {
  title: string;
  subtitle: ReactNode;
  onBack?: () => void;
  backDisabled?: boolean;
  actions?: ReactNode;
}) {
  return (
    <>
      <WorkspaceTitleBar title={title} />
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 pt-4 text-sm sm:px-7">
        <p className="min-w-0 flex-1 break-words text-sm leading-6 text-muted-foreground">
          {subtitle}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {onBack && <WorkspaceBackButton title={title} onBack={onBack} disabled={backDisabled} />}
        </div>
      </div>
    </>
  );
}
