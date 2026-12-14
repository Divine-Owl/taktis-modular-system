# License operations

Licenses are issued offline. There is no server call, no phone home, and no
runtime dependency on any external service. The client install verifies the
signature locally with the public key compiled into Core.

The issuer dashboard is deferred. Track it in GitHub issue #1.

## Pieces

| Piece | Location | Secret |
| :--- | :--- | :--- |
| Private signing key | operator workstation, outside the repo | yes, never commit or paste |
| Public key | `src/core/license/public-key.ts` | no |
| Ledger | `docs/licenses/ledger.json` | no |
| Per-client license | `/data/license.json` on the client install | no, it is signed, not secret |
| Install ID | `core_meta` (`install_id`) & `/data/install-id` | no, deployment identifier |

## Key handling

Generate once:

```bash
node --import tsx scripts/license-keygen.ts ~/.taktis/keys
```

Keep `private.pem` at mode 600 on the operator machine. Do not put it in the
repository, a chat, a container image, or a backup that leaves your control. If
it leaks, every license becomes forgeable: generate a new pair, ship a release
with the new public key, and reissue every license.

The key that is active in 0.1.0 has this public fingerprint:

```
18b3ccf828ad851ef4a7dfb18d138feb331bd950d0298ffa0d1b064850403659
```

Changing the public key invalidates every license already issued with the old
key. Plan key rotation as a release, not an edit.

## Issue a license

1. Write the claims to a file:

```json
{
  "licenseId": "lic_client_2027_01",
  "modules": ["core", "warehouse", "sales"],
  "addons": ["SL-07"],
  "coreRange": "^0.1.0",
  "issuedAt": "2027-01-15T00:00:00.000Z",
  "expiresAt": "2028-01-15T00:00:00.000Z"
}
```

2. Read the client's `installId` on the target deployment:

```bash
node --import tsx scripts/install-id.ts
```

3. Sign it (pass `--install-id` or include `"installId"` in `claims.json` to bind the license to that deployment):

```bash
node --import tsx scripts/license-issue.ts \
  --claims claims.json --private ~/.taktis/keys/private.pem --install-id <uuid> --out license.json
```

4. Add a row to `docs/licenses/ledger.json` with the same `licenseId`, the client
   name, the key id, and the expiry.

5. Copy `license.json` to the client install at `/data/license.json` and restart
   the app. `GET /api/health` must report `license.valid: true`.

## Renewal

Issue a new license with a later `expiresAt`. The old file stays valid until it
expires. Never edit a signed license; the signature breaks.

## Expiry and failure

An expired, missing, malformed, badly signed, or `install_mismatch` license does
not stop the base modules. Core stays writable, unlicensed add-on surfaces
return 404, and health reports `status: degraded` with the reason (without
exposing the local `installId`). Read-only mode is reserved for a failed
migration, not for licensing (ADR-015).

## Install binding & casual-copy scope

Each deployment generates a persistent `installId` (`crypto.randomUUID()`) on
first boot in `core_meta` (`key = 'install_id'`) and mirrors it to
`/data/install-id`. When a license includes `installId`, `verifyLicense` enforces
that it matches the local `installId` and returns `reason: 'install_mismatch'`
otherwise. Existing 0.1.0 licenses without `installId` remain valid for
backward compatibility.

This binding is intentionally **not** hardware-fingerprinted (no MAC/CPU/disk
serial checks) so that legitimate DB backup/restore and server migrations keep
working. It deters casual copying of `/data/license.json` to unrelated servers,
not determined tampering with the database or filesystem.

## What the ledger tracks

`licenseId`, client, key id, modules, addons, `coreRange`, issued and expiry
dates, status, and a note.

## Revocation

Offline verification cannot revoke an already delivered license. The only lever
is expiry plus renewal. If remote revocation becomes a requirement, that is a
product decision (install phone home, grace period, offline fallback), not a
configuration change.
