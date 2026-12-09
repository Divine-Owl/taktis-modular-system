import { NextResponse } from 'next/server';
import { requirePermission } from '@/core/auth/permissions';
import { currentUser } from '@/core/auth/request';
import { getDatabase } from '@/core/db/runtime';
import { readStoredFile, verifyAccess } from '@/core/files/files';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;

  const signed = new URL(request.url);
  const expires = Number(signed.searchParams.get('expires') ?? '');
  const signature = signed.searchParams.get('sig') ?? '';
  const signatureValid = signature !== '' && verifyAccess(id, expires, signature);

  if (!signatureValid) {
    const user = currentUser(request);
    if (!user) {
      return NextResponse.json({ error: { code: 'forbidden', message: 'login required' } }, { status: 403 });
    }
    const guard = requirePermission(user.role, 'files.read');
    if (!guard.ok) {
      return NextResponse.json({ error: { code: guard.code, message: guard.message } }, { status: guard.status });
    }
  }

  const file = readStoredFile(getDatabase(), id);
  if (!file) {
    return NextResponse.json({ error: { code: 'not_found', message: 'file not found' } }, { status: 404 });
  }

  return new NextResponse(Buffer.from(file.bytes), {
    status: 200,
    headers: {
      'content-type': file.mimeType,
      'content-length': String(file.bytes.byteLength),
      'content-disposition': `inline; filename="${file.filename.replace(/"/g, '')}"`,
      'x-checksum-sha256': file.checksum,
    },
  });
}
