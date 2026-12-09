const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { listVpTargets, upsertVpTarget, deleteVpTarget } = require('../db');
const { notifyLeadershipOfVpActivity } = require('./push');

// Goal tab / VP Board's per-VP quarterly targets — DB-backed rather than the
// published-Google-Sheet design originally planned (that sheet was never actually set
// up). Reads are open to any logged-in user (target figures aren't more sensitive than
// the Achieved/Pipeline numbers already shown broadly on the Goal tab); setting or
// deleting a target is leadership-only OR the VP setting their OWN target (see
// VP_CANONICAL_NAME_BY_EMAIL below) — checked per-route here rather than via
// requireDataAccess, since every role with the "goal" tab needs read access but not
// everyone should be able to set just anyone's official target.
const MAX_FIELD_LENGTH = 191;

// Explicit email -> canonical VP name map (the SAME canonical strings dashboard.html's
// CANONICAL_DELIVERY_HEADS/SALES_VP_NAMES use, e.g. "Gagandeep Singh" the login name is
// "Gagan" the canonical target/achieved-rollup name) — deliberately a hardcoded,
// verified map rather than fuzzy name-matching, since this gates who can set a real
// revenue target, not just a display label. A VP account not listed here can still view
// every target (reads are open to all) but can't self-service set one until added.
const VP_CANONICAL_NAME_BY_EMAIL = {
  'aneesh.sharma@antiersolutions.com': 'Aneesh',
  'deepak.sharma@antiersolutions.com': 'Deepak',
  'gagandeep@antiersolutions.com': 'Gagan',
  'hardeep.singh@antiersolutions.com': 'Hardeep',
  'karan.bhai@antiersolutions.com': 'Karan Bhai',
  'karan.chopra@antiersolutions.com': 'Karan Chopra',
  'nikhil.uppal@antiersolutions.com': 'Nikhil',
  'swati.rana@antiersolutions.com': 'Swati',
  'vivek.aggarwal@antiersolutions.com': 'Vivek',
  'dev.junas@antiersolutions.com': 'Devender',
  'daljinder.s.uberoi@antiersolutions.com': 'Daljinder',
  'gaurav.sahni@antiersolutions.com': 'Gaurav Sahni',
  'nitin.sokhey@antiersolutions.com': 'Nitin Sokhey'
};

const router = express.Router();
router.use(requireAuth);

// Tells the frontend whether the logged-in user is a mapped VP who can self-service
// their own target (and which canonical name to lock the "+ Set Goal Target" form's VP
// Name field to) — leadership gets null here since they pick any VP name freely instead.
router.get('/me', (req, res) => {
  res.json({ vpName: req.user.role === 'leadership' ? null : (VP_CANONICAL_NAME_BY_EMAIL[req.user.email] || null) });
});

router.get('/', async (req, res) => {
  try {
    const targets = await listVpTargets();
    res.json({ targets });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load VP targets', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  const body = req.body || {};
  const vpName = String(body.vpName || '').trim();
  const ownVpName = VP_CANONICAL_NAME_BY_EMAIL[req.user.email];
  const isOwnTarget = ownVpName && ownVpName.toLowerCase() === vpName.toLowerCase();
  if (req.user.role !== 'leadership' && !isOwnTarget) {
    return res.status(403).json({ error: 'You can only set your own Goal Target — leadership can set anyone\'s.' });
  }
  const fiscalYear = String(body.fiscalYear || '').trim();
  if (!vpName || !fiscalYear) return res.status(400).json({ error: 'VP name and fiscal year are required' });
  if (vpName.length > MAX_FIELD_LENGTH) return res.status(400).json({ error: 'VP name is too long' });
  if (!/^\d{4}-\d{4}$/.test(fiscalYear)) return res.status(400).json({ error: 'Fiscal year must look like 2026-2027' });

  const toNum = (v) => {
    const n = Number(v);
    return isNaN(n) || n < 0 ? 0 : n;
  };
  // Leadership keeps typing plain ₹ lakhs/crores (how this always worked); a
  // non-leadership VP setting their own target defaults to USD instead — same rule as
  // Relationships' value_currency. Passing undefined (not a literal 'INR') for leadership
  // lets db.js's COALESCE leave an EXISTING target's currency untouched instead of
  // silently flipping a VP's own USD entry to INR just because leadership opened the
  // edit form; a non-leadership save always re-stamps to 'USD' on every save.
  const valueCurrency = req.user.role === 'leadership' ? undefined : 'USD';
  try {
    const unit = body.unit === 'crores' ? 'crores' : 'lakhs';
    const q1 = toNum(body.q1), q2 = toNum(body.q2), q3 = toNum(body.q3), q4 = toNum(body.q4);
    const target = await upsertVpTarget({ vpName, fiscalYear, q1, q2, q3, q4, unit, valueCurrency, createdByUserId: req.user.id });
    res.json({ target });
    const isUsd = target.value_currency === 'USD';
    const unitLabel = unit === 'crores' ? 'Cr' : 'L';
    const fmtQ = (v) => isUsd ? `$${v.toLocaleString('en-US')}` : `₹${v}${unitLabel}`;
    const total = q1 + q2 + q3 + q4;
    notifyLeadershipOfVpActivity(
      req.user, 'Goal Target set',
      `${req.user.name} set the ${fiscalYear} Goal Target for ${vpName} — Q1: ${fmtQ(q1)}, Q2: ${fmtQ(q2)}, Q3: ${fmtQ(q3)}, Q4: ${fmtQ(q4)} (Total: ${fmtQ(total)})`
    ).catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to save VP target', detail: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can delete VP targets.' });
  }
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid target id' });
  try {
    const deleted = await deleteVpTarget(id);
    if (!deleted) return res.status(404).json({ error: 'Target not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete VP target', detail: err.message });
  }
});

module.exports = router;
