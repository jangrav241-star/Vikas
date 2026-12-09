const express = require('express');
const { requireAuth, requireDataAccess } = require('../middleware/auth');
const { listRelationships, getRelationshipById, createRelationship, setRelationshipActive, markRelationshipDealClosed, unmarkRelationshipDealClosed, updateRelationshipOwner, updateRelationship, listRelationshipMasters } = require('../db');
const { notifyLeadershipOfVpActivity } = require('./push');

// Relationships tab's data — used to live in a published Google Sheet (read-only,
// hierarchy of tables parsed client-side, see the now-removed parseRelationshipsSheet())
// but that's been fully migrated into Postgres (see scripts/migrateRelationshipsFromSheet.js)
// so relationships can be created here directly, not just viewed. Same access gate as
// before ("relationships" data key in config/accessMap.js) — anyone who can see the tab
// can also add a new one. Deactivating is narrower — leadership only (checked per-route
// below, not via requireDataAccess, since every hierarchy-visible role also has the
// "relationships" data key). There's no hard-delete route (there used to be one) — a
// relationship being marked inactive is reversible and keeps its Add Activity history,
// same reasoning as users.is_active in db.js.
const MAX_FIELD_LENGTH = 500;

// camelCase to match the shape dashboard.html's renderRelationships() already expects
// (originally produced by the now-removed parseRelationshipsSheet()).
function toClientShape(r){
  return {
    id: r.id, name: r.name, sharedBy: r.shared_by, type: r.type,
    targetOutcome: r.target_outcome, relationshipGoal: r.relationship_goal || '', owner: r.owner,
    financialValue: r.financial_value === null || r.financial_value === undefined ? null : Number(r.financial_value),
    status: r.status, isInternal: r.is_internal, isActive: r.is_active, category: r.category || '',
    valueCurrency: r.value_currency === 'USD' ? 'USD' : 'INR', phone: r.phone || '',
    // Only listRelationships() joins to users for this name — create/edit/reassign/
    // active-toggle RETURNING rows don't, so this comes back undefined there, which is
    // fine: the frontend always re-fetches via listRelationships() right after any of
    // those anyway (see loadRelationships() in dashboard.html), so the table itself
    // never actually renders this undefined gap.
    statusUpdatedAt: r.status_updated_at || null, statusUpdatedByName: r.status_updated_by_name || null,
    dealClosedAt: r.deal_closed_at || null
  };
}

// Renamed from the original EC (End Customer) / EP (External Partner) — existing rows
// are migrated to these codes in a one-time DB update rather than kept around as
// permanent legacy aliases, so there's only ever one current code per concept.
const VALID_CATEGORIES = new Set(['KAM', 'CP', 'JV']);
const REL_CATEGORY_LABELS = { KAM: 'KAM (Key Account Manager)', CP: 'CP (Channel Partner)', JV: 'JV (JV Partner)', '': 'Yet to decide' };

// LTV/Short Term Goal are stored in whichever currency the relationship was CREATED in
// (value_currency — INR for leadership, USD for everyone else, see the POST route
// below) — just a readable figure for the notification text, no live exchange-rate
// conversion needed server-side. Returns null for blank/non-numeric values (the Short
// Term Goal column held free text before it became numeric-only, so a legacy value
// might not parse) so callers can fall back to "-" instead of showing "$NaN".
function fmtRelMoneyForNotify(raw, currency) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!isFinite(n)) return null;
  return currency === 'USD' ? `$${n.toLocaleString('en-US')}` : `Rs${n.toLocaleString('en-IN')}`;
}

