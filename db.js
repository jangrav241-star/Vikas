// ============================================================================
// db.js — PostgreSQL connection + single `users` table
// ============================================================================
const { Pool } = require('pg');

let pool = null;

// A managed Postgres (Neon, Supabase, Vercel Postgres, ...) hands you one connection
// string rather than discrete host/user/password — and needs SSL over the public
// internet, unlike the Docker-internal Postgres this app normally talks to. Both are
// purely additive/opt-in: an existing discrete-vars deployment is untouched unless
// DATABASE_URL/POSTGRES_URL is actually set.
function getConnectionStringConfig() {
  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) return null;
  return {
    connectionString,
    ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_SIZE || 10)
  };
}

function getConfig() {
  const viaConnectionString = getConnectionStringConfig();
  if (viaConnectionString) return viaConnectionString;
  return {
    host: process.env.PGHOST || process.env.POSTGRES_HOST || '127.0.0.1',
    port: Number(process.env.PGPORT || process.env.POSTGRES_PORT || 5432),
    user: process.env.PGUSER || process.env.POSTGRES_USER || 'postgres',
    password: process.env.PGPASSWORD || process.env.POSTGRES_PASSWORD || '',
    database: process.env.PGDATABASE || process.env.POSTGRES_DB || 'antier_insights',
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : false,
    max: Number(process.env.PG_POOL_SIZE || 10)
  };
}

