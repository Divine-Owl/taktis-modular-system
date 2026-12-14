'use client';

import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';

export interface ReceiptSupplierOption {
  id: string;
  name: string;
}

export interface ReceiptLocationOption {
  id: string;
  name: string;
}

export interface ReceiptPrefixBinding {
  prefix: string;
  partyId: string;
}

export interface ReceiptProductOption {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  packLabel: string | null;
  unitsPerPack: number;
  hppIdr: number;
}

interface DraftLine {
  key: string;
  skuOrBarcode: string;
  productId: string | null;
  isNew: boolean;
  newName: string;
  newUnit: string;
  newPriceIdr: string;
  packLabel: string;
  unitsPerPack: string;
  packs: string;
  looseUnits: string;
  costPerUnit: string;
  suggestions: Array<{ id: string; sku: string; name: string }>;
}

function makeLine(index: number): DraftLine {
  return {
    key: `line-${index}-${Date.now()}`,
    skuOrBarcode: '',
    productId: null,
    isNew: false,
    newName: '',
    newUnit: 'pcs',
    newPriceIdr: '0',
    packLabel: 'dus',
    unitsPerPack: '1',
    packs: '0',
    looseUnits: '1',
    costPerUnit: '0',
    suggestions: [],
  };
}

export function ReceiptReceivingForm({
  suppliers,
  locations,
  prefixes,
  products,
}: {
  suppliers: ReceiptSupplierOption[];
  locations: ReceiptLocationOption[];
  prefixes: ReceiptPrefixBinding[];
  products: ReceiptProductOption[];
}) {
  const [supplierPartyId, setSupplierPartyId] = useState(suppliers[0]?.id ?? '');
  const [locationId, setLocationId] = useState(locations[0]?.id ?? '');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [bindPrefix, setBindPrefix] = useState('');
  const [newSupplierName, setNewSupplierName] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([makeLine(0)]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const sortedPrefixes = useMemo(
    () => [...prefixes].sort((a, b) => b.prefix.length - a.prefix.length),
    [prefixes],
  );

  function matchPrefix(sku: string) {
    const upper = sku.trim().toUpperCase();
    return sortedPrefixes.find((p) => upper.startsWith(p.prefix.toUpperCase()));
  }

  function handleSkuChange(index: number, value: string) {
    const trimmed = value.trim();
    const matchedProduct = products.find(
      (p) => p.sku.toLowerCase() === trimmed.toLowerCase() || (p.barcode && p.barcode === trimmed),
    );
    const prefixMatch = matchPrefix(trimmed);
    if (prefixMatch && !newSupplierName) {
      setSupplierPartyId(prefixMatch.partyId);
    }

    setLines((prev) =>
      prev.map((line, idx) => {
        if (idx !== index) return line;
        if (matchedProduct) {
          return {
            ...line,
            skuOrBarcode: value,
            productId: matchedProduct.id,
            isNew: false,
            packLabel: matchedProduct.packLabel ?? 'dus',
            unitsPerPack: String(matchedProduct.unitsPerPack || 1),
            costPerUnit: String(matchedProduct.hppIdr),
            suggestions: [],
          };
        }
        return {
          ...line,
          skuOrBarcode: value,
          productId: null,
          isNew: trimmed.length >= 2,
        };
      }),
    );
  }

  async function fetchSuggestions(index: number, query: string) {
    if (query.trim().length < 2) return;
    const params = new URLSearchParams({ q: query });
    if (supplierPartyId) params.set('supplierId', supplierPartyId);
    const res = await fetch(`/api/catalog/suggestions?${params.toString()}`);
    if (!res.ok) return;
    const data = (await res.json()) as { existingMatches?: Array<{ id: string; sku: string; name: string }> };
    setLines((prev) =>
      prev.map((line, idx) => (idx === index ? { ...line, suggestions: data.existingMatches ?? [] } : line)),
    );
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setOkMsg(null);

    const payloadLines = lines.map((line) => {
      const packs = Math.max(0, Number(line.packs) || 0);
      const unitsPerPack = Math.max(1, Number(line.unitsPerPack) || 1);
      const looseUnits = Math.max(0, Number(line.looseUnits) || 0);
      const costPerUnit = Math.max(0, Number(line.costPerUnit) || 0);
      if (line.productId) {
        return { productId: line.productId, packs, unitsPerPack, looseUnits, costPerUnit };
      }
      return {
        sku: line.skuOrBarcode.trim(),
        newProduct: {
          sku: line.skuOrBarcode.trim(),
          name: line.newName.trim() || line.skuOrBarcode.trim(),
          unit: line.newUnit.trim() || 'pcs',
          hppIdr: costPerUnit,
          priceIdr: Math.max(0, Number(line.newPriceIdr) || costPerUnit),
          packLabel: line.packLabel.trim() || null,
          unitsPerPack,
        },
        packs,
        unitsPerPack,
        looseUnits,
        costPerUnit,
      };
    });

    const body: Record<string, unknown> = {
      locationId,
      reference,
      note: note || null,
      lines: payloadLines,
    };

    if (newSupplierName.trim() && bindPrefix.trim()) {
      body.bindPrefix = {
        prefix: bindPrefix.trim().toUpperCase(),
        newSupplier: { name: newSupplierName.trim() },
      };
    } else {
      body.supplierPartyId = supplierPartyId;
      if (bindPrefix.trim() && supplierPartyId) {
        body.bindPrefix = { prefix: bindPrefix.trim().toUpperCase(), partyId: supplierPartyId };
      }
    }

    const res = await fetch('/api/warehouse/receipts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as { movements?: number; error?: { message?: string } } | null;
    if (!res.ok) {
      setError(data?.error?.message ?? 'Penerimaan gagal disimpan.');
      setBusy(false);
      return;
    }

    setOkMsg(`${data?.movements ?? payloadLines.length} baris penerimaan berhasil dicatat.`);
    setReference('');
    setNote('');
    setLines([makeLine(0)]);
    setBusy(false);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0d1c2b]">
      {error ? <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      {okMsg ? <p className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{okMsg}</p> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-sm">
          <span className="text-slate-600 dark:text-slate-300">Supplier</span>
          <select
            value={supplierPartyId}
            onChange={(e) => setSupplierPartyId(e.target.value)}
            disabled={newSupplierName.trim() !== ''}
            className="min-h-[44px] w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Pilih supplier</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600 dark:text-slate-300">Lokasi</span>
          <select
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
            required
            className="min-h-[44px] w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600 dark:text-slate-300">Nomor Referensi</span>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            required
            placeholder="PO-2026-001"
            className="min-h-[44px] w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-slate-600 dark:text-slate-300">Catatan</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-[44px] w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
        </label>
      </div>

      <details className="rounded border border-slate-200 p-3 text-xs dark:border-slate-700">
        <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
          Ikat Prefix SKU atau Tambah Supplier Baru (opsional)
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-slate-600 dark:text-slate-300">Prefix SKU (mis. SUP-)</span>
            <input
              value={bindPrefix}
              onChange={(e) => setBindPrefix(e.target.value)}
              placeholder="SUP-"
              className="min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </label>
          <label className="space-y-1">
            <span className="text-slate-600 dark:text-slate-300">Nama Supplier Baru (kosongkan jika pakai pilihan di atas)</span>
            <input
              value={newSupplierName}
              onChange={(e) => setNewSupplierName(e.target.value)}
              placeholder="PT Pemasok Baru"
              className="min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </label>
        </div>
      </details>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">Barang Diterima (Scan Barcode / SKU)</span>
          <button
            type="button"
            onClick={() => setLines((prev) => [...prev, makeLine(prev.length)])}
            className="inline-flex min-h-[36px] items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
          >
            <Plus className="h-3.5 w-3.5" />
            Tambah baris
          </button>
        </div>

        {lines.map((line, index) => (
          <div key={line.key} className="space-y-2 rounded border border-slate-200 p-3 dark:border-slate-700">
            <div className="grid gap-2 sm:grid-cols-12">
              <label className="text-xs sm:col-span-4">
                <span className="text-slate-500 dark:text-slate-400">SKU / Barcode</span>
                <input
                  value={line.skuOrBarcode}
                  onChange={(e) => handleSkuChange(index, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault();
                  }}
                  required
                  placeholder="Scan atau ketik SKU"
                  className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-sm dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="text-xs sm:col-span-2">
                <span className="text-slate-500 dark:text-slate-400">Kemasan ({line.packLabel})</span>
                <input
                  type="number"
                  min={0}
                  value={line.packs}
                  onChange={(e) =>
                    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, packs: e.target.value } : l)))
                  }
                  className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="text-xs sm:col-span-1">
                <span className="text-slate-500 dark:text-slate-400">Isi/Pack</span>
                <input
                  type="number"
                  min={1}
                  value={line.unitsPerPack}
                  onChange={(e) =>
                    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, unitsPerPack: e.target.value } : l)))
                  }
                  className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="text-xs sm:col-span-2">
                <span className="text-slate-500 dark:text-slate-400">Eceran</span>
                <input
                  type="number"
                  min={0}
                  value={line.looseUnits}
                  onChange={(e) =>
                    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, looseUnits: e.target.value } : l)))
                  }
                  className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <label className="text-xs sm:col-span-2">
                <span className="text-slate-500 dark:text-slate-400">Biaya/Unit (Rp)</span>
                <input
                  type="number"
                  min={0}
                  value={line.costPerUnit}
                  onChange={(e) =>
                    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, costPerUnit: e.target.value } : l)))
                  }
                  className="mt-1 min-h-[40px] w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                />
              </label>
              <div className="flex items-end justify-end sm:col-span-1">
                <button
                  type="button"
                  aria-label={`Hapus baris ${index + 1}`}
                  disabled={lines.length <= 1}
                  onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== index))}
                  className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:border-slate-700"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {line.isNew ? (
              <div className="grid gap-2 rounded bg-slate-50 p-2.5 text-xs sm:grid-cols-4 dark:bg-slate-900/60">
                <label className="sm:col-span-2">
                  <span className="font-medium text-[#1C737F]">Produk baru: Nama produk</span>
                  <input
                    value={line.newName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setLines((prev) => prev.map((l, i) => (i === index ? { ...l, newName: val } : l)));
                      void fetchSuggestions(index, val);
                    }}
                    required
                    placeholder="Nama produk baru"
                    className="mt-1 min-h-[38px] w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
                <label>
                  <span className="text-slate-500 dark:text-slate-400">Satuan</span>
                  <input
                    value={line.newUnit}
                    onChange={(e) =>
                      setLines((prev) => prev.map((l, i) => (i === index ? { ...l, newUnit: e.target.value } : l)))
                    }
                    className="mt-1 min-h-[38px] w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
                <label>
                  <span className="text-slate-500 dark:text-slate-400">Harga Jual (Rp)</span>
                  <input
                    type="number"
                    min={0}
                    value={line.newPriceIdr}
                    onChange={(e) =>
                      setLines((prev) => prev.map((l, i) => (i === index ? { ...l, newPriceIdr: e.target.value } : l)))
                    }
                    className="mt-1 min-h-[38px] w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm tabular-nums dark:border-slate-700 dark:bg-slate-900"
                  />
                </label>
                {line.suggestions.length > 0 ? (
                  <p className="text-amber-700 sm:col-span-4 dark:text-amber-400">
                    Mirip produk yang ada:{' '}
                    {line.suggestions.map((s) => `${s.sku} (${s.name})`).join(', ')}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>

      <button
        type="submit"
        disabled={busy}
        className="min-h-[44px] rounded-md bg-[#1C737F] px-4 py-2 text-sm font-medium text-white hover:bg-[#155c66] disabled:opacity-50"
      >
        {busy ? 'Menyimpan...' : 'Simpan penerimaan'}
      </button>
    </form>
  );
}
