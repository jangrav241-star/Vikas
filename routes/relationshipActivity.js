const express = require('express');
const { requireAuth, requireDataAccess } = require('../middleware/auth');
const { addRelationshipActivity, listLatestRelationshipActivities, getRelationshipActivityById, updateRelationshipActivity, getRelationshipById } = require('../db');
const { notifyLeadershipOfVpActivity } = require('./push');

// Relationships tab's "Add activity" log — layered on top of the read-only sheet data
// (see config/dataSources.js's "relationships" source and dashboard.html's
// parseRelationshipsSheet()). The sheet itself is never written back to; this is a
// separate, app-owned note per relationship, gated behind the same access as viewing
// the Relationships tab at all.
const MAX_NOTE_LENGTH = 2000;

// Shared by POST (new activity) and PATCH /:id (edit an existing one) below — same note/
// next-meeting-date validation either way.
function parseActivityNoteFields(body) {
  const note = String((body && body.note) || '').trim();
  if (!note) return { error: 'note is required' };
  if (note.length > MAX_NOTE_LENGTH) return { error: `Note is too long (max ${MAX_NOTE_LENGTH} characters)` };
  // Optional — a plain YYYY-MM-DD string from <input type="date">, validated loosely
  // rather than parsed, since Postgres's own DATE column does the real validation.
  let nextMeetingDate = String((body && body.nextMeetingDate) || '').trim();
  if (nextMeetingDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextMeetingDate)) {
    return { error: 'Next Meeting Date must be a valid date' };
  }
  if (!nextMeetingDate) nextMeetingDate = null;
  return { note, nextMeetingDate };
}

const router = express.Router();
router.use(requireAuth);
router.use(requireDataAccess('relationships'));

router.get('/', async (req, res) => {
  try {
    const activities = await listLatestRelationshipActivities();
    res.json({ activities });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load activities', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  const relationshipKey = String((req.body && req.body.relationshipKey) || '').trim();
  if (!relationshipKey) return res.status(400).json({ error: 'relationshipKey is required' });
  const { error, note, nextMeetingDate } = parseActivityNoteFields(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const activity = await addRelationshipActivity(relationshipKey, note, req.user.id, nextMeetingDate);
    // The list route joins to users for created_by_name, but that join is unnecessary
    // work right after our own insert — we already know who just did this.
    res.json({ activity: { ...activity, created_by_name: req.user.name } });
    (async () => {
      const relId = parseInt(relationshipKey, 10);
      const rel = relId ? await getRelationshipById(relId).catch(() => null) : null;
      const relName = rel ? rel.name : `#${relationshipKey}`;
      const meetingText = nextMeetingDate ? ` · Next meeting: ${nextMeetingDate}` : '';
      await notifyLeadershipOfVpActivity(req.user, 'PLG activity logged', `${req.user.name} updated "${relName}" — "${note.slice(0, 120)}"${meetingText}`);
    })().catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to add activity', detail: err.message });
  }
});

// Edits an existing activity note/next-meeting-date — same broad access as POST above
// (anyone who can see the Relationships tab, every role), not restricted the way
// Reassign/Deactivate on the relationship itself are. Keeps created_by_user_id/
// created_at exactly as they were (see updateRelationshipActivity's comment in db.js) —
// this corrects what was logged, it doesn't reassign who logged it or when.
router.patch('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid activity id' });
  const { error, note, nextMeetingDate } = parseActivityNoteFields(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const before = await getRelationshipActivityById(id);
    if (!before) return res.status(404).json({ error: 'Activity not found' });
    const updated = await updateRelationshipActivity(id, { note, nextMeetingDate });
    res.json({ activity: updated });
    (async () => {
      const relId = parseInt(before.relationship_key, 10);
      const rel = relId ? await getRelationshipById(relId).catch(() => null) : null;
      const relName = rel ? rel.name : `#${before.relationship_key}`;
      const meetingText = nextMeetingDate ? ` · Next meeting: ${nextMeetingDate}` : '';
      await notifyLeadershipOfVpActivity(req.user, 'PLG activity edited', `${req.user.name} edited the activity log for "${relName}" — "${note.slice(0, 120)}"${meetingText}`);
    })().catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to update activity', detail: err.message });
  }
});

module.exports = router;