async function initDb() {
  const cfg = getConfig();

  // A managed provider's connection string already names one specific, existing
  // database (and typically forbids CREATE DATABASE outright on its free tiers) — skip
  // the bootstrap step entirely rather than trying to rebuild it from connectionString.
  if (cfg.connectionString) {
    pool = new Pool(cfg);
  } else {
    // Try to create DB when the user has permission (e.g. postgres superuser).
    // Docker app users often only have rights on the pre-created database — that's fine.
    try {
      const bootstrap = new Pool({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: 'postgres',
        max: 1
      });
      const exists = await bootstrap.query(
        'SELECT 1 FROM pg_database WHERE datname = $1',
        [cfg.database]
      );
      if (!exists.rowCount) {
        // CREATE DATABASE cannot run inside a transaction / parameterized identifier
        await bootstrap.query(`CREATE DATABASE "${cfg.database.replace(/"/g, '""')}"`);
      }
      await bootstrap.end();
    } catch (err) {
      console.warn(`Skipping CREATE DATABASE (will use existing DB): ${err.message}`);
    }

    pool = new Pool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      ssl: cfg.ssl,
      max: cfg.max
    });
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(191) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      name VARCHAR(191) NOT NULL DEFAULT '',
      role VARCHAR(64) NOT NULL DEFAULT 'unlisted',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Who self-service-added this account (see routes/team.js — a VP adding their own team
  // member, locked to their own role) — NULL for every account created the normal way
  // (seeded, or Admin's "+ Add User"). This is what lets the inviting VP's Relationships
  // tab show their teammate's tiles alongside their own (see
  // currentUserOwnsRelationship()'s extended match in dashboard.html), without needing
  // the HR sheet to know about a login that may not even correspond to a real HR record.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_by_user_id INTEGER REFERENCES users(id);`);

  // Only populated when role = 'custom' (see config/accessMap.js's CUSTOM_SELECTABLE_TABS)
  // — a JSON array of exact tab keys the Admin tab's "Custom" role picker granted this one
  // person, independent of any named role. NULL for every normal-role account.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_tabs JSONB;`);

  // Audit trail for the Admin tab's "Login as" (impersonation) feature — see
  // routes/impersonation.js. admin_email/target_email are duplicated alongside the
  // (nullable) id columns so the log stays legible even after a permanently-deleted
  // user's id has been nulled out (see deleteUserPermanently() below).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS impersonation_log (
      id SERIAL PRIMARY KEY,
      admin_user_id INTEGER REFERENCES users(id),
      admin_email VARCHAR(191) NOT NULL,
      target_user_id INTEGER REFERENCES users(id),
      target_email VARCHAR(191) NOT NULL,
      action VARCHAR(16) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // In-dashboard 1:1 chat (see routes/chat.js). No separate "conversations" table —
  // a DM thread is just the (sender, recipient) pair; inbox/unread-count are derived
  // with SQL over this one table, which is simpler than keeping a summary in sync.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id),
      recipient_id INTEGER NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages (recipient_id, read_at);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages (sender_id, recipient_id, created_at);`);

  // Relationships tab — was originally read from a published Google Sheet; that sheet
  // has since been retired and migrated in full (see scripts/migrateRelationshipsFromSheet.js)
  // to these two tables, and the tab now also supports adding brand new relationships
  // (see routes/relationships.js), not just read-only sheet rows.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS relationships (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      shared_by TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT '',
      target_outcome TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '',
      financial_value NUMERIC,
      status TEXT NOT NULL DEFAULT '',
      is_internal BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Added after the table already existed in some environments — safe no-op elsewhere.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS financial_value NUMERIC;`);
  // "Delete" a relationship means deactivate, not remove the row — replaces an earlier
  // hard-delete design per request, same reasoning as users.is_active: reversible, and
  // the row (with its Add Activity history) is kept intact rather than destroyed.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;`);
  // KAM (Key Account Manager) / CP (Channel Partner) / JV (JV Partner) classification —
  // NULL for every relationship that existed before this column was added, which the PLG
  // tab renders as an "Uncategorized" section rather than forcing a backfill; required
  // going forward for anything created through the "+ Add Relationship" form (see
  // routes/relationships.js).
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS category TEXT;`);
  // One-time rename of the original codes (EC "End Customer" / EP "External Partner") to
  // the current ones — a plain UPDATE, not a new column, since this is a terminology
  // change for the SAME concept, not a new classification. Naturally idempotent (a no-op
  // once no row still carries the old code), so safe to re-run on every startup like the
  // ALTER TABLE above.
  await pool.query(`UPDATE relationships SET category = 'KAM' WHERE category = 'EC';`);
  await pool.query(`UPDATE relationships SET category = 'CP' WHERE category = 'EP';`);
  // Which currency LTV/Short Term Goal were originally typed in — leadership enters
  // these in INR (matches how the sheet/dashboard always worked), but a non-leadership
  // VP's own figures default to USD instead (see routes/relationships.js's POST route).
  // Set ONCE at creation and never touched by edits, regardless of who edits it
  // afterward — flipping it later would silently reinterpret an already-saved number
  // into a wildly different amount without actually converting it.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS value_currency TEXT NOT NULL DEFAULT 'INR';`);
  // Contact's phone/WhatsApp number — optional, free text (digits/+/spaces as typed),
  // NULL for every relationship that existed before this column, same "no backfill
  // forced" pattern as category above. Lets the Relationships tab show a WhatsApp
  // deep-link (wa.me/<digits>) next to any relationship that has one on file. Unlike
  // value_currency, this one IS editable after creation (see updateRelationship).
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS phone TEXT;`);
  // When Current Status was last actually CHANGED (not just whenever the relationship
  // happens to get edited — see updateRelationship's CASE expression below, which only
  // bumps these when the status text itself is different from before) — NULL for every
  // relationship whose status has never been set/changed since this column was added,
  // same "no backfill forced" pattern as category/phone above.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ;`);
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS status_updated_by_user_id INTEGER REFERENCES users(id);`);
  // "Mark Deal Closed" (Relationships tab) — a deliberate, separate signal from the
  // free-text "status" field above, specifically so the Star Activities board can
  // auto-surface a win (owner + deal + value) without trying to parse status text for
  // something like "closed". NULL until explicitly marked; never unset once closed.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS deal_closed_at TIMESTAMPTZ;`);
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS deal_closed_by_user_id INTEGER REFERENCES users(id);`);
  // Free-text "why are we pursuing this" remarks — distinct from "Short Term Goal"
  // (target_outcome above), which is a numeric figure, not a place for notes. A VP can
  // write anything here (e.g. "intro for a future AWS co-sell", "want them as a reference
  // customer") — never validated/parsed, just displayed as-is.
  await pool.query(`ALTER TABLE relationships ADD COLUMN IF NOT EXISTS relationship_goal TEXT NOT NULL DEFAULT '';`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_relationships_owner ON relationships (owner);`);

  // The sheet's separate "Master Relationship / Branches" hierarchy (surfaced under
  // Vikram's card — see dashboard.html) — migrated as-is, read-only from this dashboard
  // (no create-UI for these, only for regular relationships above).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS relationship_masters (
      id SERIAL PRIMARY KEY,
      master_name TEXT NOT NULL,
      branches TEXT[] NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Goal tab / VP Board's per-VP quarterly targets — replaces an earlier design that
  // planned to read these from a published "VP_Targets" Google Sheet (that sheet was
  // never actually set up; see dashboard.html's loadVpTargets()). vp_name must match
  // the app's canonical VP name (see CANONICAL_DELIVERY_HEADS / DELIVERY_HEAD_ALIASES
  // and the Sales-VP equivalents in dashboard.html) for the target to attribute to the
  // right person in the Goal tab's rollup. One row per (VP, fiscal year) — setting the
  // same VP+FY again updates that row rather than creating a duplicate.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vp_targets (
      id SERIAL PRIMARY KEY,
      vp_name VARCHAR(191) NOT NULL,
      fiscal_year VARCHAR(16) NOT NULL,
      q1 NUMERIC NOT NULL DEFAULT 0,
      q2 NUMERIC NOT NULL DEFAULT 0,
      q3 NUMERIC NOT NULL DEFAULT 0,
      q4 NUMERIC NOT NULL DEFAULT 0,
      unit VARCHAR(16) NOT NULL DEFAULT 'lakhs',
      created_by_user_id INTEGER REFERENCES users(id),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(vp_name, fiscal_year)
    );
  `);
  // Which currency q1-q4 were typed in — leadership enters plain ₹ lakhs/crores (how this
  // always worked), but a non-leadership VP setting their OWN target defaults to USD
  // instead (same rule as Relationships' value_currency — see routes/relationships.js).
  // "unit" (lakhs/crores) is simply ignored whenever this is 'USD' — q1-q4 are then a
  // plain dollar amount per quarter, no lakh/crore scaling applies to USD at all.
  // Leadership editing an EXISTING target leaves this alone (see upsertVpTarget's
  // COALESCE) rather than silently flipping a VP's own USD entry to INR just because
  // leadership opened the edit form — a non-leadership save always re-stamps to USD.
  await pool.query(`ALTER TABLE vp_targets ADD COLUMN IF NOT EXISTS value_currency TEXT NOT NULL DEFAULT 'INR';`);

  // "Star Activities" tab's manually-curated spotlight (see routes/starOfWeek.js) —
  // a BDM/VP who closed a notable deal, partnership, or channel win that week.
  // Free-text, not derived from booking data, since achievements like "secured a
  // channel partner" aren't captured as a structured field anywhere. One row per
  // week; the tab shows the newest as "this week" and the one before it as "last
  // week" (plain ORDER BY created_at DESC LIMIT, no separate "is current" flag).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS star_of_week (
      id SERIAL PRIMARY KEY,
      person_name VARCHAR(191) NOT NULL,
      designation VARCHAR(191),
      achievements TEXT NOT NULL,
      week_label VARCHAR(64) NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Web Push subscriptions (see routes/push.js) — one row per browser/device a user has
  // enabled notifications on, not per user, since the same login can have it on both a
  // phone and a laptop. Keyed by endpoint (unique per browser subscription) rather than
  // user_id so re-subscribing the same device just updates its row instead of piling up
  // duplicates, and a stale/expired endpoint (web-push send returns 404/410) can be
  // pruned without guessing which of a user's rows is the dead one.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id);`);

  // Tiny key/value store for server-side config that needs to survive a container
  // getting recreated from scratch (e.g. an external process re-pulling the image) —
  // unlike a plain .env file written into the container's own filesystem, Postgres is
  // the one thing this app already depends on being persistent. Currently used only
  // for the VAPID web-push keypair (see routes/push.js's initPushVapid()).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Relationships tab's "Add activity" log (see routes/relationshipActivity.js).
  // "relationship_key" was an opaque client-derived string (name + owner, normalized)
  // back when relationships lived in a sheet with no row id of its own — now that
  // every relationship has a real "relationships.id", new activity is keyed by that id
  // (as a string) instead; the migration script re-keys pre-existing activity rows from
  // their old composite key to match, so history isn't lost.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS relationship_activities (
      id SERIAL PRIMARY KEY,
      relationship_key VARCHAR(255) NOT NULL,
      note TEXT NOT NULL,
      next_meeting_date DATE,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_relationship_activities_key ON relationship_activities (relationship_key, created_at DESC);`);
  // Added after the table already existed in some environments — safe no-op elsewhere.
  await pool.query(`ALTER TABLE relationship_activities ADD COLUMN IF NOT EXISTS next_meeting_date DATE;`);

  // ---------------------------------------------------------------------------
  // Business Reviews tab (see routes/businessUnits.js) — COO-level recurring review
  // meetings with each business unit's POC/VP: who owns it, a management-controlled
  // monthly cost/investment breakdown, a manually-logged sales pipeline/closure/receipt
  // record, and a dated MOM (Minutes of Meeting) history. DB-backed from the start
  // (unlike most of this app's read-only Google-Sheet tabs) since MOM/sales-log entries
  // need to accumulate permanently, not be overwritten the way a sheet cell would be.
  // ---------------------------------------------------------------------------

  // owner/supportingOwner/salesRep are real user accounts (FK), not a hand-typed
  // canonical name string the way vp_targets.vp_name or relationships.owner are —
  // deliberately different from this app's usual convention there, because that
  // name-matching approach is exactly what causes the Goal tab's "Not Yet Mapped to a
  // VP" problem (a name here not spelled identically to a name there). Assigning by
  // picking a real account can't drift out of sync the same way.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_units (
      id SERIAL PRIMARY KEY,
      name VARCHAR(191) NOT NULL UNIQUE,
      owner_user_id INTEGER REFERENCES users(id),
      supporting_owner_user_id INTEGER REFERENCES users(id),
      sales_rep_user_id INTEGER REFERENCES users(id),
      per_emp_cost_usd NUMERIC NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Cost categories (Team Count, Subscription, Marketing, Travel, Other Expense, Infra,
  // ...) are their own table — a shared, leadership-extendable list rather than fixed
  // columns, so adding a brand-new category (e.g. "Next") doesn't need a schema change or
  // a code deploy. is_currency controls whether a value formats as a plain number
  // (Team Count) or a dollar amount (everything else) — see routes/businessUnits.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_unit_cost_categories (
      id SERIAL PRIMARY KEY,
      name VARCHAR(191) NOT NULL UNIQUE,
      is_currency BOOLEAN NOT NULL DEFAULT TRUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Seeded once — safe no-op on every later startup since it only inserts names that
  // don't already exist. Team Count is the one non-currency category (a headcount, not a
  // dollar figure); everything else defaults to currency.
  await pool.query(`
    INSERT INTO business_unit_cost_categories (name, is_currency, sort_order)
    VALUES ('Team Count', FALSE, 0), ('Subscription', TRUE, 1), ('Marketing', TRUE, 2),
           ('Travel', TRUE, 3), ('Other Expense', TRUE, 4), ('Infra', TRUE, 5)
    ON CONFLICT (name) DO NOTHING;
  `);

  // One row per (business_unit, category, month) — Planned vs. Investment (actual spend)
  // side by side. Replaces an earlier fixed-6-column design (business_unit_monthly_cost)
  // that shipped and was dropped again before any real data was ever entered into it —
  // see the DROP below. Entirely management-controlled (see routes/businessUnits.js) —
  // no per-unit owner write access at all, unlike the sales log/MOM tables below.
  await pool.query(`DROP TABLE IF EXISTS business_unit_monthly_cost;`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_unit_monthly_cost_items (
      id SERIAL PRIMARY KEY,
      business_unit_id INTEGER NOT NULL REFERENCES business_units(id),
      category_id INTEGER NOT NULL REFERENCES business_unit_cost_categories(id),
      year_month VARCHAR(7) NOT NULL,
      planned NUMERIC NOT NULL DEFAULT 0,
      investment NUMERIC NOT NULL DEFAULT 0,
      updated_by_user_id INTEGER REFERENCES users(id),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(business_unit_id, category_id, year_month)
    );
  `);

  // A brand-new manual log, independent of the Bookings sheet (per explicit confirmation
  // — the existing Sales/Receipts/Goal tabs stay the only "real" revenue source). One row
  // per logged entry, not per month, since a review meeting might log several deals on
  // different dates. Writable only by that unit's own owner_user_id, or leadership — see
  // routes/businessUnits.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_unit_sales_log (
      id SERIAL PRIMARY KEY,
      business_unit_id INTEGER NOT NULL REFERENCES business_units(id),
      entry_date DATE NOT NULL,
      sales_pipeline NUMERIC NOT NULL DEFAULT 0,
      sales_closure NUMERIC NOT NULL DEFAULT 0,
      receipt NUMERIC NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_sales_log_unit ON business_unit_sales_log (business_unit_id, entry_date DESC);`);

  // MOM (Minutes of Meeting) — a permanent, append-only history (same shape as
  // relationship_activities above): one row per dated meeting, "notes" free text with one
  // point per line (rendered as a numbered list client-side, matching how the reference
  // sheet itself numbers its points). Never hard-deleted — a past MOM can be corrected via
  // updateBusinessUnitMom() below, but the record itself stays.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_unit_mom (
      id SERIAL PRIMARY KEY,
      business_unit_id INTEGER NOT NULL REFERENCES business_units(id),
      meeting_date DATE NOT NULL,
      notes TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_mom_unit ON business_unit_mom (business_unit_id, meeting_date DESC);`);

  // "Action Plan" — Action / Assigned To / Due Date, per the reference template slide.
  // assigned_to is plain free text, not a user_id FK — the names that show up here
  // (e.g. "Gurinder sir", "Shashi") don't all correspond to a registered dashboard
  // login, same reasoning as MOM's own free-text notes. is_done is a simple checkbox,
  // not a full status enum — this is a lightweight tracker, not a project management
  // tool. Same write scope as the sales log/MOM: that unit's owner, or leadership.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS business_unit_action_items (
      id SERIAL PRIMARY KEY,
      business_unit_id INTEGER NOT NULL REFERENCES business_units(id),
      action TEXT NOT NULL,
      assigned_to TEXT NOT NULL DEFAULT '',
      due_date DATE,
      is_done BOOLEAN NOT NULL DEFAULT FALSE,
      created_by_user_id INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_bu_action_items_unit ON business_unit_action_items (business_unit_id, is_done ASC, due_date ASC);`);

  return pool;
}

function getPool() {
  if (!pool) {
    throw new Error('Database not initialized. Call initDb() before using the DB.');
  }
  return pool;
}

async function findUserByEmail(email) {
  if (!email) return null;
  const { rows } = await getPool().query(
    'SELECT * FROM users WHERE lower(email) = lower($1) LIMIT 1',
    [String(email).trim().toLowerCase()]
  );
  return rows[0] || null;
}

async function findUserById(id) {
  if (!id) return null;
  const { rows } = await getPool().query(
    'SELECT * FROM users WHERE id = $1 LIMIT 1',
    [id]
  );
  return rows[0] || null;
}

async function createUser({ email, passwordHash, name, role, invitedByUserId, customTabs }) {
  const { rows } = await getPool().query(
    `INSERT INTO users (email, password_hash, name, role, invited_by_user_id, custom_tabs)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      String(email).trim().toLowerCase(),
      passwordHash,
      name || '',
      role || 'unlisted',
      invitedByUserId || null,
      role === 'custom' ? JSON.stringify(customTabs || []) : null
    ]
  );
  return rows[0] || null;
}

