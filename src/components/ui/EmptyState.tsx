export function EmptyState({ message, hint }: { message: string; hint?: string }) {
  return (
    <div className="rounded border border-dashed border-slate-300 p-8 text-center">
      <p className="text-sm font-medium text-slate-700">{message}</p>
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}
