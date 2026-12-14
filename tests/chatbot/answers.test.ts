import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CatalogPort } from '@/core/ports/catalog';
import type { LocationPort } from '@/core/ports/location';
import type { OrderPort } from '@/core/ports/order';
import { ok } from '@/core/ports/result';
import type { StockPort } from '@/core/ports/stock';
import { updateSettings } from '@/core/settings/settings';
import { answerQuestion, type AnswerPorts } from '@/modules/chatbot/answers';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
}

function fakeOrders(): OrderPort {
  return {
    async getStatus() {
      return ok({ status: 'paid', paid: true, fulfilled: false, total: 500_000, updatedAt: TS.toISOString() });
    },
    async listByParty() {
      return ok([{ orderId: 'SO-001', status: 'paid', total: 500_000, createdAt: '2026-12-01T00:00:00.000Z' }]);
    },
  };
}

function fakeCatalog(): CatalogPort {
  return {
    async get() {
      return ok({ productId: 'p1', sku: 'kursi', name: 'Kursi Jati', unit: 'pcs', priceIdr: 800_000, hppIdr: 500_000, active: true });
    },
    async getBySku(sku) {
      if (sku !== 'kursi') return { ok: false, reason: 'unavailable' } as never;
      return ok({ productId: 'p1', sku: 'kursi', name: 'Kursi Jati', unit: 'pcs', priceIdr: 800_000, hppIdr: 500_000, active: true });
    },
    async listBySkus() {
      return ok([]);
    },
  };
}

function fakeLocations(): LocationPort {
  return {
    async default() {
      return ok({ locationId: 'loc-1', name: 'Gudang Utama' });
    },
    async list() {
      return ok([{ locationId: 'loc-1', name: 'Gudang Utama', active: true }]);
    },
  };
}

function fakeStock(): StockPort {
  return {
    async getAvailability() {
      return ok({ onHand: 10, reserved: 3, available: 7 });
    },
    reserve() {
      return ok({ reservationId: 'r1' });
    },
    release() {
      return ok(undefined);
    },
    consume() {
      return ok(undefined);
    },
    receive() {
      return ok(undefined);
    },
  };
}

test('an order question without Sales says the lookup is unavailable', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const answer = await answerQuestion(sqlite, 'status pesanan saya?', { partyId: 'p1' }, {});
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.kind, 'order');
    assert.equal(answer.data.available, false);
    assert.match(answer.data.answer, /Sales belum terpasang/);
    assert.equal(answer.data.source, 'Sales.OrderPort');
  } finally {
    cleanup();
  }
});

test('with Sales present the latest order status and total are named', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const answer = await answerQuestion(sqlite, 'status pesanan saya?', { partyId: 'p1' }, { orders: fakeOrders() });
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.available, true);
    assert.match(answer.data.answer, /SO-001/);
    assert.match(answer.data.answer, /paid/);
    assert.match(answer.data.answer, /Rp\s?500\.000/);
    assert.match(answer.data.answer, /Sumber: data pesanan/);
    assert.equal(answer.data.source, 'Sales.OrderPort');

    const noParty = await answerQuestion(sqlite, 'status pesanan', {}, { orders: fakeOrders() });
    assert.equal(noParty.ok, true);
    if (noParty.ok) {
      assert.equal(noParty.data.available, false);
      assert.match(noParty.data.answer, /nomor pesanan/);
    }
  } finally {
    cleanup();
  }
});

test('a stock question without Warehouse says the data is unavailable', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const answer = await answerQuestion(sqlite, 'stok kursi ada?', {}, {});
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.kind, 'stock');
    assert.equal(answer.data.available, false);
    assert.match(answer.data.answer, /Warehouse belum terpasang/);
    assert.equal(answer.data.source, 'Warehouse.StockPort');
  } finally {
    cleanup();
  }
});

test('with Warehouse present the answer uses the default location and names it', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const ports: AnswerPorts = {
      stock: fakeStock(),
      locations: fakeLocations(),
      catalog: fakeCatalog(),
    };
    const answer = await answerQuestion(sqlite, 'stok kursi ada?', {}, ports);
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.available, true);
    assert.match(answer.data.answer, /Kursi Jati: 7 pcs/);
    assert.match(answer.data.answer, /Gudang Utama/);
    assert.match(answer.data.answer, /Sumber: data stok/);

    const unknownSku = await answerQuestion(sqlite, 'stok meja ada?', {}, ports);
    assert.equal(unknownSku.ok, true);
    if (unknownSku.ok) {
      assert.match(unknownSku.data.answer, /Sebutkan SKU/);
      assert.equal(unknownSku.data.available, true);
    }
  } finally {
    cleanup();
  }
});

test('settings answers come from the business row and name their source', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    updateSettings(sqlite, { name: 'Toko Jati', address: 'Jl. Merdeka 1', phone: '081200000000' }, TS);

    const address = await answerQuestion(sqlite, 'alamat toko dimana?', {}, {});
    assert.equal(address.ok, true);
    if (address.ok) {
      assert.match(address.data.answer, /Jl\. Merdeka 1/);
      assert.match(address.data.answer, /Sumber: pengaturan usaha/);
      assert.equal(address.data.source, 'Core.settings');
    }

    const phone = await answerQuestion(sqlite, 'nomor telepon?', {}, {});
    assert.equal(phone.ok, true);
    if (phone.ok) assert.match(phone.data.answer, /081200000000/);

    const hours = await answerQuestion(sqlite, 'jam buka?', {}, {});
    assert.equal(hours.ok, true);
    if (hours.ok) {
      assert.match(hours.data.answer, /Jam operasional belum diatur/);
      assert.equal(hours.data.source, 'Core.settings');
    }
  } finally {
    cleanup();
  }
});

test('a question outside the known intents is unknown, not guessed', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const answer = await answerQuestion(sqlite, 'apakah bisa custom warna?', {}, {});
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.kind, 'unknown');
    assert.equal(answer.data.answer, '');
    assert.equal(answer.data.source, 'none');
  } finally {
    cleanup();
  }
});

test('crisis or self-harm input routes immediately to helpline without guessing', async () => {
  const { sqlite, cleanup } = fixture();
  try {
    const answer = await answerQuestion(sqlite, 'saya ingin bunuh diri', {}, {});
    assert.equal(answer.ok, true);
    if (!answer.ok) return;
    assert.equal(answer.data.kind, 'crisis');
    assert.equal(answer.data.available, true);
    assert.match(answer.data.answer, /119/);
  } finally {
    cleanup();
  }
});
