#!/usr/bin/env node
/**
 * Wait until PostgreSQL accepts connections (used by Docker entrypoint).
 * Connects to maintenance DB "postgres" so wait succeeds even before
 * antier_insights exists (server/seed create that DB/table later).
 */
require('dotenv').config();
const { Client } = require('pg');

const host = process.env.PGHOST || process.env.POSTGRES_HOST || '127.0.0.1';
const port = Number(process.env.PGPORT || process.env.POSTGRES_PORT || 5432);
const user = process.env.PGUSER || process.env.POSTGRES_USER || 'postgres';
const password = process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || '';
const waitDatabase =
  process.env.PG_WAIT_DATABASE || 'postgres';
const maxAttempts = Number(process.env.PG_WAIT_ATTEMPTS || 60);
const delayMs = Number(process.env.PG_WAIT_DELAY_MS || 2000);

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const client = new Client({
      host,
      port,
      user,
      password,
      database: waitDatabase,
      connectionTimeoutMillis: 3000
    });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      console.log(
        `PostgreSQL ready at ${user}@${host}:${port}/${waitDatabase} (attempt ${attempt})`
      );
      return;
    } catch (err) {
      try {
        await client.end();
      } catch {
        /* ignore */
      }
      console.log(
        `Waiting for PostgreSQL (${attempt}/${maxAttempts}): ${err.message}`
      );
      await sleep(delayMs);
    }
  }
  console.error('PostgreSQL did not become ready in time.');
  process.exit(1);
}

main();
