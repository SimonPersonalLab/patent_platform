import type { ReactNode } from "react";

export function PatentResultsLayout({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full min-w-0 max-w-3xl space-y-4">
      {title && <h2 className="min-w-0 font-semibold">{title}</h2>}
      <div
        data-patent-results-grid
        className="grid grid-cols-1 items-start gap-4"
      >
        {children}
      </div>
    </div>
  );
}
