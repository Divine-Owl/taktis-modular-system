import type { PartyMergePort } from '../../../core/ports/party-merge';

/**
 * Core calls this inside the merge transaction. Orders keep their totals and
 * lines; only the customer reference moves. A second run changes nothing.
 */
export const salesPartyMergePort: PartyMergePort = {
  repoint(fromPartyId, toPartyId, tx) {
    const result = tx.sqlite
      .prepare('UPDATE sales_orders SET party_id = ? WHERE party_id = ?')
      .run(toPartyId, fromPartyId);
    return result.changes;
  },
};
