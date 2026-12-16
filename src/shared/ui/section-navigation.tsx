import type { ComponentProps, ReactNode } from "react";

export function SectionNavigation({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <nav
      aria-label={label}
      className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-1 border-y bg-card py-2 sm:justify-start sm:gap-x-6"
    >
      {children}
    </nav>
  );
}

export function SectionNavigationButton(
  props: Pick<
    ComponentProps<"button">,
    "children" | "disabled" | "onClick" | "aria-controls"
  >,
) {
  return (
    <button
      type="button"
      className="min-h-10 whitespace-nowrap rounded-lg text-xs font-medium text-primary enabled:hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 sm:px-3 sm:text-sm"
      {...props}
    />
  );
}