// A VP's own self-added teammates (see routes/team.js) — active ones only, since an
// inactive account shouldn't keep surfacing in the inviting VP's Relationships visibility
// (see dashboard.html's currentUserOwnsRelationship) once leadership has deactivated it.
async function listTeamMembers(invitedByUserId) {
  const { rows } = await getPool().query(
    'SELECT id, email, name, role, is_active FROM users WHERE invited_by_user_id = $1 AND is_active = TRUE ORDER BY name ASC',
    [invitedByUserId]
  );
  return rows;
}

async function updatePasswordHash(userId, passwordHash) {
  await getPool().query(
    'UPDATE users SET password_hash = $1 WHERE id = $2',
    [passwordHash, userId]
  );
}

async function listUsers() {
  const { rows } = await getPool().query(
    'SELECT id, email, name, role, is_active, custom_tabs, created_at FROM users ORDER BY id ASC'
  );
  return rows;
}

// customTabs is only meaningful (and only saved) when role === 'custom' — switching a
// user to any named role clears it, so a later switch back to 'custom' never silently
// resurrects a stale, long-forgotten tab list.
async function updateUserRole(userId, role, customTabs) {
  const { rows } = await getPool().query(
    'UPDATE users SET role = $1, custom_tabs = $2 WHERE id = $3 RETURNING id, email, name, role, is_active, custom_tabs',
    [role, role === 'custom' ? JSON.stringify(customTabs || []) : null, userId]
  );
  return rows[0] || null;
}

