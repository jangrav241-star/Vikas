const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { listStarOfWeek, createStarOfWeek, updateStarOfWeek, deleteStarOfWeek } = require('../db');

// Star Activities tab's manually-curated spotlight — a BDM/VP who closed a notable
// deal, partnership, or channel win that week. Free-text, not derived from booking
// data (see db.js's star_of_week table comment for why). Reads are open to any logged-
// in user (same spirit as vp_targets — this is motivational content, not sensitive
// data); only leadership can add, edit, or remove an entry.
const MAX_NAME_LENGTH = 191;
const MAX_ACHIEVEMENTS_LENGTH = 2000;

// Shared by POST (create) and PATCH (edit) — same fields, same rules either way.
function parseStarOfWeekFields(body) {
  const personName = String((body && body.personName) || '').trim();
  const designation = String((body && body.designation) || '').trim();
  const achievements = String((body && body.achievements) || '').trim();
  const weekLabel = String((body && body.weekLabel) || '').trim();
  if (!personName || !achievements || !weekLabel) {
    return { error: 'Name, achievements, and week label are required' };
  }
  if (personName.length > MAX_NAME_LENGTH) return { error: 'Name is too long' };
  if (designation.length > MAX_NAME_LENGTH) return { error: 'Designation is too long' };
  if (weekLabel.length > MAX_NAME_LENGTH) return { error: 'Week label is too long' };
  if (achievements.length > MAX_ACHIEVEMENTS_LENGTH) return { error: 'Achievements text is too long' };
  return { fields: { personName, designation, achievements, weekLabel } };
}

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const entries = await listStarOfWeek(20);
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load Star Activities', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can add a Star Activities entry.' });
  }
  const { error, fields } = parseStarOfWeekFields(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const entry = await createStarOfWeek({ ...fields, createdByUserId: req.user.id });
    res.json({ entry });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save Star Activities entry', detail: err.message });
  }
});

router.patch('/:id', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can edit a Star Activities entry.' });
  }
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid entry id' });
  const { error, fields } = parseStarOfWeekFields(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const entry = await updateStarOfWeek(id, fields);
    if (!entry) return res.status(404).json({ error: 'Entry not found' });
    res.json({ entry });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update Star Activities entry', detail: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can remove a Star Activities entry.' });
  }
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid entry id' });
  try {
    const deleted = await deleteStarOfWeek(id);
    if (!deleted) return res.status(404).json({ error: 'Entry not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove Star Activities entry', detail: err.message });
  }
});

module.exports = router;
