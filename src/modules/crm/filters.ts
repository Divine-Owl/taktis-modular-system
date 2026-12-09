import type Database from 'better-sqlite3';
import type { OrderPort } from '../../core/ports/order';
import { fail, ok, type PortResult } from '../../core/ports/result';
import { profileById } from './profiles';
import type { ProfileView, Stage } from './schema';

export interface ProfileFilter {
  stage?: Stage;
  tag?: string;
  lastOrderFrom?: string;
  lastOrderTo?: string;
  spendMin?: number;
  spendMax?: number;
  limit?: number;
}

const PAID_STATUSES = new Set(['paid', 'fulfilled']);

function isoOrNull(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * CM-06: fixed fields only, compiled to a query. There is no rule JSON and no
 * saved preset. Stage and tag filter in SQL; order range and spend need Sales
 * and are read per candidate through OrderPort, so an absent Sales fails the
 * request rather than returning a half-true list.
 */
export async function filterProfiles(
  sqlite: Database.Database,
  filter: ProfileFilter,
  ports: { orders?: OrderPort } = {},
): Promise<PortResult<ProfileView[]>> {
  const unknown = Object.keys(filter).filter(
    (key) =>
      !['stage', 'tag', 'lastOrderFrom', 'lastOrderTo', 'spendMin', 'spendMax', 'limit'].includes(key),
  );
  if (unknown.length > 0) return fail('conflict', `unknown filter field(s): ${unknown.join(', ')}`);

  const from = isoOrNull(filter.lastOrderFrom);
  const to = isoOrNull(filter.lastOrderTo);
  if ((filter.lastOrderFrom && !from) || (filter.lastOrderTo && !to)) {
    return fail('conflict', 'order range must be an ISO date');
  }
  if (from && to && to < from) return fail('conflict', 'order range ends before it starts');
  if (
    (filter.spendMin !== undefined && filter.spendMin < 0) ||
    (filter.spendMax !== undefined && filter.spendMax < 0)
  ) {
    return fail('conflict', 'spend cannot be negative');
  }
  if (filter.spendMin !== undefined && filter.spendMax !== undefined && filter.spendMax < filter.spendMin) {
    return fail('conflict', 'spend range ends before it starts');
  }

  const needsOrders =
    filter.lastOrderFrom !== undefined ||
    filter.lastOrderTo !== undefined ||
    filter.spendMin !== undefined ||
    filter.spendMax !== undefined;
  if (needsOrders && !ports.orders) return fail('unavailable', 'order filters need Sales installed');

  const clauses: string[] = [];
  const values: string[] = [];
  if (filter.stage) {
    clauses.push('p.stage = ?');
    values.push(filter.stage);
  }
  if (filter.tag) {
    clauses.push('EXISTS (SELECT 1 FROM json_each(party.tags) WHERE json_each.value = ?)');
    values.push(filter.tag);
  }
  const ids = sqlite
    .prepare(
      `SELECT p.id FROM crm_profiles p
       JOIN core_parties party ON party.id = p.party_id
       ${clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY p.updated_at DESC, p.id`,
    )
    .all(...values) as Array<{ id: string }>;

  let profiles = ids.map((row) => profileById(sqlite, row.id)).filter((view): view is ProfileView => view !== null);
  if (needsOrders) {
    const kept: ProfileView[] = [];
    for (const profile of profiles) {
      const listed = await (ports.orders as OrderPort).listByParty(profile.party_id, 500);
      if (!listed.ok) return listed as PortResult<never>;
      const paid = listed.data.filter((order) => PAID_STATUSES.has(order.status));
      if (from && !paid.some((order) => order.createdAt >= from)) continue;
      if (to && !paid.some((order) => order.createdAt <= to)) continue;
      const spend = paid.reduce((sum, order) => sum + order.total, 0);
      if (filter.spendMin !== undefined && spend < filter.spendMin) continue;
      if (filter.spendMax !== undefined && spend > filter.spendMax) continue;
      kept.push(profile);
    }
    profiles = kept;
  }

  return ok(profiles.slice(0, filter.limit ?? 200));
}