// "Delete" a user from the Admin tab means deactivate, not remove the row — a hard
// delete would fail on the foreign keys other tables hold against users.id (messages,
// relationships.created_by_user_id, relationship_activities.created_by_user_id) for
// anyone with any history, and would destroy that history for everyone else. Setting
// is_active=false is what requireAuth already checks (see middleware/auth.js) to block
// login, and it's reversible.
async function setUserActive(userId, isActive) {
  const { rows } = await getPool().query(
    'UPDATE users SET is_active = $1 WHERE id = $2 RETURNING id, email, name, role, is_active',
    [!!isActive, userId]
  );
  return rows[0] || null;
}

// Permanent delete — unlike setUserActive() above, this is genuinely irreversible and
// destroys their message history (messages.sender_id/recipient_id are NOT NULL, so a
// conversation can't be kept with one side anonymized; the other party's copy of that
// conversation is lost too). relationships/relationship_activities they created are
// kept, just with created_by_user_id nulled out, since that data belongs to the
// relationship, not to them. All in one transaction so a failure partway through
// (e.g. an unexpected FK elsewhere) can't leave the user half-deleted.
async function deleteUserPermanently(userId) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE relationships SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE relationships SET status_updated_by_user_id = NULL WHERE status_updated_by_user_id = $1', [userId]);
    await client.query('UPDATE relationship_activities SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE vp_targets SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE business_units SET owner_user_id = NULL WHERE owner_user_id = $1', [userId]);
    await client.query('UPDATE business_units SET supporting_owner_user_id = NULL WHERE supporting_owner_user_id = $1', [userId]);
    await client.query('UPDATE business_units SET sales_rep_user_id = NULL WHERE sales_rep_user_id = $1', [userId]);
    await client.query('UPDATE business_unit_monthly_cost_items SET updated_by_user_id = NULL WHERE updated_by_user_id = $1', [userId]);
    await client.query('UPDATE business_unit_sales_log SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE business_unit_mom SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE business_unit_action_items SET created_by_user_id = NULL WHERE created_by_user_id = $1', [userId]);
    await client.query('UPDATE impersonation_log SET admin_user_id = NULL WHERE admin_user_id = $1', [userId]);
    await client.query('UPDATE impersonation_log SET target_user_id = NULL WHERE target_user_id = $1', [userId]);
    await client.query('DELETE FROM messages WHERE sender_id = $1 OR recipient_id = $1', [userId]);
    const { rowCount } = await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
    return rowCount > 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function logImpersonation({ adminUserId, adminEmail, targetUserId, targetEmail, action }) {
  await getPool().query(
    `INSERT INTO impersonation_log (admin_user_id, admin_email, target_user_id, target_email, action)
     VALUES ($1, $2, $3, $4, $5)`,
    [adminUserId, adminEmail, targetUserId, targetEmail, action]
  );
}

function toPublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    is_active: !!row.is_active,
    custom_tabs: row.custom_tabs || null
  };
}

function describeDb() {
  const cfg = getConfig();
  if (cfg.connectionString) return '(via DATABASE_URL/POSTGRES_URL connection string)';
  return `${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`;
}

// ---------------------------------------------------------------------------
// In-dashboard chat (see routes/chat.js)
// ---------------------------------------------------------------------------

async function createMessage(senderId, recipientId, body) {
  const { rows } = await getPool().query(
    `INSERT INTO messages (sender_id, recipient_id, body)
     VALUES ($1, $2, $3)
     RETURNING id, sender_id, recipient_id, body, created_at, read_at`,
    [senderId, recipientId, body]
  );
  return rows[0];
}

// One row per other-user this user has ever exchanged messages with — the most
// recent message (either direction) plus how many of THEIR messages to this user
// are still unread. Ordered most-recently-active thread first.
async function listConversations(userId) {
  const { rows } = await getPool().query(
    `WITH thread AS (
       SELECT
         CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS other_id,
         body, created_at, sender_id
       FROM messages
       WHERE sender_id = $1 OR recipient_id = $1
     ),
     last_msg AS (
       SELECT DISTINCT ON (other_id) other_id, body, created_at, sender_id
       FROM thread
       ORDER BY other_id, created_at DESC
     ),
     unread AS (
       SELECT sender_id AS other_id, COUNT(*)::int AS unread_count
       FROM messages
       WHERE recipient_id = $1 AND read_at IS NULL
       GROUP BY sender_id
     )
     SELECT u.id, u.name, u.email, u.role,
            lm.body AS last_body, lm.created_at AS last_at, lm.sender_id AS last_sender_id,
            COALESCE(un.unread_count, 0) AS unread_count
     FROM last_msg lm
     JOIN users u ON u.id = lm.other_id AND u.is_active = true
     LEFT JOIN unread un ON un.other_id = lm.other_id
     ORDER BY lm.created_at DESC`,
    [userId]
  );
  return rows;
}

async function listMessagesBetween(userId, otherId, { before, limit = 50 } = {}) {
  const params = [userId, otherId];
  let beforeClause = '';
  if (before) {
    params.push(before);
    beforeClause = `AND created_at < $${params.length}`;
  }
  params.push(limit);
  const { rows } = await getPool().query(
    `SELECT id, sender_id, recipient_id, body, created_at, read_at
     FROM messages
     WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
       ${beforeClause}
     ORDER BY created_at DESC
     LIMIT $${params.length}`,
    params
  );
  return rows.reverse(); // oldest -> newest for rendering
}

async function markThreadRead(userId, otherId) {
  await getPool().query(
    `UPDATE messages SET read_at = NOW()
     WHERE recipient_id = $1 AND sender_id = $2 AND read_at IS NULL`,
    [userId, otherId]
  );
}

// ---------------------------------------------------------------------------
// Relationships (see routes/relationships.js) — DB-backed since the sheet's retirement
// ---------------------------------------------------------------------------

// Ordered by LTV, highest first (NULLs — no value entered — sort
// last) — since owner tiles are built by pushing rows in the order they're received
// (see dashboard.html's renderRelationships()), this one global ORDER BY is all that's
// needed for every owner's tile to also show its highest-value relationship first.
async function listRelationships() {
  const { rows } = await getPool().query(
    `SELECT r.id, r.name, r.shared_by, r.type, r.target_outcome, r.relationship_goal, r.owner, r.financial_value, r.status,
            r.is_internal, r.is_active, r.category, r.value_currency, r.phone,
            r.status_updated_at, su.name AS status_updated_by_name, r.deal_closed_at, r.created_at
     FROM relationships r
     LEFT JOIN users su ON su.id = r.status_updated_by_user_id
     ORDER BY r.financial_value DESC NULLS LAST, r.id ASC`
  );
  return rows;
}

