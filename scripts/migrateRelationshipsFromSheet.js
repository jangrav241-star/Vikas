#!/usr/bin/env node
/**
 * One-time migration: reads the Relationships Google Sheet (about to be retired) and
 * inserts every row into the new `relationships` / `relationship_masters` Postgres
 * tables (see db.js). Re-keys any existing `relationship_activities` rows from their
 * old name+owner composite key to the new relationship's real numeric id, so Add
 * Activity history isn't orphaned by the migration.
 *
 * Usage:
 *   node scripts/migrateRelationshipsFromSheet.js
 *
 * Run this once against every environment's own database (e.g. production) — pulling
 * the latest code only creates the new empty tables via db.js's initDb(), it doesn't
 * populate them. Safe to re-run: if the relationships table already has rows, this
 * clears it and re-imports fresh from the sheet (existing relationship ids will
 * change; relationship_activities rows are re-keyed by name+owner to follow).
 */
require('dotenv').config();
const Papa = require('papaparse');
const { initDb, getPool } = require('../db');

// Same published CSV URL that was in config/dataSources.js's SOURCES.relationships
// before this migration — kept here only as a one-time historical reference now, not
// read by the running app at all after this script's had its one run.
const RELATIONSHIPS_CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vSfJizLZSvw2Q7WvnQhAjT5_MOUAMbbmmRJG5ytf21x_PFrTpgFxRJkWWVkCOOPKWtCkvEWEP5e1TjE/pub?output=csv';

function parseNumOrNull(v){
  const cleaned = String(v == null ? '' : v).replace(/[^0-9.\-]/g, '');
  if (!cleaned) return null;
  const n = parseFloat(cleaned);
  return isNaN(n) ? null : n;
}

// Ported from dashboard.html's now-removed parseRelationshipsSheet() — see this
// script's own history for why this is a sequential state machine instead of a plain
// header-row CSV parse. Column offsets fixed here vs. the original: the sheet's real
// header is SNO/Name/SharedBy/Type/TargetOutcome/Owner/TentativeFinancialValue/
// CurrentStatus (8 columns) — the original parser only ever read 6, so it silently
// dropped the real "Current Status" text (col 7) and never captured "Tentative
// Financial Value" (col 6) at all. This version reads both correctly.
function parseRelationshipsSheet(grid){
  const relationships = [];
  const masters = [];
  let mode = 'relationships';
  let isInternal = false;
  let currentMaster = null;

  for (let i = 1; i < grid.length; i++) {
    const row = grid[i] || [];
    const col = (idx) => (row[idx] || '').trim();
    if (!row.some(c => (c || '').trim())) continue;

    const name = col(1);
    if (mode === 'relationships' && name.toLowerCase() === 'internal' && !col(0) && !col(2) && !col(3) && !col(4) && !col(5) && !col(6) && !col(7)) {
      isInternal = true;
      continue;
    }
    if (mode === 'relationships' && col(2).toLowerCase() === 'branches') {
      mode = 'master';
      continue;
    }

    if (mode === 'relationships') {
      if (!name) continue;
      relationships.push({
        name, sharedBy: col(2), type: col(3), targetOutcome: col(4),
        owner: col(5), financialValue: parseNumOrNull(col(6)), status: col(7), isInternal
      });
    } else if (name) {
      currentMaster = { master: name, branches: [] };
      masters.push(currentMaster);
    } else {
      const branch = col(2);
      if (branch && currentMaster) currentMaster.branches.push(branch);
    }
  }
  return { relationships, masters };
}

// Same composite key dashboard.html's relationshipKey() used to derive client-side —
// needed here only to find and re-key any existing Add Activity rows filed under it.
function oldCompositeKey(r){
  return (r.name + '|' + (r.owner || '')).trim().toLowerCase();
}

async function main(){
  await initDb();
  const pool = getPool();

  const { rows: existing } = await pool.query('SELECT COUNT(*)::int AS n FROM relationships');
  if (existing[0].n > 0) {
    console.log(`relationships table already has ${existing[0].n} row(s) — clearing and re-importing fresh from the sheet (re-run, e.g. after a parsing fix). Existing ids will change; relationship_activities rows are re-keyed by name+owner below, same as a first run.`);
    await pool.query('DELETE FROM relationships');
    await pool.query('DELETE FROM relationship_masters');
  }

  console.log('Fetching Relationships sheet...');
  const res = await fetch(RELATIONSHIPS_CSV_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching sheet`);
  const csvText = await res.text();
  const { data: grid } = Papa.parse(csvText, { header: false, skipEmptyLines: false });

  const { relationships, masters } = parseRelationshipsSheet(grid);
  console.log(`Parsed ${relationships.length} relationships, ${masters.length} master(s).`);

  const { rows: existingActivities } = await pool.query('SELECT DISTINCT relationship_key FROM relationship_activities');
  const activityKeys = new Set(existingActivities.map(r => r.relationship_key));

  let inserted = 0, rekeyed = 0;
  for (const r of relationships) {
    const { rows } = await pool.query(
      `INSERT INTO relationships (name, shared_by, type, target_outcome, owner, financial_value, status, is_internal)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [r.name, r.sharedBy, r.type, r.targetOutcome, r.owner, r.financialValue, r.status, r.isInternal]
    );
    inserted++;
    const newId = String(rows[0].id);
    const oldKey = oldCompositeKey(r);
    if (activityKeys.has(oldKey)) {
      await pool.query('UPDATE relationship_activities SET relationship_key = $1 WHERE relationship_key = $2', [newId, oldKey]);
      rekeyed++;
    }
  }

  for (const m of masters) {
    await pool.query(
      'INSERT INTO relationship_masters (master_name, branches) VALUES ($1, $2)',
      [m.master, m.branches]
    );
  }

  console.log(`Done. Inserted ${inserted} relationships (${masters.length} masters), re-keyed ${rekeyed} existing activity log row(s).`);
  process.exit(0);
}

main().catch(err => { console.error('Migration failed:', err.message); process.exit(1); });
