const express = require('express');
const { requireAuth, requireDataAccess } = require('../middleware/auth');
const {
  listBusinessUnits, getBusinessUnitById, createBusinessUnit, updateBusinessUnit,
  listBusinessUnitCostCategories, createBusinessUnitCostCategory,
  listBusinessUnitMonthlyCost, listBusinessUnitMonthlyCostAllTime, upsertBusinessUnitMonthlyCostItem,
  listBusinessUnitSalesLog, getBusinessUnitSalesLogEntryById, addBusinessUnitSalesLogEntry, deleteBusinessUnitSalesLogEntry,
  listBusinessUnitMom, getBusinessUnitMomById, addBusinessUnitMom, updateBusinessUnitMom,
  listBusinessUnitActionItems, getBusinessUnitActionItemById, addBusinessUnitActionItem, updateBusinessUnitActionItem, deleteBusinessUnitActionItem
} = require('../db');

// Business Reviews tab — COO-level recurring review meetings with each business unit's
// POC/VP. Enforced server-side below (not just hidden client-side):
//   READ — leadership sees every business unit; anyone else only the ones they're
//     actually named on (Owner, Supporting Owner, or Sales Rep) — see canReadUnit().
//   WRITE, three scopes:
//   - The business unit roster itself (name/owner/supporting owner/sales rep/per-EMP
//     cost) — leadership only, no owner exception. Doubles as the "manage business
//     units" surface until a dedicated Admin screen exists.
//   - The monthly cost/investment block (both Planned and the "Investment" actual-spend
//     side) + the sales log + MOM + the action plan — that unit's own owner_user_id
//     specifically, or leadership (Supporting Owner/Sales Rep can read but not write —
//     display-only context). Originally cost/investment was leadership-only; opened up
//     to the unit's own owner per explicit follow-up request so VPs can keep their own
//     unit's numbers current without waiting on leadership.
const MAX_NOTE_LENGTH = 4000;

const router = express.Router();
router.use(requireAuth);
router.use(requireDataAccess('businessReviews'));

function isLeadership(req) {
  return req.user.role === 'leadership';
}

async function loadUnitOr404(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!id) { res.status(400).json({ error: 'Invalid business unit id' }); return null; }
  const unit = await getBusinessUnitById(id);
  if (!unit) { res.status(404).json({ error: 'Business unit not found' }); return null; }
  return unit;
}

function isUnitOwner(req, unit) {
  return !!unit.owner_user_id && unit.owner_user_id === req.user.id;
}

// Read access, per explicit request — leadership sees every business unit; anyone else
// only the ones they're actually named on (Owner, Supporting Owner, or Sales Rep), same
// distinction write access already draws for Owner specifically. Checked server-side
// (not just left to the frontend to hide), since this is real internal cost/sales data
// across units, not something to hand over the wire to someone just because they have
// the tab at all.
function canReadUnit(req, unit) {
  if (isLeadership(req)) return true;
  const uid = req.user.id;
  return unit.owner_user_id === uid || unit.supporting_owner_user_id === uid || unit.sales_rep_user_id === uid;
}

// ---- Roster ----

