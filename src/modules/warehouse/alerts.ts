import { findProductById } from '../../core/catalog/catalog';
import { alertKey, rearmAlert } from '../../core/notifications/notifications';
import type { NotificationPort } from '../../core/ports/notification';
import { getLevel } from './ledger';
import { DEFAULT_MIN_STOCK, type LevelChange, type LevelChangeHook } from './schema';

export function stockAlertKey(locationId: string, productId: string): string {
  return alertKey({ condition: 'stock_low', conditionKey: `${locationId}:${productId}` });
}

/**
 * WH-05: edge-triggered low stock. Fires only when available (on hand minus
 * reserved) crosses from at or above the threshold to below it. A restock back
 * to the threshold re-arms the alert. Delivery goes through NotificationPort.
 */
export function createStockAlertHook(port: NotificationPort): LevelChangeHook {
  return (tx, change, now) => {
    const level = getLevel(tx.sqlite, change.locationId, change.productId);
    const threshold = level?.min_stock ?? DEFAULT_MIN_STOCK;
    const reserved = level?.reserved ?? 0;
    const before = change.before - reserved;
    const after = change.after - reserved;

    if (after >= threshold) {
      rearmAlert(tx.sqlite, stockAlertKey(change.locationId, change.productId));
      return;
    }
    if (before < threshold) return;

    const product = findProductById(tx.sqlite, change.productId);
    port.alert(
      {
        condition: 'stock_low',
        conditionKey: `${change.locationId}:${change.productId}`,
        title: `Stok rendah: ${product?.name ?? change.productId}`,
        body: `Tersedia ${after}, ambang ${threshold}. SKU ${product?.sku ?? '-'}.`,
      },
      tx,
    );
    void now;
  };
}

/** Available stock crossing check without a port, for reports and tests. */
export function isLowStock(sqlite: Parameters<typeof getLevel>[0], locationId: string, productId: string): boolean {
  const level = getLevel(sqlite, locationId, productId);
  if (!level) return false;
  return level.on_hand - level.reserved < level.min_stock;
}
