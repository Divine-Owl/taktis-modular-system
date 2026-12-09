# TAKTIS Operator Runbook

This runbook covers a single tenant TAKTIS deployment on one Linux host. All persistent state lives in the Compose named volume `taktis_data`, mounted at `/data` inside the `app` container:

- `/data/taktis.db`: SQLite database (WAL mode)
- `/data/files`: uploaded files
- `/data/license.json`: signed license
- `/data/backups`: database backups and manifests

The app container runs as UID 10001. Host bind mounts must be owned by UID 10001, or use the named volume. Prefer the named volume.

Do not copy a database over a live one. A restore must target an empty volume.

## 1. Prerequisites

- Linux host with one of:
  - Docker Engine plus the Compose plugin (`docker compose version` succeeds)
  - Podman plus `podman-compose` (`podman-compose --version` succeeds)
- `curl` on the host for health checks.
- `openssl` or `node` on the host for `SESSION_SECRET` generation during install.
- `node` or `python3` on the host for license JSON validation during upgrade.
- Ports 80 and 443 free for Caddy, or a free pair from 1024 up on a rootless Podman host that cannot bind low ports; set `CADDY_HTTP_PORT` and `CADDY_HTTPS_PORT` in `.env`, for example `8080` and `8443`. Port 3000 is the app health and login port on the loopback interface and must stay free.
- DNS `A` or `AAAA` record for `APP_DOMAIN` pointing at the host when Caddy issues HTTPS certificates.
- The repository checkout, including `docker-compose.yml`, `Caddyfile`, and `scripts/`.

All commands below run from the repository root. Pick one Compose command for the session:

```bash
# Docker
COMPOSE="docker compose"

# Podman
COMPOSE="podman-compose"
```

The examples still show both forms explicitly where the difference matters.

Required `.env` keys:

| Key | Value |
| --- | --- |
| `TAKTIS_MODULES` | Comma separated module ids, for example `warehouse,production,sales,content,crm,chatbot` |
| `TAKTIS_ADDONS` | Comma separated licensed add-on ids. Empty when no add-ons are licensed. |
| `DATABASE_URL` | `/data/taktis.db` |
| `FILES_DIR` | `/data/files` |
| `SESSION_SECRET` | Random 32+ byte secret. Never commit it. |
| `APP_DOMAIN` | Public hostname for Caddy, or `localhost` / `:80` for local tests |
| `LICENSE_PATH` | `/data/license.json` |
| `TAKTIS_WEBHOOK_URL` | Optional n8n or WhatsApp webhook URL. May be empty. |
| `BACKUP_DIR` | `/data/backups` so backups stay on the data volume |

## 2. First install

Run the installer. It creates `.env` from `.env.example` when missing, generates `SESSION_SECRET`, adds missing defaults, starts the stack, and waits for health.

```bash
bash scripts/install.sh --domain app.example.com
```

Preview without changing anything:

```bash
bash scripts/install.sh --domain app.example.com --dry-run
```

To bound the image build, for example on a small VPS, pass a CPU count. The
script builds the image with `podman build --cpu-quota` and then starts the
stack without rebuilding:

```bash
TAKTIS_BUILD_CPUS=4 bash scripts/install.sh --domain app.example.com
```

Manual install, if you do not use the script:

```bash
cp .env.example .env
chmod 600 .env
# Edit .env and set APP_DOMAIN and SESSION_SECRET. Generate the secret with:
openssl rand -hex 32
```

Start the stack:

```bash
# Docker
docker compose up -d --build

# Podman
podman-compose up -d --build
```

Wait for the app. The endpoint returns HTTP 200 when the app and database are healthy, and 503 otherwise:

```bash
curl -fsS http://127.0.0.1:3000/api/health
```

Open the login page:

- Local test: `http://127.0.0.1:3000/login`
- Public domain: `https://app.example.com/login`

Check service state:

```bash
# Docker
docker compose ps

# Podman
podman-compose ps
```

## 3. License and add-on upgrade

The license is an Ed25519 signed JSON file containing `payload` and `signature`. `scripts/license-issue.ts` produces it:

```bash
npm run license:issue -- --claims claims.json --private .license/private.pem --out license.json
```

The private key stays with the vendor. Only the signed `license.json` goes to the client host. The app reads `LICENSE_PATH` at boot.

Issuing, renewing, key rotation, and the ledger are documented in `docs/licenses/README.md`. The issuer dashboard is deferred and tracked in GitHub issue #1.

### 3.1 Install or replace a license

Keep the old file before replacing it:

```bash
cp license.json license.previous.json
```

Copy the signed file into the running app container, then restart the app so it reads the new file:

