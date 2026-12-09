export function StatusBadge({ tone, children }: { tone: 'ok' | 'warn' | 'bad'; children: React.ReactNode }) {
  const classes = {
    ok: 'bg-emerald-50 text-emerald-700',
    warn: 'bg-amber-50 text-amber-700',
    bad: 'bg-red-50 text-red-700',
  }[tone];
  return <span className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${classes}`}>{children}</span>;
}