// Used by routes/relationships.js's PATCH /:id to read the pre-edit state (so the
// push-notification text can describe what actually changed, not just that something
// did) — every other relationship route already gets its own fresh row back from its
// own INSERT/UPDATE ... RETURNING, so this single-row getter wasn't needed until now.
async function getRelationshipById(id) {
  const { rows } = await getPool().query(
    `SELECT id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_at
     FROM relationships WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function createRelationship({ name, sharedBy, type, targetOutcome, relationshipGoal, owner, financialValue, status, isInternal, category, valueCurrency, phone, createdByUserId }) {
  // A non-blank starting status counts as "just set" — status_updated_at/by stamp to
  // NOW()/the creator right away, same as if it had been set via an edit a moment later.
  // A blank status (the common case — most relationships start with none) leaves both
  // NULL, matching "never set" rather than claiming a blank status was "updated".
  const hasInitialStatus = !!(status && String(status).trim());
  const { rows } = await getPool().query(
    `INSERT INTO relationships (name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, ${hasInitialStatus ? 'NOW()' : 'NULL'}, $13, $14)
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_at`,
    [name, sharedBy || '', type || '', targetOutcome || '', relationshipGoal || '', owner || '', (financialValue === undefined || financialValue === null || financialValue === '') ? null : financialValue, status || '', !!isInternal, category || null, valueCurrency === 'USD' ? 'USD' : 'INR', phone || null, hasInitialStatus ? createdByUserId : null, createdByUserId]
  );
  return rows[0];
}

async function setRelationshipActive(id, isActive) {
  const { rows } = await getPool().query(
    `UPDATE relationships SET is_active = $1 WHERE id = $2
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_at`,
    [!!isActive, id]
  );
  return rows[0] || null;
}

// Separate, narrow write path (not folded into updateRelationship) — same reasoning as
// updateRelationshipOwner: this flips one deliberate signal, not a general field edit.
// Leaves deal_closed_at untouched if it's already set (a relationship is only ever
// closed once; re-clicking an already-closed row is a no-op, not a timestamp bump that
// would make Star Activities re-surface the same win as a brand-new one).
async function markRelationshipDealClosed(id, userId) {
  const { rows } = await getPool().query(
    `UPDATE relationships SET deal_closed_at = COALESCE(deal_closed_at, NOW()), deal_closed_by_user_id = COALESCE(deal_closed_by_user_id, $2) WHERE id = $1
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, deal_closed_at, created_at`,
    [id, userId]
  );
  return rows[0] || null;
}

// Undo path for a deal mistakenly marked closed — clears both fields outright (not
// COALESCE-guarded like the forward direction above, since this is specifically meant to
// reset back to "not yet closed").
async function unmarkRelationshipDealClosed(id) {
  const { rows } = await getPool().query(
    `UPDATE relationships SET deal_closed_at = NULL, deal_closed_by_user_id = NULL WHERE id = $1
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, deal_closed_at, created_at`,
    [id]
  );
  return rows[0] || null;
}

// Reassigning ownership (see routes/relationships.js — leadership only) is a plain
// UPDATE, same idea as setRelationshipActive above, not a create+delete — the row's id,
// history (Add Activity log keyed by relationship id, not owner), and every other field
// all stay exactly as they were, only the owner text changes.
async function updateRelationshipOwner(id, owner) {
  const { rows } = await getPool().query(
    `UPDATE relationships SET owner = $1 WHERE id = $2
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_at`,
    [owner || '', id]
  );
  return rows[0] || null;
}

// General field edit (routes/relationships.js — same broad access as creating one, not
// leadership-restricted) — deliberately excludes owner, is_active, and is_internal,
// each of which already has its own dedicated, more tightly-scoped path
// (updateRelationshipOwner/setRelationshipActive above) rather than being foldable into
// a plain edit form everyone can use. category CAN be changed here — it's how a legacy
// (pre-EC/EP) relationship gets categorized after the fact. phone CAN also be changed
// here — it's just contact info, not a figure anything gets reinterpreted by.
//
// value_currency is normally left alone (pass valueCurrency as undefined/null) — but
// routes/relationships.js's PATCH route DOES pass 'USD' here whenever the editor isn't
// leadership, re-stamping the row to match whatever currency that editor is about to
// type Short Term Goal/LTV in (same rule as creation — everyone except leadership works
// in USD). Without this, a VP editing an old relationship that still carries the
// pre-feature INR default would see a "$ USD" badge, type a number meaning USD, and
// have it silently saved AND displayed back as a tiny INR figure instead. Leadership
// editing passes valueCurrency as undefined, so COALESCE below leaves an existing row's
// currency exactly as it was — leadership touching a VP's relationship shouldn't flip
// its currency just because they opened the edit form.
//
// status_updated_at/status_updated_by_user_id only bump when the status TEXT actually
// differs from what's already stored — the CASE expressions below compare against
// `status` (the column's CURRENT, pre-update value, per normal SQL SET-clause semantics)
// rather than needing the caller to fetch a "before" row and pass a boolean flag. A save
// that edits Shared By but leaves Current Status untouched shouldn't make it look like
// the status was "just updated" by editorUserId.
async function updateRelationship(id, { name, sharedBy, type, targetOutcome, relationshipGoal, financialValue, status, category, phone, valueCurrency, editorUserId }) {
  const { rows } = await getPool().query(
    `UPDATE relationships
     SET name = $1, shared_by = $2, type = $3, target_outcome = $4, relationship_goal = $5, financial_value = $6, status = $7, category = $8, phone = $9,
         value_currency = COALESCE($10, value_currency),
         status_updated_at = CASE WHEN status IS DISTINCT FROM $7 THEN NOW() ELSE status_updated_at END,
         status_updated_by_user_id = CASE WHEN status IS DISTINCT FROM $7 THEN $11 ELSE status_updated_by_user_id END
     WHERE id = $12
     RETURNING id, name, shared_by, type, target_outcome, relationship_goal, owner, financial_value, status, is_internal, is_active, category, value_currency, phone, status_updated_at, status_updated_by_user_id, created_at`,
    [name, sharedBy || '', type || '', targetOutcome || '', relationshipGoal || '', financialValue, status || '', category || null, phone || null, valueCurrency || null, editorUserId || null, id]
  );
  return rows[0] || null;
}

async function listRelationshipMasters() {
  const { rows } = await getPool().query(
    `SELECT id, master_name, branches FROM relationship_masters ORDER BY id ASC`
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Goal tab / VP Board's per-VP quarterly targets (see routes/vpTargets.js)
// ---------------------------------------------------------------------------

async function listVpTargets() {
  const { rows } = await getPool().query(
    `SELECT id, vp_name, fiscal_year, q1, q2, q3, q4, unit, value_currency, created_by_user_id, updated_at
     FROM vp_targets ORDER BY fiscal_year DESC, vp_name ASC`
  );
  return rows;
}

// valueCurrency is optional — pass undefined/null (not 'INR'/'USD') to leave an existing
// row's currency exactly as it was (leadership editing a VP's own USD-entered target
// shouldn't silently flip it to INR just because leadership opened the form). A
// non-leadership save always passes a concrete 'USD' here instead, re-stamping every
// time — see routes/vpTargets.js's POST route, same pattern as Relationships'
// value_currency. A brand-new row with no prior currency falls back to 'INR' via the
// first COALESCE, matching this table's pre-existing default.
async function upsertVpTarget({ vpName, fiscalYear, q1, q2, q3, q4, unit, valueCurrency, createdByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO vp_targets (vp_name, fiscal_year, q1, q2, q3, q4, unit, value_currency, created_by_user_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, 'INR'), $9, NOW())
     ON CONFLICT (vp_name, fiscal_year) DO UPDATE SET
       q1 = EXCLUDED.q1, q2 = EXCLUDED.q2, q3 = EXCLUDED.q3, q4 = EXCLUDED.q4,
       unit = EXCLUDED.unit, value_currency = COALESCE($8, vp_targets.value_currency),
       created_by_user_id = EXCLUDED.created_by_user_id, updated_at = NOW()
     RETURNING id, vp_name, fiscal_year, q1, q2, q3, q4, unit, value_currency, created_by_user_id, updated_at`,
    [vpName, fiscalYear, q1, q2, q3, q4, unit, valueCurrency || null, createdByUserId]
  );
  return rows[0];
}

