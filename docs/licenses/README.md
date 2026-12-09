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

2. Sign it:

```bash
node --import tsx scripts/license-issue.ts \
  --claims claims.json --private ~/.taktis/keys/private.pem --out license.json
```

3. Add a row to `docs/licenses/ledger.json` with the same `licenseId`, the client
   name, the key id, and the expiry.

4. Copy `license.json` to the client install at `/data/license.json` and restart
   the app. `GET /api/health` must report `license.valid: true`.

## Renewal

Issue a new license with a later `expiresAt`. The old file stays valid until it
expires. Never edit a signed license; the signature breaks.

## Expiry and failure

An expired, missing, malformed, or badly signed license does not stop the base
modules. Core stays writable, unlicensed add-on surfaces return 404, and health
reports `status: degraded` with the reason. Read-only mode is reserved for a
failed migration, not for licensing (ADR-015).

## What the ledger tracks

`licenseId`, client, key id, modules, addons, `coreRange`, issued and expiry
dates, status, and a note. It does not track install fingerprints. A license
file is not bound to one deployment today; copying it to another server works.
That is an accepted limitation, recorded in GitHub issue #1.

## Revocation

Offline verification cannot revoke an already delivered license. The only lever
is expiry plus renewal. If remote revocation becomes a requirement, that is a
product decision (install phone home, grace period, offline fallback), not a
configuration change.
