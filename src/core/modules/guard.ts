import { notFound } from 'next/navigation';
import { NextResponse } from 'next/server';
import type { ModuleId } from '../manifest/types';
import { isModuleEnabled } from './registry';

export function requireModulePage(moduleId: ModuleId): void {
  if (!isModuleEnabled(moduleId)) {
    notFound();
  }
}

export function requireModuleApi(moduleId: ModuleId): NextResponse | null {
  if (!isModuleEnabled(moduleId)) {
    return NextResponse.json({ error: 'Module not enabled' }, { status: 404 });
  }
  return null;
}