```bash
# Docker
docker compose cp ./license.json app:/data/license.json
docker compose restart app

# Podman
CID="$(podman-compose ps -q app | head -n 1)"
podman cp ./license.json "$CID:/data/license.json"
podman-compose restart app
```

Verify:

```bash
curl -fsS http://127.0.0.1:3000/api/health
```

The health payload includes `license.valid` and `license.reason`. A missing, malformed, expired, or incompatible license is a soft failure: Core still starts, but licensed module and add-on surfaces are disabled.

### 3.2 Add or upgrade add-ons

An add-on needs both conditions:

1. Its id is listed in `TAKTIS_ADDONS` in `.env`, so its migration is applied.
2. The signed license lists the same id in its `addons` array.

Known add-on ids:

| Id | Feature |
| --- | --- |
| `CR-14` | AI usage metering |
| `CR-20` | Data export |
| `PR-06` | Batch costing |
| `SL-07` | Payment gateway |
| `SL-09` | Sales returns |
| `SL-11` | Marketplace ingestion |
| `CT-05` | Content publishing |
| `CT-06` | Content approval |
| `CT-08` | AI captions |
| `CM-10` | CRM broadcast |
| `CB-09` | Chatbot LLM answers |

Edit `.env` and add the ids, comma separated, without spaces:

```bash
TAKTIS_ADDONS=SL-07,SL-09,CM-10
```

Run the upgrade script with the new signed license:

```bash
bash scripts/upgrade.sh --license ./license.json
```

The script validates the license JSON envelope and add-on ids, checks that every licensed add-on id is in `TAKTIS_ADDONS`, backs up the database, copies the license to `/data/license.json`, rebuilds and restarts the stack, waits for health, and prints the migration result.

Preview the plan:

```bash
bash scripts/upgrade.sh --license ./license.json --dry-run
```

Manual equivalent:

```bash
# 1. Back up first.
# Docker
docker compose exec -T app sh -lc 'TAKTIS_BACKUP_CLI=1 BACKUP_DIR=/data/backups node --import tsx scripts/backup.ts'
# Podman
podman-compose exec app sh -lc 'TAKTIS_BACKUP_CLI=1 BACKUP_DIR=/data/backups node --import tsx scripts/backup.ts'

# 2. Copy the license into the running container.
# Docker
docker compose cp ./license.json app:/data/license.json
# Podman
CID="$(podman-compose ps -q app | head -n 1)"
podman cp ./license.json "$CID:/data/license.json"

# 3. Rebuild and restart. Migrations run at app start.
# Docker
docker compose up -d --build
# Podman
podman-compose up -d --build

# 4. Verify.
curl -fsS http://127.0.0.1:3000/api/health
```

### 3.3 Rollback an upgrade

Keep the previous signed license and the database backup taken by the upgrade script until the new version has been verified.

Roll back the license:

```bash
# Docker
docker compose cp ./license.previous.json app:/data/license.json
docker compose restart app

# Podman
CID="$(podman-compose ps -q app | head -n 1)"
podman cp ./license.previous.json "$CID:/data/license.json"
podman-compose restart app
```

Schema migrations are forward only. If the new add-on migrations must be removed, restore the database backup taken before the upgrade. Follow section 5 and restore into an empty volume.

## 4. Backup

Backups use SQLite `VACUUM INTO`, so they are consistent while the app is running. The backup CLI requires `TAKTIS_BACKUP_CLI=1`. It writes `taktis-<timestamp>.db` and a `.manifest.json` containing the database size, SHA-256, and the SHA-256 of every stored file.

```bash
# Docker
docker compose exec -T app sh -lc 'TAKTIS_BACKUP_CLI=1 BACKUP_DIR=/data/backups node --import tsx scripts/backup.ts'

# Podman
podman-compose exec app sh -lc 'TAKTIS_BACKUP_CLI=1 BACKUP_DIR=/data/backups node --import tsx scripts/backup.ts'
```

List backups in the volume:

```bash
# Docker
docker compose exec -T app ls -lh /data/backups
# Podman
podman-compose exec app ls -lh /data/backups
```

Copy backups off the host. Keep both the database and its manifest together:

```bash
# Docker
docker compose cp app:/data/backups ./backups

# Podman
CID="$(podman-compose ps -q app | head -n 1)"
podman cp "$CID:/data/backups" ./backups
```

Verify a backup by comparing the file SHA-256 with `database.sha256` in the manifest:

```bash
cd backups
sha256sum taktis-2026-12-10T00-00-00-000Z.db
grep -A4 '"database"' taktis-2026-12-10T00-00-00-000Z.db.manifest.json
```

A backup failure exits non-zero and sends the owner alert through the notification port.

