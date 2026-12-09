import { NextResponse } from 'next/server';
import { checkCsrf } from '@/core/auth/csrf';
import { currentUser } from '@/core/auth/request';
import { requirePermission } from '@/core/auth/permissions';
import { writeGuard } from '@/core/license/guard';
import { withTx } from '@/core/db/tx';
import { getDatabase } from '@/core/db/runtime';
import { ALLOWED_MIME, DEFAULT_MAX_BYTES, storeFile } from '@/core/files/files';

export async function POST(request: Request): Promise<NextResponse> {
  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }
  const user = currentUser(request);
  if (!user) {
    return NextResponse.json({ error: { code: 'forbidden', message: 'login required' } }, { status: 403 });
  }
  const guard = requirePermission(user.role, 'files.write');
  if (!guard.ok) {
    return NextResponse.json({ error: { code: guard.code, message: guard.message } }, { status: guard.status });
  }
  const writable = writeGuard();
  if (!writable.ok) {
    return NextResponse.json({ error: { code: writable.code, message: writable.message } }, { status: writable.status });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: { code: 'invalid_request', message: 'file is required' } }, { status: 400 });
  }
  if (!ALLOWED_MIME.has(file.type)) {
    return NextResponse.json({ error: { code: 'unsupported_type', message: file.type } }, { status: 415 });
  }
  if (file.size > DEFAULT_MAX_BYTES) {
    return NextResponse.json({ error: { code: 'too_large', message: `${file.size} bytes` } }, { status: 413 });
  }

  const moduleId = String(form?.get('moduleId') ?? 'core');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sqlite = getDatabase();
  const stored = withTx(sqlite, (tx) =>
    storeFile(tx, { moduleId, filename: file.name, mimeType: file.type, bytes }),
  );

  return NextResponse.json({ fileId: stored.fileId, checksum: stored.checksum, size: stored.size }, { status: 201 });
}
