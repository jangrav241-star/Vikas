#!/usr/bin/env node
/**
 * Seed the Business Reviews tab's business_units table from the COO's reference sheet's
 * visible tabs (Karan B, Gagan, AI-IOT, Gaming, Heiilum, ASB, Client Marketing, Govt,
 * AI Video - 3dprinting, KC). Owner is resolved to an existing seeded account where that
 * mapping is confident; left unassigned where it isn't (correctable afterward via
 * PATCH /api/business-units/:id, no code change needed — see routes/businessUnits.js).
 *
 * Usage:
 *   node scripts/seedBusinessUnits.js
 */
require('dotenv').config();
const { initDb, findUserByEmail, listBusinessUnits, createBusinessUnit } = require('../db');

// Owner email is a best guess for "AI-IOT" (existing "AI" delivery head) and "Client
// Marketing" (existing "Marketing as a Service" head) — flagged here rather than assumed
// silent-correct; null for "AI Video - 3dprinting", which has no existing owner at all.
const SEED_UNITS = [
  { name: 'Karan B', ownerEmail: 'karan.bhai@antiersolutions.com' },
  { name: 'Gagan', ownerEmail: 'gagandeep@antiersolutions.com' },
  { name: 'AI-IOT', ownerEmail: 'nikhil.uppal@antiersolutions.com' }, // best guess
  { name: 'Gaming', ownerEmail: 'swati.rana@antiersolutions.com' },
  { name: 'Heiilum', ownerEmail: 'aneesh.sharma@antiersolutions.com' }, // "Heiilum" ~= Helium Wars
  { name: 'ASB', ownerEmail: 'deepak.sharma@antiersolutions.com' },
  { name: 'Client Marketing', ownerEmail: 'dev.junas@antiersolutions.com' }, // best guess
  { name: 'Govt', ownerEmail: 'vivek.aggarwal@antiersolutions.com' },
  { name: 'AI Video - 3dprinting', ownerEmail: null }, // no existing owner — assign via Business Reviews tab later
  { name: 'KC', ownerEmail: 'karan.chopra@antiersolutions.com' }
];

async function main() {
  await initDb();
  const existing = await listBusinessUnits();
  const existingNames = new Set(existing.map(u => u.name));
  let created = 0, skipped = 0, unassigned = [];

  for (let i = 0; i < SEED_UNITS.length; i++) {
    const { name, ownerEmail } = SEED_UNITS[i];
    if (existingNames.has(name)) { skipped += 1; continue; }
    const owner = ownerEmail ? await findUserByEmail(ownerEmail) : null;
    if (ownerEmail && !owner) console.warn(`  ! No user found for ${ownerEmail} — "${name}" will be created unassigned.`);
    if (!owner) unassigned.push(name);
    await createBusinessUnit({ name, ownerUserId: owner ? owner.id : null, sortOrder: i });
    created += 1;
    console.log(`  + ${name}${owner ? ` (owner: ${owner.name})` : ' (unassigned)'}`);
  }

  console.log(`Done. created=${created}, skipped=${skipped}`);
  if (unassigned.length) {
    console.log(`Unassigned (set an owner via PATCH /api/business-units/:id, or the Business Reviews tab once built): ${unassigned.join(', ')}`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
