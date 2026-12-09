#!/bin/sh
set -e

echo "[entrypoint] Waiting for PostgreSQL..."
node scripts/waitForPostgres.js

if [ "${SEED_ON_START:-true}" = "true" ]; then
  echo "[entrypoint] Seeding users (idempotent)..."
  node scripts/seedUsers.js
else
  echo "[entrypoint] Skipping seed (SEED_ON_START=${SEED_ON_START:-false})"
fi

echo "[entrypoint] Starting server..."
exec node server.js
