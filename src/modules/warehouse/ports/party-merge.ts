import type { PartyMergePort } from '../../../core/ports/party-merge';

/**
 * Core calls this during a party merge inside the merge transaction. Only this
 * module's rows change. The first run moves the receipts, a second run matches
 * nothing and returns 0.
 */
export const warehousePartyMergePort: PartyMergePort = {
  repoint(fromPartyId, toPartyId, tx) {
    const result = tx.sqlite
      .prepare('UPDATE wh_stock_receipts SET supplier_party_id = ? WHERE supplier_party_id = ?')
      .run(toPartyId, fromPartyId);
    return result.changes;
  },
};