// Used by both POST (describe the new relationship's starting details) and PATCH
// (describe exactly what changed) below, so the push notification leadership sees says
// something like `Status: "Awaiting signature" -> "Closed - Won"` instead of just
// "X updated a relationship" with no indication of what actually changed.
function diffRelationshipChanges(before, after) {
  const changes = [];
  // Unlike before, value_currency can now actually differ here — a non-leadership
  // editor re-stamps it to USD on every save (see routes/relationships.js's PATCH route
  // and db.js's updateRelationship), so the "before" figure is formatted under
  // whatever currency it was ACTUALLY saved under, and "after" under the (possibly new)
  // one, rather than assuming both sides match.
  if (before.name !== after.name) changes.push(`Name: "${before.name}" -> "${after.name}"`);
  const beforeCat = REL_CATEGORY_LABELS[before.category || ''] || before.category;
  const afterCat = REL_CATEGORY_LABELS[after.category || ''] || after.category;
  if ((before.category || '') !== (after.category || '')) changes.push(`Type: ${beforeCat} -> ${afterCat}`);
  if ((before.status || '') !== (after.status || '')) changes.push(`Status: "${before.status || '—'}" -> "${after.status || '—'}"`);
  if (String(before.target_outcome || '') !== String(after.target_outcome || '')) {
    changes.push(`Short Term Goal: ${fmtRelMoneyForNotify(before.target_outcome, before.value_currency) || before.target_outcome || '—'} -> ${fmtRelMoneyForNotify(after.target_outcome, after.value_currency) || after.target_outcome || '—'}`);
  }
  if (String(before.relationship_goal || '') !== String(after.relationship_goal || '')) {
    changes.push(`Goal of Relationship: "${before.relationship_goal || '—'}" -> "${after.relationship_goal || '—'}"`);
  }
  const beforeVal = before.financial_value != null ? Number(before.financial_value) : null;
  const afterVal = after.financial_value != null ? Number(after.financial_value) : null;
  if (beforeVal !== afterVal) changes.push(`LTV: ${fmtRelMoneyForNotify(beforeVal, before.value_currency) || '—'} -> ${fmtRelMoneyForNotify(afterVal, after.value_currency) || '—'}`);
  if ((before.shared_by || '') !== (after.shared_by || '')) changes.push(`Shared By: "${before.shared_by || '—'}" -> "${after.shared_by || '—'}"`);
  if ((before.phone || '') !== (after.phone || '')) changes.push(`Phone: "${before.phone || '—'}" -> "${after.phone || '—'}"`);
  return changes;
}

// Shared by POST (create) and PATCH /:id (edit) below — both accept the same field
// shape, just with owner required for create only (edit never touches owner — see
// PATCH /:id/owner instead). "Type" (KAM/CP/JV) is always optional — leaving it blank
// means "Yet to decide", a legitimate third state rather than a missing value, so
// nothing here forces a choice on create.
function parseRelationshipFields(body, { requireName }) {
  const name = String(body.name || '').trim();
  if (requireName && !name) return { error: 'Relationship Name is required' };

  const category = String(body.category || '').trim().toUpperCase();
  if (category && !VALID_CATEGORIES.has(category)) {
    return { error: 'Type must be KAM, CP, or JV' };
  }

  const fields = {
    name,
    sharedBy: String(body.sharedBy || '').trim(),
    type: String(body.type || '').trim(),
    status: String(body.status || '').trim(),
    relationshipGoal: String(body.relationshipGoal || '').trim()
  };
  for (const [key, val] of Object.entries(fields)) {
    if (val.length > MAX_FIELD_LENGTH) {
      return { error: `${key} is too long (max ${MAX_FIELD_LENGTH} characters)` };
    }
  }
  // Short Term Goal used to be free text; it's a number now (₹, matching LTV) — still
  // stored in the TEXT column as-is (no migration needed), just validated as numeric
  // before it gets there.
  const targetOutcomeRaw = String(body.targetOutcome || '').trim();
  if (targetOutcomeRaw && isNaN(Number(targetOutcomeRaw))) {
    return { error: 'Short Term Goal must be a number' };
  }
  let financialValue = null;
  if (body.financialValue !== undefined && body.financialValue !== null && String(body.financialValue).trim() !== '') {
    const n = Number(body.financialValue);
    if (isNaN(n)) return { error: 'LTV (Life Time Value) must be a number' };
    financialValue = n;
  }
  // Loose validation — just enough to catch obvious typos before it's stored as the
  // basis for a wa.me/<digits> WhatsApp deep link (see fmtPhoneForWhatsApp below).
  // Free text otherwise (spaces/dashes/parens as typed), since this is display/contact
  // info, not a value anything downstream parses as a number.
  const phone = String(body.phone || '').trim();
  if (phone && phone.length > 32) return { error: 'Phone number is too long (max 32 characters)' };
  if (phone && !/^[+\d][\d\s().-]{4,30}$/.test(phone)) {
    return { error: 'Phone number looks invalid — use digits, spaces, +, -, (), e.g. +91 98765 43210' };
  }
  return { fields: { ...fields, targetOutcome: targetOutcomeRaw, financialValue, category, phone } };
}

