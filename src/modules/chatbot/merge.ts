import type { PartyMergePort } from '../../core/ports/party-merge';

/** CB-09: a Core merge repoints conversations onto the winning party. */
export const chatbotPartyMergePort: PartyMergePort = {
  repoint(fromPartyId, toPartyId, tx) {
    return tx.sqlite
      .prepare('UPDATE bot_conversations SET party_id = ?, updated_at = ? WHERE party_id = ?')
      .run(toPartyId, new Date().toISOString(), fromPartyId).changes;
  },
};