## 5. Restore drill

The restore CLI requires `TAKTIS_RESTORE_CLI=1`. It refuses an existing target, checks the manifest checksum, copies the backup, opens the copy, and reports database health. It does not swap the live database.

### 5.1 Non-destructive drill

Restore to a throwaway path inside the current volume, then delete it. This proves the backup and manifest are readable without touching live data. The target path must not exist.

```bash
# Docker
docker compose exec -T app sh -lc 'rm -f /data/restore-drill.db; TAKTIS_RESTORE_CLI=1 node --import tsx scripts/restore.ts /data/backups/REPLACE.db /data/restore-drill.db; rm -f /data/restore-drill.db'

# Podman
podman-compose exec app sh -lc 'rm -f /data/restore-drill.db; TAKTIS_RESTORE_CLI=1 node --import tsx scripts/restore.ts /data/backups/REPLACE.db /data/restore-drill.db; rm -f /data/restore-drill.db'
```

Expected output ends with `restore: ok, health status ...`.

### 5.2 Actual restore into an empty volume

A restore must target an empty volume. The app database path is `/data/taktis.db`, and the restore CLI refuses to write when that path already exists. Recreate the volume before restoring.

Stop the app and preserve the old volume:

```bash
# Docker
docker compose stop app
DATA_VOLUME="$(docker volume ls --format '{{.Name}}' | grep -m1 'taktis_data$')"
docker volume create "${DATA_VOLUME}_pre_restore"
docker run --rm -v "$DATA_VOLUME":/from:ro -v "${DATA_VOLUME}_pre_restore":/to alpine sh -c 'cp -a /from/. /to/'
docker volume rm "$DATA_VOLUME"
docker volume create "$DATA_VOLUME"

# Podman
podman-compose stop app
DATA_VOLUME="$(podman volume ls --format '{{.Name}}' | grep -m1 'taktis_data$')"
podman volume create "${DATA_VOLUME}_pre_restore"
podman run --rm -v "$DATA_VOLUME":/from:ro -v "${DATA_VOLUME}_pre_restore":/to alpine sh -c 'cp -a /from/. /to/'
podman volume rm "$DATA_VOLUME"
podman volume create "$DATA_VOLUME"
```

Stage the backup inside the empty volume. Adjust the source path to the backup on the host. The `chown` keeps the named volume usable by UID 10001:

```bash
# Docker
docker run --rm -v "$DATA_VOLUME":/data -v "$PWD/backups":/backups:ro alpine sh -c 'cp /backups/REPLACE.db /data/restore-source.db && chown -R 10001:10001 /data'

# Podman
podman run --rm -v "$DATA_VOLUME":/data -v "$PWD/backups":/backups:ro alpine sh -c 'cp /backups/REPLACE.db /data/restore-source.db && chown -R 10001:10001 /data'
```

Restore into the empty volume, then remove the staged copy:

```bash
# Docker
docker compose run --rm --no-deps app sh -lc 'TAKTIS_RESTORE_CLI=1 node --import tsx scripts/restore.ts /data/restore-source.db /data/taktis.db && rm -f /data/restore-source.db'

# Podman
podman-compose run --rm --no-deps app sh -lc 'TAKTIS_RESTORE_CLI=1 node --import tsx scripts/restore.ts /data/restore-source.db /data/taktis.db && rm -f /data/restore-source.db'
```

Start the stack and verify health:

```bash
# Docker
docker compose up -d
curl -fsS http://127.0.0.1:3000/api/health

# Podman
podman-compose up -d
curl -fsS http://127.0.0.1:3000/api/health
```

If health fails, stop the stack and copy `${DATA_VOLUME}_pre_restore` back into a fresh `${DATA_VOLUME}` before restarting.

## 6. Health and logs

Health endpoint:

```bash
curl -fsS http://127.0.0.1:3000/api/health
```

- HTTP 200: healthy. The JSON reports database, migration versions, installed modules, license, worker heartbeat, and integrations.
- HTTP 503: unhealthy. Read the JSON `db` and `error` fields.

Get only the status code:

```bash
curl -s -o /tmp/taktis-health.json -w '%{http_code}\n' http://127.0.0.1:3000/api/health
```

Logs:

```bash
# Docker
docker compose logs -f app
docker compose logs --tail=100 app
docker compose logs -f caddy

# Podman
podman-compose logs -f app
podman-compose logs --tail=100 app
podman-compose logs -f caddy
```

Restart without rebuilding:

```bash
# Docker
docker compose restart app

# Podman
podman-compose restart app
```

## 7. Provider credentials

Credentials are encrypted with `SESSION_SECRET` and stored in `core_integrations`.
The integrations page shows masked values only. To save a value, write a JSON
object of strings to a file with `chmod 600` and import it inside the app
container:

