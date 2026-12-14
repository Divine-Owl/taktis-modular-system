import assert from 'node:assert/strict';
import test from 'node:test';
import { requireModuleApi, requireModulePage } from '../../src/core/modules/guard';
import { GET as getWarehouseStock } from '../../src/app/api/warehouse/stock/route';
import { GET as getSalesSummary } from '../../src/app/api/sales/summary/route';

function withModulesEnv(value: string | undefined, fn: () => void | Promise<void>): Promise<void> | void {
  const prev = process.env.TAKTIS_MODULES;
  if (value === undefined) {
    delete process.env.TAKTIS_MODULES;
  } else {
    process.env.TAKTIS_MODULES = value;
  }
  const restore = () => {
    if (prev === undefined) {
      delete process.env.TAKTIS_MODULES;
    } else {
      process.env.TAKTIS_MODULES = prev;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return;
  } catch (err) {
    restore();
    throw err;
  }
}

test('requireModuleApi returns 404 JSON when module is disabled and null when enabled', async () => {
  await withModulesEnv('chatbot,sales', async () => {
    const blocked = requireModuleApi('warehouse');
    assert.ok(blocked, 'expected NextResponse for disabled module');
    assert.equal(blocked.status, 404);
    const body = await blocked.json();
    assert.deepEqual(body, { error: 'Module not enabled' });

    const allowed = requireModuleApi('sales');
    assert.equal(allowed, null);
  });
});

test('requireModulePage throws Next notFound when module is disabled and returns normally when enabled', () => {
  withModulesEnv('chatbot,sales', () => {
    assert.throws(
      () => requireModulePage('warehouse'),
      (err: unknown) => {
        if (!err || typeof err !== 'object') return false;
        const digest = (err as { digest?: string }).digest ?? '';
        const message = (err as { message?: string }).message ?? '';
        return digest.includes('NEXT_NOT_FOUND') || digest.includes('404') || message.includes('NEXT_NOT_FOUND') || message.includes('404');
      },
    );

    assert.doesNotThrow(() => requireModulePage('chatbot'));
  });
});

test('API routes return 404 before auth/db when their module is disabled', async () => {
  await withModulesEnv('chatbot', async () => {
    const warehouseRes = await getWarehouseStock(new Request('http://localhost/api/warehouse/stock'));
    assert.equal(warehouseRes.status, 404);
    assert.deepEqual(await warehouseRes.json(), { error: 'Module not enabled' });

    const salesRes = await getSalesSummary(new Request('http://localhost/api/sales/summary'));
    assert.equal(salesRes.status, 404);
    assert.deepEqual(await salesRes.json(), { error: 'Module not enabled' });
  });
});
