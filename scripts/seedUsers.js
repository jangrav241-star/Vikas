#!/usr/bin/env node
/**
 * Seed the single PostgreSQL `users` table.
 *
 * Usage:
 *   npm run seed
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const {
  initDb,
  createUser,
  findUserByEmail,
  listUsers,
  describeDb
} = require('../db');

const DEFAULT_PASSWORD = process.env.SEED_DEFAULT_PASSWORD || 'ChangeMe@123';

const SEED_USERS = [
  // Anish Kumar (anish.kumar@antiersolutions.com) intentionally removed — he built this
  // server as a developer and was never meant to hold a standing role/login on the
  // deployed dashboard. His account has been deactivated in the DB directly; left out
  // here too so a future reseed doesn't recreate him.
  { email: 'vikas.jangra@antiersolutions.com', name: 'Vikas Jangra', role: 'leadership' },
  // The generic 'coo@antiersolutions.com' placeholder account has been merged into this
  // one — Vikram R Singh's real account (vikram@antiersolutions.com) is the only COO
  // login going forward; the placeholder is deactivated in the DB and left out here too
  // so a future reseed doesn't recreate a second COO identity.
  { email: 'vikram@antiersolutions.com', name: 'Vikram R Singh', role: 'leadership' },
  { email: 'shashi@antiersolutions.com', name: 'Shashi', role: 'leadership' },

  { email: 'gaurav.sahni@antiersolutions.com', name: 'Gaurav Sahni', role: 'salesVp' },
  { email: 'daljinder.s.uberoi@antiersolutions.com', name: 'Daljinder', role: 'salesVp' },
  { email: 'nitin.sokhey@antiersolutions.com', name: 'Nitin Sokhey', role: 'salesVp' },

  { email: 'karan.bhai@antiersolutions.com', name: 'Karan Bhai', role: 'deliveryVp' },
  { email: 'gagandeep@antiersolutions.com', name: 'Gagandeep Singh', role: 'deliveryVp' },
  { email: 'karan.chopra@antiersolutions.com', name: 'Karan Chopra', role: 'deliveryVp' },
  { email: 'swati.rana@antiersolutions.com', name: 'Swati Rana', role: 'deliveryVp' },
  { email: 'aneesh.sharma@antiersolutions.com', name: 'Aneesh Sharma', role: 'deliveryVp' },
  { email: 'deepak.sharma@antiersolutions.com', name: 'Deepak Sharma', role: 'deliveryVp' },
  { email: 'nikhil.uppal@antiersolutions.com', name: 'Nikhil Uppal', role: 'deliveryVp' },
  { email: 'hardeep.singh@antiersolutions.com', name: 'Hardeep Singh', role: 'deliveryVp' },
  { email: 'dev.junas@antiersolutions.com', name: 'Devender Junas', role: 'marketingVp' },
  { email: 'vivek.aggarwal@antiersolutions.com', name: 'Vivek Aggarwal', role: 'deliveryVp' },
  { email: 'nitin.srivastava@antiersolutions.com', name: 'Nitin Srivastava', role: 'deliveryVp' },
  { email: 'prashant.hooda@antiersolutions.com', name: 'Prashant Hooda', role: 'deliveryVp' },
  { email: 'ankit.bhatia@antiersolutions.com', name: 'Ankit Bhatia', role: 'deliveryVp' },

  { email: 'nishant.mitra@antiersolutions.com', name: 'Nishant Mitra', role: 'leadership' },
  { email: 'govind.saini@antiersolutions.com', name: 'Govind Saini', role: 'hr' },
  { email: 'ashish.pareek@antiersolutions.com', name: 'Ashish Pareek', role: 'finance' },

  { email: 'amandeep.k@antiersolutions.com', name: 'Amandeep K', role: 'outreach' },

  // Group companies (ASB/JUSST/FOUNDARY LLP) — not Antier Solutions staff, so a
  // distinct role that only grants the Company tab. Named with "(ASB Group)" in the
  // UI to avoid confusion with the existing "Deepak Sharma" (antiersolutions.com).
  { email: 'gurinder@oneasb.com', name: 'Gurinder (ASB Group)', role: 'groupCompanies' },
  { email: 'deepak@oneasb.com', name: 'Deepak (ASB Group)', role: 'groupCompanies' },

  // Per the CEO — each restricted to their own single company/division only (see
  // RESTRICTED_BUSINESS_UNIT_VIEWERS in dashboard.html's applyRoleBasedNav()), unlike
  // Gurinder/Deepak above who see every business unit.
  { email: 'sandia@jusst.xyz', name: 'Sandia Pandita (JUSST)', role: 'groupCompanies' },
  { email: 'deepinder@oneasb.com', name: 'Deepinder Matharu (ASB — Uniassure)', role: 'groupCompanies' },
  { email: 'saurabh@oneasb.com', name: 'Saurabh Kawatra (ASB — Academy)', role: 'groupCompanies' },
  { email: 'harsh@oneasb.com', name: 'Harsh Aggarwal (ASB — Partnerverse)', role: 'groupCompanies' }
];

async function main() {
  await initDb();
  console.log(`Seeding users into PostgreSQL ${describeDb()}`);
  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
  let created = 0;
  let skipped = 0;

  for (const u of SEED_USERS) {
    if (await findUserByEmail(u.email)) {
      skipped += 1;
      continue;
    }
    await createUser({
      email: u.email,
      passwordHash,
      name: u.name,
      role: u.role
    });
    created += 1;
    console.log(`  + ${u.email} (${u.role})`);
  }

  // Sanitized-data demo deployment only — never seeded on the real production DB, so
  // this login can't exist (and this fictional password can't matter) anywhere real
  // data lives. See config/accessMap.js's "demo" role and fixtures/demo/.
  if (process.env.DEMO_MODE === 'true') {
    const demoEmail = (process.env.DEMO_LOGIN_EMAIL || 'demo@antiersolutions.com').trim().toLowerCase();
    const demoPassword = process.env.DEMO_LOGIN_PASSWORD || DEFAULT_PASSWORD;
    if (await findUserByEmail(demoEmail)) {
      skipped += 1;
    } else {
      await createUser({
        email: demoEmail,
        passwordHash: await bcrypt.hash(demoPassword, 10),
        name: 'Demo Viewer',
        role: 'demo'
      });
      created += 1;
      console.log(`  + ${demoEmail} (demo)`);
    }
  }

  const users = await listUsers();
  console.log(`Done. created=${created}, skipped=${skipped}, total=${users.length}`);
  console.log(`Default password for new users: ${DEFAULT_PASSWORD}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
