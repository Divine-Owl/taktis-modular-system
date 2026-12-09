'use client';

import { useState } from 'react';

export function BarcodeScan({ barcodes }: { barcodes: Record<string, string> }) {
  const [value, setValue] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  function submit(raw: string) {
    const code = raw.trim();
    setValue(code);
    if (code === '') return;
    const rowId = barcodes[code];
    if (!rowId) {
      setMessage(`Barcode tidak dikenal: ${code}`);
      return;
    }
    setMessage(null);
    const row = document.getElementById(rowId);
    if (row) {
      row.scrollIntoView({ block: 'center' });
      row.focus();
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit(value);
        setValue('');
      }}
      className="flex flex-wrap items-center gap-3"
    >
      <input
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit(value);
            setValue('');
          }
        }}
        placeholder="Scan barcode"
        aria-label="Scan barcode"
        className="w-64 rounded border border-slate-300 px-3 py-2 font-mono text-sm"
      />
      <button type="submit" className="rounded bg-slate-900 px-3 py-2 text-sm text-white">
        Cari
      </button>
      {message ? <span className="text-sm text-red-600">{message}</span> : null}
    </form>
  );
}
