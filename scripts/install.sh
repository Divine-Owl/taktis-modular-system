#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ENV_FILE="$ROOT/.env"
ENV_EXAMPLE="$ROOT/.env.example"
HEALTH_URL="http://127.0.0.1:3000/api/health"
DRY_RUN=0
DOMAIN=""
COMPOSE=()

die() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'USAGE'
Usage: bash scripts/install.sh [--dry-run] [--domain <domain>]

  --dry-run         Validate prerequisites and print the plan. Changes nothing.
  --domain <domain> Rewrite APP_DOMAIN in .env.

Environment:
  TAKTIS_BUILD_CPUS  Limit the image build to this many CPUs with podman.
                     The image is built first, then the stack starts without a
                     rebuild.

Prerequisites: docker compose or podman-compose, curl, and openssl or node.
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

set_env() {
  local key="$1"
  local value="$2"
  local escaped
  escaped="$(printf '%s' "$value" | sed -e 's/[\\/&|]/\\&/g')"
  if env_has_key "$key"; then
    sed -i "s|^${key}=.*|${key}=${escaped}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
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

generate_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex') + '\n')"
    return 0
  fi
  die "openssl and node are both unavailable. Install one of them to generate SESSION_SECRET."
}

validate_domain() {
  local value="$1"
  [[ -n "$value" ]] || die "--domain requires a non-empty value"
  if [[ ! "$value" =~ ^(:[0-9]+|[A-Za-z0-9.-]+(:[0-9]+)?)$ ]]; then
    die "invalid --domain value: $value. Use a hostname such as app.example.com, localhost, or :80."
  fi
}

print_plan() {
  printf 'install: plan (dry run, no changes)\n'
  if [[ ! -f "$ENV_FILE" ]]; then
    printf '  create .env from .env.example\n'
    printf '  generate SESSION_SECRET with openssl or node (value not printed)\n'
  elif [[ -n "$DOMAIN" ]]; then
    printf '  set APP_DOMAIN=%s in .env\n' "$DOMAIN"
  fi
  if [[ -n "${TAKTIS_BUILD_CPUS:-}" ]]; then
    printf '  podman build --cpu-period=100000 --cpu-quota=%s -t taktis:local .\n' "$((TAKTIS_BUILD_CPUS * 100000))"
    printf '  %s up -d --no-build\n' "${COMPOSE[*]}"
  else
    printf '  %s up -d --build\n' "${COMPOSE[*]}"
  fi
  printf '  poll %s for up to 90 seconds\n' "$HEALTH_URL"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --domain)
      [[ $# -ge 2 ]] || die "--domain requires a value"
      DOMAIN="$2"
      shift 2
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

if [[ -n "$DOMAIN" ]]; then
  validate_domain "$DOMAIN"
fi

detect_compose
command -v curl >/dev/null 2>&1 || die "curl is required for the health check."

if [[ ! -f "$ENV_FILE" ]] && ! command -v openssl >/dev/null 2>&1 && ! command -v node >/dev/null 2>&1; then
  die "openssl or node is required to generate SESSION_SECRET for a new .env."
fi

if [[ ! -f "$ENV_EXAMPLE" ]]; then
  die ".env.example is missing. Run this script from the repository checkout."
fi

DEFAULTS=(
  "TAKTIS_MODULES=warehouse,production,sales,content,crm,chatbot"
  "TAKTIS_ADDONS="
  "DATABASE_URL=/data/taktis.db"
  "FILES_DIR=/data/files"
  "APP_DOMAIN=localhost"
  "LICENSE_PATH=/data/license.json"
  "TAKTIS_WEBHOOK_URL="
  "BACKUP_DIR=/data/backups"
)

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    print_plan
    exit 0
  fi
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  printf 'install: created .env from .env.example\n'
  SESSION_SECRET="$(generate_secret)"
  set_env "SESSION_SECRET" "$SESSION_SECRET"
  printf 'install: generated SESSION_SECRET\n'
else
  SESSION_SECRET="$(env_value "SESSION_SECRET")"
  if [[ "$SESSION_SECRET" == "change-this-to-a-secure-random-secret" ]]; then
    die "SESSION_SECRET is still the .env.example placeholder. Set a random value with: openssl rand -hex 32"
  fi
  if [[ -z "$SESSION_SECRET" ]]; then
    die "SESSION_SECRET is empty in .env. Set a random value with: openssl rand -hex 32"
  fi
fi

MISSING_DEFAULTS=()
for entry in "${DEFAULTS[@]}"; do
  key="${entry%%=*}"
  value="${entry#*=}"
  if env_has_key "$key"; then
    continue
  fi
  MISSING_DEFAULTS+=("$key=$value")
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  for entry in "${MISSING_DEFAULTS[@]}"; do
    printf '  add default %s\n' "$entry"
  done
  print_plan
  exit 0
fi

for entry in "${MISSING_DEFAULTS[@]}"; do
  key="${entry%%=*}"
  value="${entry#*=}"
  printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  printf 'install: added default %s\n' "$key"
done

if [[ -n "$DOMAIN" ]]; then
  set_env "APP_DOMAIN" "$DOMAIN"
  printf 'install: APP_DOMAIN=%s\n' "$DOMAIN"
fi

for key in TAKTIS_MODULES DATABASE_URL FILES_DIR APP_DOMAIN LICENSE_PATH SESSION_SECRET; do
  value="$(env_value "$key")"
  [[ -n "$value" ]] || die "$key is empty in .env. Set it before starting the stack."
done

if [[ -n "${TAKTIS_BUILD_CPUS:-}" ]]; then
  [[ "${TAKTIS_BUILD_CPUS}" =~ ^[1-9][0-9]*$ ]] || die "TAKTIS_BUILD_CPUS must be a positive integer"
  command -v podman >/dev/null 2>&1 || die "TAKTIS_BUILD_CPUS needs podman to limit the build"
  quota=$((TAKTIS_BUILD_CPUS * 100000))
  printf 'install: building the image with podman, cpu quota %s\n' "$TAKTIS_BUILD_CPUS"
  podman build --cpu-period=100000 --cpu-quota="$quota" -t taktis:local .
  printf 'install: starting the stack with %s (no rebuild)\n' "${COMPOSE[*]}"
  "${COMPOSE[@]}" up -d --no-build
else
  printf 'install: starting the stack with %s\n' "${COMPOSE[*]}"
  "${COMPOSE[@]}" up -d --build
fi

printf 'install: waiting for %s (up to 90 seconds)\n' "$HEALTH_URL"
deadline=$((SECONDS + 90))
until curl -fsS "$HEALTH_URL" >/dev/null 2>&1; do
  if (( SECONDS >= deadline )); then
    printf 'install: health check did not pass within 90 seconds\n' >&2
    "${COMPOSE[@]}" logs app >&2 || true
    exit 1
  fi
  sleep 3
done

printf 'install: health check passed\n'
printf 'install: health endpoint %s\n' "$HEALTH_URL"
app_domain="$(env_value "APP_DOMAIN")"
if [[ "$app_domain" == "localhost" || "$app_domain" == "127.0.0.1" || "$app_domain" == ":80" ]]; then
  printf 'install: login page http://127.0.0.1:3000/login\n'
elif [[ "$app_domain" == :* ]]; then
  printf 'install: login page http://localhost%s/login\n' "$app_domain"
else
  printf 'install: login page https://%s/login\n' "$app_domain"
fi
printf 'install: next step: install the signed license into /data/license.json (see docs/runbook.md)\n'
