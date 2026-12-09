/**
 * Read-only is a schema safety switch, not a license switch (ADR-015: a bad
 * license is a soft failure and disables module surfaces, it does not lock
 * Core). It is set at boot when a migration or schema version check fails.
 */
let readOnlyReason: string | null = null;

export function setReadOnly(reason: string | null): void {
  readOnlyReason = reason;
}

export function isReadOnly(): boolean {
  return readOnlyReason !== null;
}

export function readOnlyReasonOf(): string | null {
  return readOnlyReason;
}

export interface WriteGuardFailure {
  ok: false;
  status: 403;
  code: 'schema_read_only';
  message: string;
}

export function writeGuard(): { ok: true } | WriteGuardFailure {
  if (!isReadOnly()) return { ok: true };
  return {
    ok: false,
    status: 403,
    code: 'schema_read_only',
    message: readOnlyReason ?? 'the schema is read-only after a failed upgrade',
  };
}

export interface AddonGateFailure {
  ok: false;
  status: 404;
  code: 'not_found';
}

/** An unlicensed module or add-on is absent, not forbidden: its routes 404. */
export function addonGate(enabled: boolean): { ok: true } | AddonGateFailure {
  return enabled ? { ok: true } : { ok: false, status: 404, code: 'not_found' };
}