router.get('/', async (req, res) => {
  try {
    const units = await listBusinessUnits();
    const visible = isLeadership(req)
      ? units
      : units.filter(u => u.owner_user_id === req.user.id || u.supporting_owner_user_id === req.user.id || u.sales_rep_user_id === req.user.id);
    res.json({ units: visible });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load business units', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  if (!isLeadership(req)) return res.status(403).json({ error: 'Only leadership can add a business unit.' });
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const unit = await createBusinessUnit({
      name,
      ownerUserId: req.body.ownerUserId || null,
      supportingOwnerUserId: req.body.supportingOwnerUserId || null,
      salesRepUserId: req.body.salesRepUserId || null,
      perEmpCostUsd: Number(req.body.perEmpCostUsd) || 0,
      sortOrder: Number(req.body.sortOrder) || 0
    });
    res.json({ unit });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create business unit', detail: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  if (!isLeadership(req)) return res.status(403).json({ error: 'Only leadership can edit a business unit.' });
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  const body = req.body || {};
  try {
    const updated = await updateBusinessUnit(unit.id, {
      name: body.name !== undefined ? String(body.name).trim() : null,
      ownerUserId: body.ownerUserId !== undefined ? (body.ownerUserId || null) : unit.owner_user_id,
      supportingOwnerUserId: body.supportingOwnerUserId !== undefined ? (body.supportingOwnerUserId || null) : unit.supporting_owner_user_id,
      salesRepUserId: body.salesRepUserId !== undefined ? (body.salesRepUserId || null) : unit.sales_rep_user_id,
      perEmpCostUsd: body.perEmpCostUsd !== undefined ? Number(body.perEmpCostUsd) : null,
      sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : null,
      isActive: body.isActive !== undefined ? !!body.isActive : null
    });
    res.json({ unit: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update business unit', detail: err.message });
  }
});

// ---- Cost categories — a shared, leadership-extendable list (Team Count, Subscription,
// Marketing, Travel, Other Expense, Infra, and whatever leadership adds later) rather
// than fixed columns, so a brand-new category doesn't need a code change. ----

router.get('/cost-categories', async (req, res) => {
  try {
    const categories = await listBusinessUnitCostCategories();
    res.json({ categories });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load cost categories', detail: err.message });
  }
});

router.post('/cost-categories', async (req, res) => {
  if (!isLeadership(req)) return res.status(403).json({ error: 'Only leadership can add a cost category.' });
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const categories = await listBusinessUnitCostCategories();
    const category = await createBusinessUnitCostCategory({
      name,
      isCurrency: req.body.isCurrency !== false,
      sortOrder: categories.length
    });
    res.json({ category });
  } catch (err) {
    if (err.message && err.message.includes('duplicate key')) return res.status(400).json({ error: `"${name}" already exists.` });
    res.status(500).json({ error: 'Failed to add cost category', detail: err.message });
  }
});

// ---- Monthly cost/investment — that unit's own owner, or leadership (same write scope
// as the sales log/MOM/action plan below — the per-EMP-cost figure and the roster/
// ownership assignment above this stay leadership-only, but the month-by-month
// planned/investment numbers are the unit owner's own data to keep current) ----

router.get('/:id/monthly-cost', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!canReadUnit(req, unit)) return res.status(403).json({ error: 'You do not have access to this business unit.' });
  const yearMonth = String(req.query.yearMonth || '').trim();
  if (yearMonth !== 'all' && !/^\d{4}-\d{2}$/.test(yearMonth)) return res.status(400).json({ error: 'yearMonth must look like 2026-10, or "all"' });
  try {
    const rows = yearMonth === 'all'
      ? await listBusinessUnitMonthlyCostAllTime(unit.id)
      : await listBusinessUnitMonthlyCost(unit.id, yearMonth);
    res.json({ rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load monthly cost', detail: err.message });
  }
});

router.post('/:id/monthly-cost', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can edit cost/investment figures.' });
  }
  const yearMonth = String((req.body && req.body.yearMonth) || '').trim();
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) return res.status(400).json({ error: 'yearMonth must look like 2026-10' });
  const categoryId = parseInt(req.body && req.body.categoryId, 10);
  if (!categoryId) return res.status(400).json({ error: 'categoryId is required' });
  const num = (v) => { const n = Number(v); return isNaN(n) ? 0 : n; };
  try {
    const item = await upsertBusinessUnitMonthlyCostItem({
      businessUnitId: unit.id, categoryId, yearMonth,
      planned: num(req.body.planned), investment: num(req.body.investment),
      updatedByUserId: req.user.id
    });
    res.json({ item });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save monthly cost', detail: err.message });
  }
});

// ---- Sales log — that unit's owner, or leadership ----

router.get('/:id/sales-log', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!canReadUnit(req, unit)) return res.status(403).json({ error: 'You do not have access to this business unit.' });
  try {
    const entries = await listBusinessUnitSalesLog(unit.id);
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load sales log', detail: err.message });
  }
});

router.post('/:id/sales-log', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can log a sales entry.' });
  }
  const entryDate = String((req.body && req.body.entryDate) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return res.status(400).json({ error: 'entryDate must be a valid date' });
  const b = req.body || {};
  const num = (v) => { const n = Number(v); return isNaN(n) ? 0 : n; };
  const note = String(b.note || '').trim();
  if (note.length > MAX_NOTE_LENGTH) return res.status(400).json({ error: `Note is too long (max ${MAX_NOTE_LENGTH} characters)` });
  try {
    const entry = await addBusinessUnitSalesLogEntry({
      businessUnitId: unit.id, entryDate,
      salesPipeline: num(b.salesPipeline), salesClosure: num(b.salesClosure), receipt: num(b.receipt),
      note, createdByUserId: req.user.id
    });
    res.json({ entry: { ...entry, created_by_name: req.user.name } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to add sales log entry', detail: err.message });
  }
});

router.delete('/:id/sales-log/:entryId', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can remove a sales entry.' });
  }
  const entryId = parseInt(req.params.entryId, 10);
  if (!entryId) return res.status(400).json({ error: 'Invalid entry id' });
  try {
    const entry = await getBusinessUnitSalesLogEntryById(entryId);
    if (!entry || entry.business_unit_id !== unit.id) return res.status(404).json({ error: 'Entry not found' });
    await deleteBusinessUnitSalesLogEntry(entryId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove sales log entry', detail: err.message });
  }
});

// ---- MOM (Minutes of Meeting) — permanent history, that unit's owner or leadership to
// add, original author or leadership to correct ----

router.get('/:id/mom', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!canReadUnit(req, unit)) return res.status(403).json({ error: 'You do not have access to this business unit.' });
  try {
    const entries = await listBusinessUnitMom(unit.id);
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load MOM history', detail: err.message });
  }
});

