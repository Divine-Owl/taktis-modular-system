'use client';

import Link from 'next/link';
import { useState } from 'react';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (response.ok) {
      window.location.href = '/';
      return;
    }
    const payload = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    setError(payload?.error?.code === 'locked' ? 'Akun terkunci sementara.' : 'Email atau kata sandi salah.');
    setBusy(false);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center p-6">
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-[#0d1c2b]">
        <div className="mb-6 flex items-center gap-2">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-[#1C737F] text-sm font-bold text-white">
            T
          </span>
          <h1 className="text-xl font-semibold text-[#0C2C49] dark:text-white">Masuk ke TAKTIS</h1>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
            Email
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </label>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
            Kata sandi
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy}
            className="min-h-[44px] w-full rounded-md bg-[#1C737F] px-3 py-2 text-sm font-medium text-white hover:bg-[#155c66] disabled:opacity-50"
          >
            {busy ? 'Memeriksa...' : 'Masuk'}
          </button>
        </form>
      </div>
      <footer className="mt-6 flex flex-wrap justify-center gap-4 text-xs text-slate-500 dark:text-slate-400">
        <Link href="/legal/privacy" className="hover:text-[#1C737F]">
          Privasi
        </Link>
        <Link href="/legal/terms" className="hover:text-[#1C737F]">
          Ketentuan
        </Link>
        <Link href="/legal/data-deletion" className="hover:text-[#1C737F]">
          Hapus Data
        </Link>
      </footer>
    </main>
  );
}
