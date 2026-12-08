'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Boxes,
  Camera,
  Factory,
  LayoutGrid,
  MessageCircle,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { NavItem } from '@/core/modules/types';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  boxes: Boxes,
  factory: Factory,
  'trending-up': TrendingUp,
  camera: Camera,
  users: Users,
  'message-circle': MessageCircle,
};

interface CrystalShellProps {
  navItems: NavItem[];
  enabledCount: number;
  children: React.ReactNode;
}

export function CrystalShell({ navItems, enabledCount, children }: CrystalShellProps) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen flex flex-col">
      <header className="glass-nav sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#0C2C49] text-white flex items-center justify-center font-bold text-sm tracking-tight shadow-sm">
              TK
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-base sm:text-lg text-[#0C2C49] leading-none">
                  TAKTIS
                </span>
                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#E6F3F4] text-[#1C737F] border border-[#1C737F]/20">
                  {enabledCount} Active Modules
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 hidden sm:block">
                03 Web, API &amp; TAKTIS Core
              </p>
            </div>
          </Link>

          <nav className="flex items-center gap-1 bg-slate-100/80 p-1 rounded-full border border-slate-200/80 overflow-x-auto max-w-full">
            <Link
              href="/"
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium transition whitespace-nowrap ${
                pathname === '/'
                  ? 'bg-[#0C2C49] text-white'
                  : 'text-slate-600 hover:bg-[#E6F3F4] hover:text-[#0C2C49]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Overview</span>
            </Link>

            {navItems.map((item) => {
              const Icon = ICON_MAP[item.icon] ?? Boxes;
              const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs sm:text-sm font-medium transition whitespace-nowrap ${
                    isActive
                      ? 'bg-[#0C2C49] text-white'
                      : 'text-slate-600 hover:bg-[#E6F3F4] hover:text-[#0C2C49]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {children}
      </main>
    </div>
  );
}