const router = express.Router();
router.use(requireAuth);
router.use(requireDataAccess('relationships'));

router.get('/', async (req, res) => {
  try {
    const [rows, masterRows] = await Promise.all([listRelationships(), listRelationshipMasters()]);
    const relationships = rows.map(toClientShape);
    const masters = masterRows.map(m => ({ master: m.master_name, branches: m.branches || [] }));
    res.json({ relationships, masters });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load relationships', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  const body = req.body || {};
  const { error, fields } = parseRelationshipFields(body, { requireName: true });
  if (error) return res.status(400).json({ error });
  const owner = String(body.owner || '').trim();
  if (owner.length > MAX_FIELD_LENGTH) return res.status(400).json({ error: `Owner is too long (max ${MAX_FIELD_LENGTH} characters)` });

  // LTV/Short Term Goal default to the currency of whoever's entering them — leadership
  // keeps typing plain INR (how this always worked), but anyone else's own figures are
  // USD by default instead (per request). Stored once on the row and immutable after
  // that — see db.js's updateRelationship comment for why.
  const valueCurrency = req.user.role === 'leadership' ? 'INR' : 'USD';

  try {
    const r = await createRelationship({ ...fields, owner, isInternal: false, valueCurrency, createdByUserId: req.user.id });
    res.json({ relationship: toClientShape(r) });
    const details = [
      `Owner: ${r.owner || 'Unassigned'}`,
      `Type: ${REL_CATEGORY_LABELS[r.category || ''] || r.category}`,
      r.status ? `Status: "${r.status}"` : null,
      fmtRelMoneyForNotify(r.target_outcome, r.value_currency) ? `Short Term Goal: ${fmtRelMoneyForNotify(r.target_outcome, r.value_currency)}` : null,
      fmtRelMoneyForNotify(r.financial_value, r.value_currency) ? `LTV: ${fmtRelMoneyForNotify(r.financial_value, r.value_currency)}` : null,
      r.relationship_goal ? `Goal of Relationship: "${r.relationship_goal}"` : null
    ].filter(Boolean).join(', ');
    notifyLeadershipOfVpActivity(req.user, 'New PLG relationship added', `${req.user.name} added "${r.name}" — ${details}`).catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to create relationship', detail: err.message });
  }
});

// General field edit — same access as create (anyone who can see the tab), not
// leadership-restricted like /:id/active and /:id/owner below. Deliberately can't touch
// owner, is_active, or is_internal — those go through their own dedicated routes.
router.patch('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid relationship id' });
  const { error, fields } = parseRelationshipFields(req.body || {}, { requireName: true });
  if (error) return res.status(400).json({ error });
  // A non-leadership editor always re-stamps the row to USD — matching the "$ USD"
  // badge the edit form shows them (see dashboard.html's openEditRelationshipModal) —
  // regardless of what currency the row was in before. This also covers every
  // relationship that existed before value_currency did (defaulted to INR by the
  // migration), which would otherwise show a VP a "$" label while quietly still saving
  // and displaying their number as INR. Leadership passes undefined, which db.js's
  // updateRelationship leaves alone via COALESCE — leadership touching a VP's
  // relationship shouldn't flip its currency just because they opened the edit form.
  const valueCurrency = req.user.role === 'leadership' ? undefined : 'USD';
  try {
    const before = await getRelationshipById(id);
    const updated = await updateRelationship(id, { ...fields, valueCurrency, editorUserId: req.user.id });
    if (!updated) return res.status(404).json({ error: 'Relationship not found' });
    res.json({ relationship: toClientShape(updated) });
    const changes = before ? diffRelationshipChanges(before, updated) : [];
    const changeText = changes.length ? changes.join('; ') : 'no field values actually changed';
    notifyLeadershipOfVpActivity(req.user, 'PLG relationship updated', `${req.user.name} edited "${updated.name}" — ${changeText}`).catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to update relationship', detail: err.message });
  }
});

