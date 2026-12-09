import type Database from 'better-sqlite3';
import type { LocationPort } from '../../../core/ports/location';
import { fail, ok } from '../../../core/ports/result';
import { defaultLocation, listLocations } from '../locations';

export function createLocationPort(sqlite: Database.Database): LocationPort {
  return {
    async default() {
      const row = defaultLocation(sqlite);
      if (!row) return fail('unavailable', 'no active stock location');
      return ok({ locationId: row.id, name: row.name });
    },
    async list() {
      return ok(
        listLocations(sqlite).map((row) => ({ locationId: row.id, name: row.name, active: row.active === 1 })),
      );
    },
  };
}