async function deleteVpTarget(id) {
  const { rowCount } = await getPool().query('DELETE FROM vp_targets WHERE id = $1', [id]);
  return rowCount > 0;
}

// ---------------------------------------------------------------------------
// Star Activities tab's manually-curated spotlight (see routes/starOfWeek.js)
// ---------------------------------------------------------------------------

async function listStarOfWeek(limit) {
  const { rows } = await getPool().query(
    `SELECT id, person_name, designation, achievements, week_label, created_by_user_id, created_at
     FROM star_of_week ORDER BY created_at DESC LIMIT $1`,
    [limit || 20]
  );
  return rows;
}

async function createStarOfWeek({ personName, designation, achievements, weekLabel, createdByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO star_of_week (person_name, designation, achievements, week_label, created_by_user_id, created_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     RETURNING id, person_name, designation, achievements, week_label, created_by_user_id, created_at`,
    [personName, designation || null, achievements, weekLabel, createdByUserId]
  );
  return rows[0];
}

async function updateStarOfWeek(id, { personName, designation, achievements, weekLabel }) {
  const { rows } = await getPool().query(
    `UPDATE star_of_week SET person_name = $2, designation = $3, achievements = $4, week_label = $5 WHERE id = $1
     RETURNING id, person_name, designation, achievements, week_label, created_by_user_id, created_at`,
    [id, personName, designation || null, achievements, weekLabel]
  );
  return rows[0] || null;
}

async function deleteStarOfWeek(id) {
  const { rowCount } = await getPool().query('DELETE FROM star_of_week WHERE id = $1', [id]);
  return rowCount > 0;
}

// ---------------------------------------------------------------------------
// Web Push subscriptions (see routes/push.js)
// ---------------------------------------------------------------------------

async function savePushSubscription(userId, endpoint, p256dh, auth) {
  const { rows } = await getPool().query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth
     RETURNING id, user_id, endpoint, p256dh, auth, created_at`,
    [userId, endpoint, p256dh, auth]
  );
  return rows[0];
}

async function deletePushSubscriptionByEndpoint(endpoint) {
  const { rowCount } = await getPool().query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  return rowCount > 0;
}

// Used by routes/push.js's notifyLeadershipOfVpActivity() — every row with its owning
// user's role, so a subscription belonging to a since-demoted/deactivated user is
// filtered out here rather than at send time.
async function listLeadershipPushSubscriptions() {
  const { rows } = await getPool().query(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE u.role = 'leadership' AND u.is_active = true`
  );
  return rows;
}

// Used by routes/push.js's notifyUserOfNewChatMessage() — one specific recipient's
// subscriptions, same is_active guard as the leadership query above.
async function listPushSubscriptionsForUser(userId) {
  const { rows } = await getPool().query(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE ps.user_id = $1 AND u.is_active = true`,
    [userId]
  );
  return rows;
}

async function getAppConfig(key) {
  const { rows } = await getPool().query('SELECT value FROM app_config WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : null;
}

async function setAppConfig(key, value) {
  await getPool().query(
    `INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}

// ---------------------------------------------------------------------------
// Relationships tab's "Add activity" log (see routes/relationshipActivity.js)
// ---------------------------------------------------------------------------

async function addRelationshipActivity(relationshipKey, note, userId, nextMeetingDate) {
  const { rows } = await getPool().query(
    `INSERT INTO relationship_activities (relationship_key, note, next_meeting_date, created_by_user_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, relationship_key, note, next_meeting_date::text, created_by_user_id, created_at`,
    [relationshipKey, note, nextMeetingDate || null, userId]
  );
  return rows[0];
}

// One row per relationship_key — its single most recent activity — rather than full
// history, since the dashboard only ever shows "Last Activity", not a timeline.
// Includes ra.id (not previously selected) so the frontend can PATCH this exact row via
// updateRelationshipActivity() below when editing it, rather than only ever being able
// to add a new one.
async function listLatestRelationshipActivities() {
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (ra.relationship_key)
       ra.id, ra.relationship_key, ra.note, ra.next_meeting_date::text, ra.created_at, u.name AS created_by_name
     FROM relationship_activities ra
     LEFT JOIN users u ON u.id = ra.created_by_user_id
     ORDER BY ra.relationship_key, ra.created_at DESC`
  );
  return rows;
}

async function getRelationshipActivityById(id) {
  const { rows } = await getPool().query(
    `SELECT id, relationship_key, note, next_meeting_date::text, created_by_user_id, created_at
     FROM relationship_activities WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

// Edits an existing activity's note/next-meeting-date IN PLACE — used to fix a typo or
// correct a detail after the fact, open to every role that can add one (see
// routes/relationshipActivity.js's PATCH route; unlike relationships.js's owner/
// is_active fields, there's no leadership-only angle here, just a plain correction).
// Deliberately leaves created_by_user_id and created_at untouched — editing a note
// shouldn't reassign who originally logged it or when, same reasoning as
// updateRelationship() never touching a relationship's own owner/created fields.
// Includes created_by_name (via a join, same as listLatestRelationshipActivities) so the
// frontend can just drop this straight into its lastRelationshipActivities cache without
// having to separately preserve whatever name it had from an earlier load.
async function updateRelationshipActivity(id, { note, nextMeetingDate }) {
  const { rows } = await getPool().query(
    `WITH updated AS (
       UPDATE relationship_activities SET note = $1, next_meeting_date = $2
       WHERE id = $3
       RETURNING id, relationship_key, note, next_meeting_date::text, created_by_user_id, created_at
     )
     SELECT updated.*, u.name AS created_by_name
     FROM updated LEFT JOIN users u ON u.id = updated.created_by_user_id`,
    [note, nextMeetingDate || null, id]
  );
  return rows[0] || null;
}

// ---------------------------------------------------------------------------
// Business Reviews tab (see routes/businessUnits.js)
// ---------------------------------------------------------------------------

// Owner/Supporting Owner/Sales Rep names joined in here (not resolved client-side from a
// separate users list) so the frontend never has to cross-reference ids itself — same
// reasoning as listLatestRelationshipActivities' created_by_name join above.
async function listBusinessUnits() {
  const { rows } = await getPool().query(
    `SELECT bu.id, bu.name, bu.per_emp_cost_usd, bu.sort_order, bu.is_active,
            bu.owner_user_id, owner.name AS owner_name,
            bu.supporting_owner_user_id, supp.name AS supporting_owner_name,
            bu.sales_rep_user_id, rep.name AS sales_rep_name
     FROM business_units bu
     LEFT JOIN users owner ON owner.id = bu.owner_user_id
     LEFT JOIN users supp ON supp.id = bu.supporting_owner_user_id
     LEFT JOIN users rep ON rep.id = bu.sales_rep_user_id
     ORDER BY bu.sort_order ASC, bu.name ASC`
  );
  return rows;
}

async function getBusinessUnitById(id) {
  const { rows } = await getPool().query('SELECT * FROM business_units WHERE id = $1', [id]);
  return rows[0] || null;
}

async function createBusinessUnit({ name, ownerUserId, supportingOwnerUserId, salesRepUserId, perEmpCostUsd, sortOrder }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_units (name, owner_user_id, supporting_owner_user_id, sales_rep_user_id, per_emp_cost_usd, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [name, ownerUserId || null, supportingOwnerUserId || null, salesRepUserId || null, perEmpCostUsd || 0, sortOrder || 0]
  );
  return rows[0];
}

// CAUTION — not safe to call with a partial object the way some of this file's other
// COALESCE-based updates are. name/perEmpCostUsd/sortOrder/isActive do COALESCE to the
// existing value when omitted, but owner_user_id/supporting_owner_user_id/
// sales_rep_user_id are written directly (no COALESCE) — that's deliberate, since the
// route needs to be able to explicitly clear an owner to null — which means omitting
// one here sets it to null too, not "leave unchanged". routes/businessUnits.js's PATCH
// handler always resolves all three against the unit's current row before calling this;
// call this directly (e.g. from a one-off script) with ALL THREE or risk silently wiping
// an assignment, same mistake already made once while renaming a unit in this session.
async function updateBusinessUnit(id, { name, ownerUserId, supportingOwnerUserId, salesRepUserId, perEmpCostUsd, sortOrder, isActive }) {
  const { rows } = await getPool().query(
    `UPDATE business_units SET
       name = COALESCE($2, name),
       owner_user_id = $3,
       supporting_owner_user_id = $4,
       sales_rep_user_id = $5,
       per_emp_cost_usd = COALESCE($6, per_emp_cost_usd),
       sort_order = COALESCE($7, sort_order),
       is_active = COALESCE($8, is_active)
     WHERE id = $1
     RETURNING *`,
    [id, name || null, ownerUserId ?? null, supportingOwnerUserId ?? null, salesRepUserId ?? null, perEmpCostUsd ?? null, sortOrder ?? null, isActive ?? null]
  );
  return rows[0] || null;
}

// The shared, leadership-extendable category list — same list regardless of which
// business unit or month is being viewed.
async function listBusinessUnitCostCategories() {
  const { rows } = await getPool().query(
    'SELECT * FROM business_unit_cost_categories ORDER BY sort_order ASC, name ASC'
  );
  return rows;
}

async function createBusinessUnitCostCategory({ name, isCurrency, sortOrder }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_unit_cost_categories (name, is_currency, sort_order)
     VALUES ($1, $2, $3) RETURNING *`,
    [name, isCurrency !== false, sortOrder || 0]
  );
  return rows[0];
}

// Every category for the given (business_unit, month), LEFT JOINed against whatever
// item rows actually exist — a category with no item row yet for this month still shows
// up (planned/investment null, the frontend treats that as 0), rather than silently
// missing from the table until someone saves a value for it.
async function listBusinessUnitMonthlyCost(businessUnitId, yearMonth) {
  const { rows } = await getPool().query(
    `SELECT c.id AS category_id, c.name AS category_name, c.is_currency, c.sort_order,
            i.id AS item_id, i.planned, i.investment, i.updated_by_user_id, i.updated_at
     FROM business_unit_cost_categories c
     LEFT JOIN business_unit_monthly_cost_items i
       ON i.category_id = c.id AND i.business_unit_id = $1 AND i.year_month = $2
     ORDER BY c.sort_order ASC, c.name ASC`,
    [businessUnitId, yearMonth]
  );
  return rows;
}

// Same shape as listBusinessUnitMonthlyCost above (so the frontend table/KPI code needs
// no branching to render either), but summed across every month ever entered instead of
// filtered to one — backs the Business Reviews "All Time" toggle. Team Count is a
// headcount, not a dollar figure — summing it across months would read as nonsense (e.g.
// "60" for a steady 5-person team over a year), so non-currency categories average
// instead of sum while every currency category sums.
async function listBusinessUnitMonthlyCostAllTime(businessUnitId) {
  const { rows } = await getPool().query(
    `SELECT c.id AS category_id, c.name AS category_name, c.is_currency, c.sort_order,
            NULL::INTEGER AS item_id,
            CASE WHEN c.is_currency THEN COALESCE(SUM(i.planned), 0) ELSE COALESCE(AVG(i.planned), 0) END AS planned,
            CASE WHEN c.is_currency THEN COALESCE(SUM(i.investment), 0) ELSE COALESCE(AVG(i.investment), 0) END AS investment,
            NULL::INTEGER AS updated_by_user_id, NULL::TIMESTAMPTZ AS updated_at
     FROM business_unit_cost_categories c
     LEFT JOIN business_unit_monthly_cost_items i
       ON i.category_id = c.id AND i.business_unit_id = $1
     GROUP BY c.id, c.name, c.is_currency, c.sort_order
     ORDER BY c.sort_order ASC, c.name ASC`,
    [businessUnitId]
  );
  return rows;
}

async function upsertBusinessUnitMonthlyCostItem({ businessUnitId, categoryId, yearMonth, planned, investment, updatedByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_unit_monthly_cost_items (business_unit_id, category_id, year_month, planned, investment, updated_by_user_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (business_unit_id, category_id, year_month) DO UPDATE SET
       planned = EXCLUDED.planned, investment = EXCLUDED.investment,
       updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()
     RETURNING *`,
    [businessUnitId, categoryId, yearMonth, planned || 0, investment || 0, updatedByUserId]
  );
  return rows[0];
}

// entry_date is a DATE column — cast to ::text everywhere it's returned (same reasoning
// as relationship_activities.next_meeting_date above), otherwise node-pg hands back a JS
// Date object that serializes as a full ISO timestamp instead of a plain YYYY-MM-DD the
// frontend's <input type="date"> and table display both expect.
async function listBusinessUnitSalesLog(businessUnitId) {
  const { rows } = await getPool().query(
    `SELECT bsl.id, bsl.business_unit_id, bsl.entry_date::text, bsl.sales_pipeline, bsl.sales_closure, bsl.receipt,
            bsl.note, bsl.created_by_user_id, bsl.created_at, u.name AS created_by_name
     FROM business_unit_sales_log bsl
     LEFT JOIN users u ON u.id = bsl.created_by_user_id
     WHERE bsl.business_unit_id = $1
     ORDER BY bsl.entry_date DESC, bsl.id DESC`,
    [businessUnitId]
  );
  return rows;
}

async function getBusinessUnitSalesLogEntryById(id) {
  const { rows } = await getPool().query(
    'SELECT id, business_unit_id, entry_date::text, sales_pipeline, sales_closure, receipt, note, created_by_user_id, created_at FROM business_unit_sales_log WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function addBusinessUnitSalesLogEntry({ businessUnitId, entryDate, salesPipeline, salesClosure, receipt, note, createdByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_unit_sales_log (business_unit_id, entry_date, sales_pipeline, sales_closure, receipt, note, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, business_unit_id, entry_date::text, sales_pipeline, sales_closure, receipt, note, created_by_user_id, created_at`,
    [businessUnitId, entryDate, salesPipeline || 0, salesClosure || 0, receipt || 0, note || '', createdByUserId]
  );
  return rows[0];
}

async function deleteBusinessUnitSalesLogEntry(id) {
  const { rowCount } = await getPool().query('DELETE FROM business_unit_sales_log WHERE id = $1', [id]);
  return rowCount > 0;
}

// meeting_date is also a DATE column — same ::text casting as entry_date above.
async function listBusinessUnitMom(businessUnitId) {
  const { rows } = await getPool().query(
    `SELECT bm.id, bm.business_unit_id, bm.meeting_date::text, bm.notes, bm.created_by_user_id, bm.created_at, u.name AS created_by_name
     FROM business_unit_mom bm
     LEFT JOIN users u ON u.id = bm.created_by_user_id
     WHERE bm.business_unit_id = $1
     ORDER BY bm.meeting_date DESC, bm.id DESC`,
    [businessUnitId]
  );
  return rows;
}

async function getBusinessUnitMomById(id) {
  const { rows } = await getPool().query(
    'SELECT id, business_unit_id, meeting_date::text, notes, created_by_user_id, created_at FROM business_unit_mom WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function addBusinessUnitMom({ businessUnitId, meetingDate, notes, createdByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_unit_mom (business_unit_id, meeting_date, notes, created_by_user_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id, business_unit_id, meeting_date::text, notes, created_by_user_id, created_at`,
    [businessUnitId, meetingDate, notes, createdByUserId]
  );
  return rows[0];
}

// Same "correct in place, don't touch who/when originally logged it" reasoning as
// updateRelationshipActivity above.
async function updateBusinessUnitMom(id, { meetingDate, notes }) {
  const { rows } = await getPool().query(
    `UPDATE business_unit_mom SET meeting_date = $2, notes = $3 WHERE id = $1
     RETURNING id, business_unit_id, meeting_date::text, notes, created_by_user_id, created_at`,
    [id, meetingDate, notes]
  );
  return rows[0] || null;
}

// ---------------------------------------------------------------------------
// Business Reviews tab's "Action Plan" (see routes/businessUnits.js) — due_date is a
// DATE column, same ::text casting reasoning as entry_date/meeting_date above. Open
// items (is_done = false) sort first, then by due date — so what's still outstanding
// is always at the top regardless of how old or new it was logged.
// ---------------------------------------------------------------------------

async function listBusinessUnitActionItems(businessUnitId) {
  const { rows } = await getPool().query(
    `SELECT id, business_unit_id, action, assigned_to, due_date::text, is_done, created_by_user_id, created_at
     FROM business_unit_action_items
     WHERE business_unit_id = $1
     ORDER BY is_done ASC, due_date ASC NULLS LAST, id ASC`,
    [businessUnitId]
  );
  return rows;
}

async function getBusinessUnitActionItemById(id) {
  const { rows } = await getPool().query(
    'SELECT id, business_unit_id, action, assigned_to, due_date::text, is_done, created_by_user_id, created_at FROM business_unit_action_items WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function addBusinessUnitActionItem({ businessUnitId, action, assignedTo, dueDate, createdByUserId }) {
  const { rows } = await getPool().query(
    `INSERT INTO business_unit_action_items (business_unit_id, action, assigned_to, due_date, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, business_unit_id, action, assigned_to, due_date::text, is_done, created_by_user_id, created_at`,
    [businessUnitId, action, assignedTo || '', dueDate || null, createdByUserId]
  );
  return rows[0];
}

// isDone kept separate from the other 3 fields (action/assignedTo/dueDate) at the call
// site — ticking the checkbox shouldn't require re-sending the whole row, and vice
// versa — but this one function handles both since the UPDATE itself is identical either way.
async function updateBusinessUnitActionItem(id, { action, assignedTo, dueDate, isDone }) {
  const { rows } = await getPool().query(
    `UPDATE business_unit_action_items SET action = $2, assigned_to = $3, due_date = $4, is_done = $5
     WHERE id = $1
     RETURNING id, business_unit_id, action, assigned_to, due_date::text, is_done, created_by_user_id, created_at`,
    [id, action, assignedTo || '', dueDate || null, !!isDone]
  );
  return rows[0] || null;
}

async function deleteBusinessUnitActionItem(id) {
  const { rowCount } = await getPool().query('DELETE FROM business_unit_action_items WHERE id = $1', [id]);
  return rowCount > 0;
}

module.exports = {
  initDb,
  getPool,
  findUserByEmail,
  findUserById,
  createUser,
  listTeamMembers,
  updatePasswordHash,
  listUsers,
  updateUserRole,
  setUserActive,
  deleteUserPermanently,
  logImpersonation,
  toPublicUser,
  describeDb,
  createMessage,
  listConversations,
  listMessagesBetween,
  markThreadRead,
  listRelationships,
  getRelationshipById,
  createRelationship,
  setRelationshipActive,
  markRelationshipDealClosed,
  unmarkRelationshipDealClosed,
  updateRelationshipOwner,
  updateRelationship,
  listRelationshipMasters,
  addRelationshipActivity,
  listLatestRelationshipActivities,
  getRelationshipActivityById,
  updateRelationshipActivity,
  listVpTargets,
  upsertVpTarget,
  deleteVpTarget,
  listStarOfWeek,
  createStarOfWeek,
  updateStarOfWeek,
  deleteStarOfWeek,
  savePushSubscription,
  deletePushSubscriptionByEndpoint,
  listLeadershipPushSubscriptions,
  listPushSubscriptionsForUser,
  getAppConfig,
  setAppConfig,
  listBusinessUnits,
  getBusinessUnitById,
  createBusinessUnit,
  updateBusinessUnit,
  listBusinessUnitCostCategories,
  createBusinessUnitCostCategory,
  listBusinessUnitMonthlyCost,
  listBusinessUnitMonthlyCostAllTime,
  upsertBusinessUnitMonthlyCostItem,
  listBusinessUnitSalesLog,
  getBusinessUnitSalesLogEntryById,
  addBusinessUnitSalesLogEntry,
  deleteBusinessUnitSalesLogEntry,
  listBusinessUnitMom,
  getBusinessUnitMomById,
  addBusinessUnitMom,
  updateBusinessUnitMom,
  listBusinessUnitActionItems,
  getBusinessUnitActionItemById,
  addBusinessUnitActionItem,
  updateBusinessUnitActionItem,
  deleteBusinessUnitActionItem
};