// Same broad access as the generic PATCH /:id above (not leadership-restricted) — anyone
// who can see/edit a relationship can mark its deal closed, same as "+ Add update". This
// is what the Star Activities board's "Deals Closed" sections read (see
// renderStarActivities() in dashboard.html) — owner + deal name + financial value, no
// separate manual entry needed for a win that's already tracked here.
router.patch('/:id/close-deal', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid relationship id' });
  try {
    const updated = await markRelationshipDealClosed(id, req.user.id);
    if (!updated) return res.status(404).json({ error: 'Relationship not found' });
    res.json({ relationship: toClientShape(updated) });
    const valueText = updated.financial_value != null ? ` worth ${updated.value_currency === 'USD' ? '$' : '₹'}${Number(updated.financial_value).toLocaleString()}` : '';
    notifyLeadershipOfVpActivity(req.user, 'Deal closed!', `${req.user.name} marked "${updated.name}" (owner: ${updated.owner || 'unassigned'}) as a closed deal${valueText}.`).catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark deal closed', detail: err.message });
  }
});

// Undo path for a deal marked closed by mistake — same broad access as /:id/close-deal
// above (anyone who can see/edit the relationship), since it's just the reverse of that
// same action, not a more sensitive operation.
router.patch('/:id/reopen-deal', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid relationship id' });
  try {
    const updated = await unmarkRelationshipDealClosed(id);
    if (!updated) return res.status(404).json({ error: 'Relationship not found' });
    res.json({ relationship: toClientShape(updated) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reopen deal', detail: err.message });
  }
});

router.patch('/:id/active', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can change a relationship\'s active status' });
  }
  const id = parseInt(req.params.id, 10);
  const isActive = !!(req.body && req.body.isActive);
  if (!id) return res.status(400).json({ error: 'Invalid relationship id' });
  try {
    const updated = await setRelationshipActive(id, isActive);
    if (!updated) return res.status(404).json({ error: 'Relationship not found' });
    res.json({ relationship: toClientShape(updated) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update relationship', detail: err.message });
  }
});

// Reassigning ownership (leadership only, same reasoning as /:id/active above — every
// hierarchy-visible role has the "relationships" data key, but changing who's
// accountable for a relationship is narrower than just viewing/adding one).
router.patch('/:id/owner', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can reassign a relationship\'s owner' });
  }
  const id = parseInt(req.params.id, 10);
  const owner = String((req.body && req.body.owner) || '').trim();
  if (!id) return res.status(400).json({ error: 'Invalid relationship id' });
  if (!owner) return res.status(400).json({ error: 'Owner is required' });
  if (owner.length > MAX_FIELD_LENGTH) return res.status(400).json({ error: `Owner is too long (max ${MAX_FIELD_LENGTH} characters)` });
  try {
    const updated = await updateRelationshipOwner(id, owner);
    if (!updated) return res.status(404).json({ error: 'Relationship not found' });
    res.json({ relationship: toClientShape(updated) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reassign relationship', detail: err.message });
  }
});

module.exports = router;
