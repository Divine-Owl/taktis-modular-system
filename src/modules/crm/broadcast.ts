import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withTx } from '../../core/db/tx';
import { scheduleJob, type JobHandler } from '../../core/jobs/jobs';
import { hasAddon } from '../../core/license/license';
import { withinWindow } from '../../core/messaging/messaging';
import type { MessagingPort } from '../../core/ports/messaging';
import { fail, ok, type PortResult } from '../../core/ports/result';
import type { Stage } from './schema';

export const BROADCAST_ADDON = 'CM-10';
export const BROADCAST_KIND = 'broadcast.send';
const ALLOWED_FILTERS = ['stage', 'tag', 'limit'];

export interface BroadcastFilter {
  stage?: Stage;
  tag?: string;
  limit?: number;
}

export interface BroadcastRow {
  id: string;
  name: string;
  template: string;
  filter_json: string;
  status: 'queued' | 'running' | 'done' | 'cancelled';
  total: number;
  sent_count: number;
  skipped_count: number;
  failed_count: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface RecipientRow {
  id: string;
  broadcast_id: string;
  party_id: string;
  phone: string;
  status: 'pending' | 'sent' | 'skipped' | 'failed';
  reason: string | null;
  message_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateBroadcastInput {
  name: string;
  template: string;
  filter?: BroadcastFilter;
  actorUserId: string;
}

export interface BroadcastResult {
  broadcast: BroadcastRow;
  recipients: RecipientRow[];
}

export interface BroadcastRunResult {
  broadcast: BroadcastRow;
  sent: number;
  skipped: number;
  failed: number;
}

interface Candidate {
  party_id: string;
  name: string;
  phone: string;
  do_not_contact: number;
}

export function broadcastById(sqlite: Database.Database, broadcastId: string): BroadcastRow | null {
  return (sqlite.prepare('SELECT * FROM crm_broadcasts WHERE id = ?').get(broadcastId) as BroadcastRow | undefined) ?? null;
}

export function broadcastRecipients(sqlite: Database.Database, broadcastId: string): RecipientRow[] {
  return sqlite
    .prepare('SELECT * FROM crm_broadcast_recipients WHERE broadcast_id = ? ORDER BY created_at, party_id')
    .all(broadcastId) as RecipientRow[];
}

function validateFilter(filter: BroadcastFilter | undefined): PortResult<BroadcastFilter> {
  const value = filter ?? {};
  const unknown = Object.keys(value).filter((key) => !ALLOWED_FILTERS.includes(key));
  if (unknown.length > 0) return fail('conflict', `unknown filter field(s): ${unknown.join(', ')}`);
  if (value.stage && !['lead', 'contacted', 'customer', 'repeat', 'churned'].includes(value.stage)) {
    return fail('conflict', `unknown stage: ${value.stage}`);
  }
  if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit <= 0)) {
    return fail('conflict', 'limit must be a positive integer');
  }
  return ok(value);
}

function candidates(sqlite: Database.Database, filter: BroadcastFilter): Candidate[] {
  const clauses = ["party.phone IS NOT NULL", "TRIM(party.phone) <> ''", 'party.do_not_contact = 0'];
  const values: Array<string | number> = [];
  if (filter.stage) {
    clauses.push('p.stage = ?');
    values.push(filter.stage);
  }
  if (filter.tag) {
    clauses.push('EXISTS (SELECT 1 FROM json_each(party.tags) WHERE json_each.value = ?)');
    values.push(filter.tag);
  }
  const limit = filter.limit ?? 1000;
  return sqlite
    .prepare(
      `SELECT party.id AS party_id, party.name, party.phone, party.do_not_contact
       FROM crm_profiles p
       JOIN core_parties party ON party.id = p.party_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY p.updated_at DESC, party.id
       LIMIT ?`,
    )
    .all(...values, limit) as Candidate[];
}

/**
 * CM-10: a broadcast is a stored batch. The filter is fixed fields only and
 * do-not-contact parties are excluded at creation and checked again at send.
 * Recipients and one one-shot job are written in the same transaction.
 */
