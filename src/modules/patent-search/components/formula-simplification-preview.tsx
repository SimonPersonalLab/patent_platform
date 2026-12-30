export function FormulaSimplificationPreview({ original, simplified }: { original: string; simplified?: string }) {
  if (!simplified || simplified === original.trim()) return null;
  return (
    <div className="my-3 rounded-lg bg-muted/70 px-3 py-2 text-sm">
      <p className="text-xs font-medium text-primary">检索时将自动化简为</p>
      <p aria-label="化简预览" className="mt-1 max-h-28 overflow-auto font-mono [overflow-wrap:anywhere]">{simplified}</p>
    </div>
  );
}