```bash
podman-compose exec app node --import tsx scripts/set-credential.ts llm /tmp/llm.json
```

Provider key names:

| Provider | Key | Used for |
| :--- | :--- | :--- |
| `llm` | `apiKey` | AI gateway, add-ons CR-14, CT-08, CB-09 |
| `whatsapp` | `app_secret` | Meta webhook signature |

Delete the file after import. Changing `SESSION_SECRET` makes stored
credentials unreadable; restore the old secret before rotating it, or re-enter
every credential.

Enable the AI gateway in `.env`, then restart:

```
AI_ENABLED=true
AI_MODEL=openai/gpt-oss-20b
AI_BASE_URL=https://api.groq.com/openai/v1
```

The Groq free tier allows 30 requests per minute, 1,000 per day, and 8,000
tokens per minute for `openai/gpt-oss-20b`. That is enough for a pilot and not
enough for a busy multi-module install; raise the plan before load grows.

Validate a live call:

```bash
podman-compose exec app node --import tsx scripts/validate-llm.ts
```

It prints model, base URL, latency, token counts, and whether the reply is bare
JSON. It never prints the key. Live validation results are recorded in
`docs/integration-validation.md`.

## 8. Troubleshooting

### No compose command

`install.sh` and `upgrade.sh` fail when neither `docker compose version` nor `podman-compose --version` succeeds. Install the Docker Compose plugin or `podman-compose`, then rerun.

### `.env` missing or SESSION_SECRET rejected

`install.sh` refuses the `.env.example` placeholder `change-this-to-a-secure-random-secret` and an empty `SESSION_SECRET`. Generate a value:

```bash
openssl rand -hex 32
```

Put it in `.env` as `SESSION_SECRET=...`, then rerun.

### Health returns 503

Check `app` logs first. Common causes:

- `/data` is not writable by UID 10001. Use the named volume, or fix host ownership with `chown -R 10001:10001` on the bind mount.
- `DATABASE_URL` is wrong. It must be `/data/taktis.db` inside the container.
- A migration failed. The app may enter schema read-only mode. Restore the last good backup before retrying.

### License is invalid or modules are missing

Inspect `license.reason` in the health payload:

- `missing`: `/data/license.json` is absent. Copy the signed file into the container and restart.
- `malformed`: the file is not the signed JSON envelope. Reissue it.
- `bad_signature`: the file was edited or signed with a different key. Reissue it.
- `expired`: issue a new license.
- `core_incompatible`: the license `coreRange` does not cover the running Core version.

### Add-on licensed but returns 404

The id must be in both places:

1. `TAKTIS_ADDONS` in `.env`, so the migration is applied.
2. The signed license `addons` array, so the route is enabled.

Fix `.env`, then run `bash scripts/upgrade.sh --license ./license.json`.

### Add-on migration missing after upgrade

Check the migration summary printed by `upgrade.sh` and the app logs for `db:migrate`. If the id is absent from `TAKTIS_ADDONS`, add it and rerun the upgrade. Migrations already applied are skipped.

### Port 80 or 443 already in use

Stop the conflicting service or change the `caddy` port mapping in `docker-compose.yml`. Do not change the app port unless you also change the health checks and reverse proxy target.

### Caddy cannot read the Caddyfile on SELinux hosts

A read-only bind mount may need the `:Z` suffix in `docker-compose.yml` on Fedora and other SELinux enforcing hosts. Keep the file read only.

### Container cannot write to a host directory

The app runs as UID 10001. Either use the `taktis_data` named volume, or set ownership on the host directory:

```bash
sudo chown -R 10001:10001 /path/to/bind/mount
```

### Database is read-only after a failed upgrade

Schema read-only is a safety switch, not a license problem. Restore the pre-upgrade backup into an empty volume. The process-local override requires UID 0 and writes an audit row; use it only when you understand the failed migration.

## 9. Uninstall

Stop and remove containers and the Compose network, keeping named volumes:

```bash
# Docker
docker compose down

# Podman
podman-compose down
```

To remove the application image built from this checkout:

```bash
# Docker
docker compose down --rmi local

# Podman
podman-compose down --rmi local
```

Destructive removal of all data volumes, including `taktis_data`, `caddy_data`, and `caddy_config`:

```bash
# Docker
docker compose down --volumes

# Podman
podman-compose down --volumes
```

`--volumes` deletes the database, files, license, and backups stored in `taktis_data`. This is irreversible. Take an off-host backup first if the data may be needed.

Remove the project image manually if it remains:

```bash
docker image ls | grep taktis
docker image rm <image-id>
```
