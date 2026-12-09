#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ENV_FILE="$ROOT/.env"
HEALTH_URL="http://127.0.0.1:3000/api/health"
LICENSE_FILE=""
DRY_RUN=0
COMPOSE=()

die() {
  printf 'upgrade: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage: bash scripts/upgrade.sh --license <path> [--dry-run]

  --license <path>  Signed license JSON containing payload and signature.
  --dry-run         Validate and print the plan. Changes nothing.

Environment:
  TAKTIS_BUILD_CPUS  Limit the image rebuild to this many CPUs with podman.

The app container must be running. The script backs up the database, installs
the license at /data/license.json, rebuilds the app, and waits for health.
USAGE
}

env_value() {
  local key="$1"
  if [[ ! -f "$ENV_FILE" ]]; then
    return 0
  fi
  grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true
}

env_has_key() {
  [[ -f "$ENV_FILE" ]] && grep -qE "^${1}=" "$ENV_FILE"
}

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

detect_compose() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    COMPOSE=(docker compose)
    return 0
  fi
  if command -v podman-compose >/dev/null 2>&1 && podman-compose --version >/dev/null 2>&1; then
    COMPOSE=(podman-compose)
    return 0
  fi
  die "no compose command found. Install Docker with the compose plugin (docker compose) or podman-compose, then rerun."
}

compose_exec() {
  if [[ "${COMPOSE[0]}" == "docker" ]]; then
    "${COMPOSE[@]}" exec -T "$@"
  else
    "${COMPOSE[@]}" exec "$@"
  fi
}

container_id() {
  "${COMPOSE[@]}" ps -q app | head -n 1
}

copy_into_app() {
  local source_path="$1"
  local dest_path="$2"
  local cid
  cid="$(container_id)"
  [[ -n "$cid" ]] || die "the app container is not running. Start the stack with: ${COMPOSE[*]} up -d"
  if [[ "${COMPOSE[0]}" == "docker" ]]; then
    docker cp "$source_path" "${cid}:${dest_path}"
  else
    podman cp "$source_path" "${cid}:${dest_path}"
  fi
}

read_license_addons() {
  local file="$1"
  if command -v node >/dev/null 2>&1; then
    node - "$file" <<'NODE'
const fs = require('node:fs');
const file = process.argv[2];
let document;
try {
  document = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`license is not valid JSON: ${error.message}`);
  process.exit(1);
}
if (typeof document.payload !== 'string' || document.payload.length === 0) {
  console.error('license must contain a non-empty "payload" string');
  process.exit(1);
}
if (typeof document.signature !== 'string' || document.signature.length === 0) {
  console.error('license must contain a non-empty "signature" string');
  process.exit(1);
}
let claims;
try {
  claims = JSON.parse(Buffer.from(document.payload, 'base64').toString('utf8'));
} catch (error) {
  console.error(`license payload is not base64 JSON: ${error.message}`);
  process.exit(1);
}
if (!Array.isArray(claims.addons) || claims.addons.some((id) => typeof id !== 'string')) {
  console.error('license payload must contain an "addons" array of strings');
  process.exit(1);
}
process.stdout.write(claims.addons.join(','));
NODE
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$file" <<'PY'
import base64
import json
import sys

path = sys.argv[1]
try:
    with open(path, encoding="utf-8") as handle:
        document = json.load(handle)
except (OSError, json.JSONDecodeError) as error:
    print(f'license is not valid JSON: {error}', file=sys.stderr)
    sys.exit(1)
payload = document.get("payload")
signature = document.get("signature")
if not isinstance(payload, str) or not payload:
    print('license must contain a non-empty "payload" string', file=sys.stderr)
    sys.exit(1)
if not isinstance(signature, str) or not signature:
    print('license must contain a non-empty "signature" string', file=sys.stderr)
    sys.exit(1)
try:
    claims = json.loads(base64.b64decode(payload, validate=True).decode("utf-8"))
except (ValueError, UnicodeDecodeError) as error:
    print(f"license payload is not base64 JSON: {error}", file=sys.stderr)
    sys.exit(1)
addons = claims.get("addons")
if not isinstance(addons, list) or any(not isinstance(item, str) for item in addons):
    print('license payload must contain an "addons" array of strings', file=sys.stderr)
    sys.exit(1)
sys.stdout.write(",".join(addons))
PY
    return 0
  fi
  die "node or python3 is required to validate the license JSON."
}

print_logs_on_failure() {
  printf 'upgrade: last 100 app log lines\n' >&2
  if ! "${COMPOSE[@]}" logs --tail=100 app >&2; then
    "${COMPOSE[@]}" logs app 2>&1 | tail -n 100 >&2 || true
  fi
}

