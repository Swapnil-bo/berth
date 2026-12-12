#!/usr/bin/env bash
# Idempotent. First run: bash scripts/setup-mac.sh
set -euo pipefail
cd "$(dirname "$0")/.."
command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
sysctl hw.memsize machdep.cpu.brand_string
for f in postgresql@16 redis mailpit k6 fnm; do brew list "$f" >/dev/null 2>&1 || brew install "$f"; done
eval "$(fnm env)"
fnm install --lts
fnm use lts-latest
command -v pnpm >/dev/null || npm i -g pnpm@9.15.9
for s in postgresql@16 redis mailpit; do brew services start "$s"; done
PG="$(brew --prefix postgresql@16)/bin"
until "$PG/pg_isready" -q; do sleep 1; done
"$PG/psql" -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='berth'" | grep -q 1 ||
  "$PG/psql" -d postgres -c "CREATE ROLE berth LOGIN SUPERUSER PASSWORD 'berth'"
for db in berth berth_test; do
  "$PG/psql" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 ||
    "$PG/createdb" -O berth "$db"
  "$PG/psql" -d "$db" -c 'CREATE EXTENSION IF NOT EXISTS btree_gist'
done
[ -f .env ] || cp .env.example .env
pnpm install
pnpm run migrate
pnpm run seed
