/** Shown on every screen while a training (practice) outlet is selected: nothing done here is real. */
export function TrainingBanner({ outlet, compact = false }: { outlet: { name: string; isTraining?: boolean } | null | undefined; compact?: boolean }) {
  if (!outlet?.isTraining) return null;
  if (compact) {
    return <span role="status" className="rounded-md bg-warn-500 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-ink-950">Training</span>;
  }
  return (
    <p role="status" className="mb-4 rounded-lg border border-warn-300 bg-warn-100 px-3 py-2 text-sm font-medium text-ink-900">
      Training outlet ({outlet.name}): practice only. Orders and bills here are not real and never reach your reports, GST exports, stock or loyalty.
    </p>
  );
}
