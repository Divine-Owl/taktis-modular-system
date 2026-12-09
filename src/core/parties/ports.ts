import type Database from 'better-sqlite3';
import type { CatalogPort, CatalogProduct } from '../ports/catalog';
import { fail, ok } from '../ports/result';
import type { Party, PartyPort, PartyType } from '../ports/party';
import type { Tx } from '../ports/tx';
import type { ProductRow } from '../db/schema/core';
import { findProductBySku, listProducts } from '../catalog/catalog';
import { createParty, findPartyByEmail, findPartyByPhone, tagsOf } from './parties';
import { normalizePhone, normalizePhoneOrThrow } from './phone';

function toCatalogProduct(row: ProductRow): CatalogProduct {
  return {
    productId: row.id,
    sku: row.sku,
    name: row.name,
    unit: row.unit,
    priceIdr: row.price_idr,
    hppIdr: row.hpp_idr,
    active: row.active === 1,
  };
}

export function createCatalogPort(sqlite: Database.Database): CatalogPort {
  return {
    async get(productId) {
      const row = sqlite.prepare('SELECT * FROM core_products WHERE id = ?').get(productId) as ProductRow | undefined;
      if (!row) return fail('unavailable', `product ${productId} not found`);
      return ok(toCatalogProduct(row));
    },
    async getBySku(sku) {
      const row = findProductBySku(sqlite, sku);
      if (!row) return fail('unavailable', `sku ${sku} not found`);
      return ok(toCatalogProduct(row));
    },
    async listBySkus(skus) {
      if (skus.length === 0) return ok([]);
      const placeholders = skus.map(() => '?').join(',');
      const rows = sqlite
        .prepare(`SELECT * FROM core_products WHERE sku IN (${placeholders}) ORDER BY sku`)
        .all(...skus) as ProductRow[];
      return ok(rows.map(toCatalogProduct));
    },
  };
}

function toParty(row: { id: string; name: string; phone: string | null; email: string | null; type: PartyType; tags: string; do_not_contact: number }): Party {
  return {
    partyId: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    type: row.type,
    tags: tagsOf({ tags: row.tags } as never),
    doNotContact: row.do_not_contact === 1,
  };
}

export function createPartyPort(sqlite: Database.Database): PartyPort {
  return {
    async resolve(input) {
      if (input.phone) {
        const byPhone = findPartyByPhone(sqlite, input.phone);
        if (byPhone) return ok(toParty(byPhone));
      }
      if (input.email) {
        const byEmail = findPartyByEmail(sqlite, input.email);
        if (byEmail) return ok(toParty(byEmail));
      }
      return ok(null);
    },
    async create(input, tx: Tx) {
      if (tx.depth > 0 && tx.sqlite !== sqlite) {
        return fail('unavailable', 'tx belongs to another connection');
      }
      try {
        const result = createParty(tx.sqlite, {
          name: input.name,
          phone: input.phone ?? null,
          email: input.email ?? null,
          type: input.type,
        });
        return ok(toParty(result.party));
      } catch (error) {
        return fail('conflict', error instanceof Error ? error.message : 'party create failed');
      }
    },
    normalizePhone(raw) {
      return normalizePhoneOrThrow(raw);
    },
  };
}

export function productCount(sqlite: Database.Database): number {
  return listProducts(sqlite, 1_000_000).length;
}
