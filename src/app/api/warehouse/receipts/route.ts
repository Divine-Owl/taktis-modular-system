import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkCsrf } from '@/core/auth/csrf';
import { currentUser } from '@/core/auth/request';
import { writeGuard } from '@/core/license/guard';
import { requireModuleApi } from '@/core/modules/guard';
import { getDatabase } from '@/core/db/runtime';
import { createOutboxNotificationPort } from '@/core/notifications/staff-master-data-alert';
import { warehouseAccess } from '@/modules/warehouse/access';
import { createAtomicReceipt } from '@/modules/warehouse/receipts';

export const dynamic = 'force-dynamic';

const newProductSchema = z.object({
  sku: z.string().trim().min(1),
  name: z.string().trim().min(1),
  unit: z.string().optional(),
  category: z.string().nullable().optional(),
  hppIdr: z.number().int().nonnegative().optional(),
  priceIdr: z.number().int().nonnegative().optional(),
  barcode: z.string().nullable().optional(),
  minQty: z.number().int().nonnegative().optional(),
  packLabel: z.string().nullable().optional(),
  unitsPerPack: z.number().int().min(1).optional(),
});

const receiptLineSchema = z.object({
  productId: z.string().optional(),
  sku: z.string().optional(),
  newProduct: newProductSchema.optional(),
  qty: z.number().int().positive().optional(),
  packs: z.number().int().nonnegative().optional(),
  unitsPerPack: z.number().int().min(1).optional(),
  looseUnits: z.number().int().nonnegative().optional(),
  costPerUnit: z.number().int().nonnegative().optional(),
  unitCost: z.number().int().nonnegative().optional(),
});

const atomicReceiptSchema = z.object({
  supplierPartyId: z.string().optional(),
  locationId: z.string().optional(),
  reference: z.string().trim().min(1, 'reference is required'),
  note: z.string().nullable().optional(),
  idempotencyKey: z.string().trim().min(1).optional(),
  bindPrefix: z
    .object({
      prefix: z.string().trim().min(1),
      partyId: z.string().optional(),
      newSupplier: z
        .object({
          name: z.string().trim().min(1),
          phone: z.string().nullable().optional(),
          email: z.string().nullable().optional(),
          address: z.string().nullable().optional(),
        })
        .optional(),
    })
    .optional(),
  newProducts: z.array(newProductSchema).optional(),
  lines: z.array(receiptLineSchema).min(1, 'receipt needs at least one line'),
});

export async function POST(request: Request): Promise<NextResponse> {
  const blocked = requireModuleApi('warehouse');
  if (blocked) return blocked;
  const csrf = checkCsrf(request);
  if (csrf) {
    return NextResponse.json({ error: { code: csrf.code, message: csrf.message } }, { status: csrf.status });
  }
  const user = currentUser(request);
  const access = warehouseAccess(user?.role ?? null);
  if (!access.ok || !user) {
    return NextResponse.json(
      { error: { code: access.ok ? 'forbidden' : access.code, message: access.ok ? 'login required' : access.message } },
      { status: 403 },
    );
  }

  const writable = writeGuard();
  if (!writable.ok) {
    return NextResponse.json({ error: { code: writable.code, message: writable.message } }, { status: writable.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: { code: 'bad_request', message: 'invalid JSON body' } }, { status: 400 });
  }

  const parsed = atomicReceiptSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'bad_request', message: parsed.error.issues[0]?.message ?? 'invalid input' } },
      { status: 400 },
    );
  }

  const sqlite = getDatabase();
  const result = createAtomicReceipt(sqlite, {
    ...parsed.data,
    idempotencyKey: parsed.data.idempotencyKey ?? randomUUID(),
    actor: user,
    notifications: createOutboxNotificationPort(sqlite),
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: { code: result.reason, message: result.message } },
      { status: result.reason === 'conflict' ? 409 : 400 },
    );
  }

  return NextResponse.json(result.data, { status: 201 });
}