export function createBroadcast(
  sqlite: Database.Database,
  input: CreateBroadcastInput,
  now = new Date(),
): PortResult<BroadcastResult> {
  if (!hasAddon(BROADCAST_ADDON)) return fail('unavailable', 'broadcast add-on is not licensed');
  const name = input.name.trim();
  const template = input.template.trim();
  if (name === '') return fail('conflict', 'broadcast name is required');
  if (template === '') return fail('conflict', 'broadcast template is required');
  const filter = validateFilter(input.filter);
  if (!filter.ok) return filter as PortResult<never>;

  const list = candidates(sqlite, filter.data);
  if (list.length === 0) return fail('conflict', 'no contact matches the filter');

  const ts = now.toISOString();
  return withTx(sqlite, (tx) => {
    const broadcastId = randomUUID();
    tx.sqlite
      .prepare(
        `INSERT INTO crm_broadcasts
          (id, name, template, filter_json, status, total, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
      )
      .run(broadcastId, name, template, JSON.stringify(filter.data), list.length, input.actorUserId, ts, ts);

    for (const party of list) {
      tx.sqlite
        .prepare(
          `INSERT INTO crm_broadcast_recipients
            (id, broadcast_id, party_id, phone, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(randomUUID(), broadcastId, party.party_id, party.phone, ts, ts);
    }

    const job = scheduleJob(
      tx,
      {
        moduleId: 'crm',
        kind: BROADCAST_KIND,
        name: `crm.${BROADCAST_KIND}`,
        runAt: ts,
        payload: { broadcastId },
      },
      now,
    );
    if (!job.ok) return job as PortResult<never>;

    return ok({ broadcast: broadcastById(tx.sqlite, broadcastId) as BroadcastRow, recipients: broadcastRecipients(tx.sqlite, broadcastId) });
  });
}

/**
 * Sends every pending recipient once. A phone inside the 24-hour window gets a
 * free-form text; outside it gets the named template. One failed recipient is
 * recorded and the batch continues. The idempotency key is per broadcast and
 * party, so a replayed run does not send twice.
 */
export function runBroadcast(
  sqlite: Database.Database,
  deps: { messaging: MessagingPort },
  broadcastId: string,
  now = new Date(),
): PortResult<BroadcastRunResult> {
  if (!hasAddon(BROADCAST_ADDON)) return fail('unavailable', 'broadcast add-on is not licensed');
  const broadcast = broadcastById(sqlite, broadcastId);
  if (!broadcast) return fail('conflict', 'broadcast not found');
  if (broadcast.status === 'done') {
    return ok({ broadcast, sent: broadcast.sent_count, skipped: broadcast.skipped_count, failed: broadcast.failed_count });
  }

  sqlite.prepare("UPDATE crm_broadcasts SET status = 'running', updated_at = ? WHERE id = ?").run(now.toISOString(), broadcastId);
  const pending = sqlite
    .prepare("SELECT * FROM crm_broadcast_recipients WHERE broadcast_id = ? AND status = 'pending' ORDER BY created_at, party_id")
    .all(broadcastId) as RecipientRow[];

  let sent = broadcast.sent_count;
  let skipped = broadcast.skipped_count;
  let failed = broadcast.failed_count;

  for (const recipient of pending) {
    const party = sqlite
      .prepare('SELECT do_not_contact FROM core_parties WHERE id = ?')
      .get(recipient.party_id) as { do_not_contact: number } | undefined;
    if (!party || party.do_not_contact === 1) {
      skipped += 1;
      sqlite
        .prepare("UPDATE crm_broadcast_recipients SET status = 'skipped', reason = ?, updated_at = ? WHERE id = ?")
        .run('do not contact', now.toISOString(), recipient.id);
      continue;
    }

    const key = `broadcast:${broadcastId}:${recipient.party_id}`;
    const result = withTx(sqlite, (tx) =>
      withinWindow(sqlite, recipient.phone, now)
        ? deps.messaging.sendText({ to: recipient.phone, body: broadcast.template, idempotencyKey: key }, tx)
        : deps.messaging.sendTemplate(
            { to: recipient.phone, template: broadcast.template, variables: { name: recipient.phone }, idempotencyKey: key },
            tx,
          ),
    );

    if (result.ok) {
      sent += 1;
      sqlite
        .prepare("UPDATE crm_broadcast_recipients SET status = 'sent', message_id = ?, reason = NULL, updated_at = ? WHERE id = ?")
        .run(result.data.messageId, now.toISOString(), recipient.id);
    } else {
      failed += 1;
      sqlite
        .prepare("UPDATE crm_broadcast_recipients SET status = 'failed', reason = ?, updated_at = ? WHERE id = ?")
        .run(result.message ?? result.reason, now.toISOString(), recipient.id);
    }
  }

  sqlite
    .prepare(
      `UPDATE crm_broadcasts
       SET status = 'done', sent_count = ?, skipped_count = ?, failed_count = ?, updated_at = ?, finished_at = ?
       WHERE id = ?`,
    )
    .run(sent, skipped, failed, now.toISOString(), now.toISOString(), broadcastId);

  return ok({
    broadcast: broadcastById(sqlite, broadcastId) as BroadcastRow,
    sent,
    skipped,
    failed,
  });
}

export function createBroadcastHandler(
  sqlite: Database.Database,
  deps: { messaging: MessagingPort },
): JobHandler {
  return (context) => {
    const broadcastId = String(context.payload.broadcastId ?? '');
    const result = runBroadcast(sqlite, deps, broadcastId);
    if (!result.ok) throw new Error(result.message ?? 'broadcast failed');
  };
}