router.post('/:id/mom', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can add a MOM entry.' });
  }
  const meetingDate = String((req.body && req.body.meetingDate) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meetingDate)) return res.status(400).json({ error: 'meetingDate must be a valid date' });
  const notes = String((req.body && req.body.notes) || '').trim();
  if (!notes) return res.status(400).json({ error: 'notes is required' });
  if (notes.length > MAX_NOTE_LENGTH) return res.status(400).json({ error: `Notes are too long (max ${MAX_NOTE_LENGTH} characters)` });
  try {
    const entry = await addBusinessUnitMom({ businessUnitId: unit.id, meetingDate, notes, createdByUserId: req.user.id });
    res.json({ entry: { ...entry, created_by_name: req.user.name } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to add MOM entry', detail: err.message });
  }
});

router.patch('/:id/mom/:entryId', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  const entryId = parseInt(req.params.entryId, 10);
  if (!entryId) return res.status(400).json({ error: 'Invalid entry id' });
  try {
    const existing = await getBusinessUnitMomById(entryId);
    if (!existing || existing.business_unit_id !== unit.id) return res.status(404).json({ error: 'MOM entry not found' });
    if (!isLeadership(req) && existing.created_by_user_id !== req.user.id) {
      return res.status(403).json({ error: 'Only who logged this entry (or leadership) can correct it.' });
    }
    const meetingDate = String((req.body && req.body.meetingDate) || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(meetingDate)) return res.status(400).json({ error: 'meetingDate must be a valid date' });
    const notes = String((req.body && req.body.notes) || '').trim();
    if (!notes) return res.status(400).json({ error: 'notes is required' });
    if (notes.length > MAX_NOTE_LENGTH) return res.status(400).json({ error: `Notes are too long (max ${MAX_NOTE_LENGTH} characters)` });
    const entry = await updateBusinessUnitMom(entryId, { meetingDate, notes });
    res.json({ entry });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update MOM entry', detail: err.message });
  }
});

// ---- Action Plan (Action / Assigned To / Due Date) — same write scope as the sales
// log/MOM: that unit's own owner_user_id, or leadership. assignedTo is free text (not
// every name here is a registered account), dueDate is optional. ----

router.get('/:id/action-items', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!canReadUnit(req, unit)) return res.status(403).json({ error: 'You do not have access to this business unit.' });
  try {
    const items = await listBusinessUnitActionItems(unit.id);
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load action plan', detail: err.message });
  }
});

router.post('/:id/action-items', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can add an action item.' });
  }
  const action = String((req.body && req.body.action) || '').trim();
  if (!action) return res.status(400).json({ error: 'action is required' });
  if (action.length > MAX_NOTE_LENGTH) return res.status(400).json({ error: `Action is too long (max ${MAX_NOTE_LENGTH} characters)` });
  const dueDate = String((req.body && req.body.dueDate) || '').trim();
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return res.status(400).json({ error: 'dueDate must be a valid date' });
  try {
    const item = await addBusinessUnitActionItem({
      businessUnitId: unit.id, action, assignedTo: String((req.body && req.body.assignedTo) || '').trim(),
      dueDate: dueDate || null, createdByUserId: req.user.id
    });
    res.json({ item });
  } catch (err) {
    res.status(500).json({ error: 'Failed to add action item', detail: err.message });
  }
});

router.patch('/:id/action-items/:itemId', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can edit an action item.' });
  }
  const itemId = parseInt(req.params.itemId, 10);
  if (!itemId) return res.status(400).json({ error: 'Invalid item id' });
  try {
    const existing = await getBusinessUnitActionItemById(itemId);
    if (!existing || existing.business_unit_id !== unit.id) return res.status(404).json({ error: 'Action item not found' });
    const b = req.body || {};
    // Every field falls back to the existing row — ticking just the "done" checkbox
    // shouldn't require resending the action text/assignee/date, and vice versa.
    const action = b.action !== undefined ? String(b.action).trim() : existing.action;
    if (!action) return res.status(400).json({ error: 'action is required' });
    const dueDate = b.dueDate !== undefined ? String(b.dueDate).trim() : (existing.due_date || '');
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return res.status(400).json({ error: 'dueDate must be a valid date' });
    const item = await updateBusinessUnitActionItem(itemId, {
      action,
      assignedTo: b.assignedTo !== undefined ? String(b.assignedTo).trim() : existing.assigned_to,
      dueDate: dueDate || null,
      isDone: b.isDone !== undefined ? !!b.isDone : existing.is_done
    });
    res.json({ item });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update action item', detail: err.message });
  }
});

router.delete('/:id/action-items/:itemId', async (req, res) => {
  const unit = await loadUnitOr404(req, res);
  if (!unit) return;
  if (!isLeadership(req) && !isUnitOwner(req, unit)) {
    return res.status(403).json({ error: 'Only this business unit\'s owner (or leadership) can remove an action item.' });
  }
  const itemId = parseInt(req.params.itemId, 10);
  if (!itemId) return res.status(400).json({ error: 'Invalid item id' });
  try {
    const existing = await getBusinessUnitActionItemById(itemId);
    if (!existing || existing.business_unit_id !== unit.id) return res.status(404).json({ error: 'Action item not found' });
    await deleteBusinessUnitActionItem(itemId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove action item', detail: err.message });
  }
});

module.exports = router;
