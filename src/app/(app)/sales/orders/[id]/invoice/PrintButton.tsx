'use client';

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      data-print="hide"
      className="rounded bg-slate-900 px-3 py-2 text-sm text-white"
    >
      Cetak
    </button>
  );
}
