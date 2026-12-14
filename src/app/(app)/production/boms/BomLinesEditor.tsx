'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';

export interface BomProductOption {
  sku: string;
  name: string;
  unit: string;
}

export interface BomLineInput {
  sku: string;
  qty: string;
  scrapBp: string;
  unit: string;
}

export function BomLinesEditor({
  products,
  initialLines,
}: {
  products: BomProductOption[];
  initialLines: BomLineInput[];
}) {
  const [rows, setRows] = useState<BomLineInput[]>(
    initialLines.length > 0
      ? initialLines
      : [{ sku: products[0]?.sku ?? '', qty: '1', scrapBp: '0', unit: products[0]?.unit ?? 'pcs' }],
  );

  const csvValue = rows
    .filter((row) => row.sku.trim() !== '' && Number(row.qty) > 0)
    .map((row) => `${row.sku.trim()},${row.qty.trim()},${row.scrapBp.trim() || '0'},${row.unit.trim() || 'pcs'}`)
    .join('\n');

  function updateRow(index: number, patch: Partial<BomLineInput>) {
    setRows((prev) => prev.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  }

  return (
    <div className="space-y-3">
      <input type="hidden" name="lines" value={csvValue} />
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-slate-700 dark:text-slate-200">Komponen BOM</span>
        <button
          type="button"
          onClick={() =>
            setRows((prev) => [
              ...prev,
              { sku: products[0]?.sku ?? '', qty: '1', scrapBp: '0', unit: products[0]?.unit ?? 'pcs' },
            ])
          }
          className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <Plus className="h-3.5 w-3.5" />
          Tambah komponen
        </button>
      </div>

      <div className="space-y-2">
        {rows.map((row, index) => (
          <div key={index} className="grid gap-2 rounded-md border border-slate-200 p-2.5 sm:grid-cols-12 dark:border-slate-700">
            <label className="text-xs sm:col-span-5">
              <span className="text-slate-500 dark:text-slate-400">Bahan / Komponen</span>
              <select
                value={row.sku}
                onChange={(event) => {
                  const chosen = products.find((p) => p.sku === event.target.value);
                  updateRow(index, { sku: event.target.value, ...(chosen ? { unit: chosen.unit } : {}) });
                }}
                required
                className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="">Pilih komponen</option>
                {products.map((product) => (
                  <option key={product.sku} value={product.sku}>
                    {product.sku} · {product.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs sm:col-span-2">
              <span className="text-slate-500 dark:text-slate-400">Jumlah</span>
              <input
                type="number"
                min="0.001"
                step="any"
                required
                value={row.qty}
                onChange={(event) => updateRow(index, { qty: event.target.value })}
                className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
              />
            </label>
            <label className="text-xs sm:col-span-2">
              <span className="text-slate-500 dark:text-slate-400">Scrap (bp)</span>
              <input
                type="number"
                min={0}
                step="1"
                value={row.scrapBp}
                onChange={(event) => updateRow(index, { scrapBp: event.target.value })}
                className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
              />
            </label>
            <label className="text-xs sm:col-span-2">
              <span className="text-slate-500 dark:text-slate-400">Satuan</span>
              <input
                value={row.unit}
                onChange={(event) => updateRow(index, { unit: event.target.value })}
                className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </label>
            <div className="flex items-end justify-end sm:col-span-1">
              <button
                type="button"
                aria-label={`Hapus komponen ${index + 1}`}
                disabled={rows.length <= 1}
                onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== index))}
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:border-slate-700"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