wait_for_health() {
  printf 'upgrade: waiting for %s (up to 90 seconds)\n' "$HEALTH_URL"
  deadline=$((SECONDS + 90))
  until curl -fsS "$HEALTH_URL" >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
      printf 'upgrade: health check did not pass within 90 seconds\n' >&2
      print_logs_on_failure
      exit 1
    fi
    sleep 3
  done
  printf 'upgrade: health check passed\n'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --license)
      [[ $# -ge 2 ]] || die "--license requires a path"
      LICENSE_FILE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1. Run with --help for usage."
      ;;
  esac
done

[[ -n "$LICENSE_FILE" ]] || die "--license <path> is required. Run with --help for usage."
[[ -f "$LICENSE_FILE" ]] || die "license file not found: $LICENSE_FILE"
LICENSE_FILE="$(cd "$(dirname "$LICENSE_FILE")" && pwd)/$(basename "$LICENSE_FILE")"

[[ -f "$ENV_FILE" ]] || die ".env is missing. Run scripts/install.sh first."
detect_compose
command -v curl >/dev/null 2>&1 || die "curl is required for the health check."

env_has_key "TAKTIS_ADDONS" || die "TAKTIS_ADDONS is missing from .env. Add it before upgrading add-ons."
addons_raw="$(env_value "TAKTIS_ADDONS")"

LICENSE_ADDONS_RAW="$(read_license_addons "$LICENSE_FILE")"
LICENSE_ADDONS=()
if [[ -n "$LICENSE_ADDONS_RAW" ]]; then
  IFS=',' read -r -a LICENSE_ADDONS <<< "$LICENSE_ADDONS_RAW"
fi

ENV_ADDONS=()
if [[ -n "$addons_raw" ]]; then
  IFS=',' read -r -a raw_env_addons <<< "$addons_raw"
  for entry in "${raw_env_addons[@]}"; do
    entry="$(trim "$entry")"
    [[ -n "$entry" ]] && ENV_ADDONS+=("$entry")
  done
fi

for addon in "${LICENSE_ADDONS[@]}"; do
  addon="$(trim "$addon")"
  [[ -n "$addon" ]] || continue
  found=0
  for enabled in "${ENV_ADDONS[@]}"; do
    if [[ "$enabled" == "$addon" ]]; then
      found=1
      break
    fi
  done
  if [[ "$found" -eq 0 ]]; then
    die "license add-on $addon is not listed in TAKTIS_ADDONS in .env. Add it first so its migrations run."
  fi
done

if [[ "${#LICENSE_ADDONS[@]}" -eq 0 ]]; then
  printf 'upgrade: license add-ons: none\n'
else
  printf 'upgrade: license add-ons: %s\n' "${LICENSE_ADDONS[*]}"
fi
if [[ "${#ENV_ADDONS[@]}" -eq 0 ]]; then
  printf 'upgrade: TAKTIS_ADDONS: none\n'
else
  printf 'upgrade: TAKTIS_ADDONS: %s\n' "${ENV_ADDONS[*]}"
fi

BACKUP_DIR_VALUE="$(env_value "BACKUP_DIR")"
if [[ -z "$BACKUP_DIR_VALUE" ]]; then
  BACKUP_DIR_VALUE="/data/backups"
fi
BACKUP_COMMAND="TAKTIS_BACKUP_CLI=1 BACKUP_DIR=${BACKUP_DIR_VALUE} node --import tsx scripts/backup.ts"

if [[ "$DRY_RUN" -eq 1 ]]; then
  printf 'upgrade: plan (dry run, no changes)\n'
  printf '  %s exec app sh -lc %q\n' "${COMPOSE[*]}" "$BACKUP_COMMAND"
  printf '  copy %s to /data/license.json inside the app container\n' "$LICENSE_FILE"
  if [[ -n "${TAKTIS_BUILD_CPUS:-}" ]]; then
    printf '  podman build --cpu-period=100000 --cpu-quota=%s -t taktis:local .\n' "$((TAKTIS_BUILD_CPUS * 100000))"
    printf '  %s up -d --no-build\n' "${COMPOSE[*]}"
  else
    printf '  %s up -d --build\n' "${COMPOSE[*]}"
  fi
  printf '  poll %s for up to 90 seconds\n' "$HEALTH_URL"
  printf '  print applied migrations from app logs or migrate.ts\n'
  exit 0
fi

cid="$(container_id)"
[[ -n "$cid" ]] || die "the app container is not running. Start the stack with: ${COMPOSE[*]} up -d"

printf 'upgrade: backing up the database to %s\n' "$BACKUP_DIR_VALUE"
compose_exec app sh -lc "$BACKUP_COMMAND"

printf 'upgrade: copying license to /data/license.json\n'
copy_into_app "$LICENSE_FILE" "/data/license.json"

if [[ -n "${TAKTIS_BUILD_CPUS:-}" ]]; then
  [[ "${TAKTIS_BUILD_CPUS}" =~ ^[1-9][0-9]*$ ]] || die "TAKTIS_BUILD_CPUS must be a positive integer"
  command -v podman >/dev/null 2>&1 || die "TAKTIS_BUILD_CPUS needs podman to limit the build"
  quota=$((TAKTIS_BUILD_CPUS * 100000))
  printf 'upgrade: rebuilding the image with podman, cpu quota %s\n' "$TAKTIS_BUILD_CPUS"
  podman build --cpu-period=100000 --cpu-quota="$quota" -t taktis:local .
  printf 'upgrade: restarting the stack (no rebuild)\n'
  "${COMPOSE[@]}" up -d --no-build
else
  printf 'upgrade: rebuilding and restarting the stack\n'
  "${COMPOSE[@]}" up -d --build
fi

wait_for_health

printf 'upgrade: applied migrations\n'
migration_summary="$("${COMPOSE[@]}" logs app 2>&1 | grep -E 'db:migrate|^applied |^skipped |schemaVersion' | tail -n 20 || true)"
if [[ -n "$migration_summary" ]]; then
  printf '%s\n' "$migration_summary"
else
  printf 'upgrade: no migration summary in app logs, running migrate.ts\n'
  compose_exec app sh -lc 'node --import tsx scripts/migrate.ts' || true
fi

printf 'upgrade: done. Health endpoint %s\n' "$HEALTH_URL"
printf 'upgrade: keep the previous license file and the database backup until the upgrade is verified.\n'
