const express = require('express');
const bcrypt = require('bcryptjs');
const { requireAuth } = require('../middleware/auth');
const { findUserByEmail, findUserById, createUser, listUsers, listTeamMembers } = require('../db');
const { notifyLeadershipOfVpActivity } = require('./push');

// Lets leadership add a new team member's dashboard login anchored under a chosen VP,
// without going through the full Admin tab (routes/admin.js, still the only way to add
// anyone OUTSIDE this anchored-to-a-VP shape) for every single hire.
//
// VPs could originally self-invite their own teammates here directly — removed per
// explicit request after an unreviewed account (an external contact invited by a
// Delivery VP, inheriting her full deliveryVp access with no leadership review) turned
// up in production with nobody able to say who it was or why it had that much access.
// Every new login now goes through leadership, either here (anchored to a VP they pick)
// or via the Admin tab — VPs can still see and read their own existing teammates (GET /
// below, TEAM_VISIBLE_ROLES), just can't create new ones themselves any more.
//
// Leadership PICKS an existing VP (see GET /vps) for the new person to join — the new
// account gets THAT VP's role and is anchored to THAT VP's invited_by_user_id, exactly as
// if the VP had added them directly. Leadership can also skip the picker to add a plain
// leadership-role account (anchored to themselves) — no different from what Admin
// already let them do.
//
// Leadership also picks an access LEVEL: "full" (copy the anchor's own role exactly —
// Goal/Sales/VP Board/etc., same as before this option existed) or "relationshipsOnly"
// (config/accessMap.js's narrowest role — nothing but the Relationships tab), for a
// teammate whose whole job is managing PLG contacts and has no business seeing the
// anchor's other tabs.
const VP_ROLES = ['salesVp', 'deliveryVp', 'marketingVp'];
// Read access to "my team" (GET / below) stays as broad as before — a VP's already-
// invited teammates (added back when self-service invite was still allowed) should keep
// showing up in their Relationships tab exactly as they always have. Only POST / (invite
// a NEW member) is restricted further, below.
const TEAM_VISIBLE_ROLES = [...VP_ROLES, 'leadership'];
const DEFAULT_PASSWORD = process.env.SEED_DEFAULT_PASSWORD || 'ChangeMe@123';
const MAX_NAME_LENGTH = 191;

const router = express.Router();
router.use(requireAuth);

// Leadership-only picker data: every active VP, for the "which VP does this person join"
// dropdown.
router.get('/vps', async (req, res) => {
  if (req.user.role !== 'leadership') return res.status(403).json({ error: 'Only leadership can list VPs' });
  try {
    const users = await listUsers();
    const vps = users
      .filter(u => VP_ROLES.includes(u.role) && u.is_active)
      .map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ vps });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load VPs', detail: err.message });
  }
});

// This user's own previously-added teammates — backs the Relationships tab's extended
// visibility that shows a teammate's tiles alongside the inviter's own (see
// dashboard.html's currentUserOwnsRelationship). For leadership this is only ever the
// (rare) plain-leadership accounts they added with no VP picked — teammates added UNDER
// a picked VP are anchored to that VP instead, not to leadership.
router.get('/', async (req, res) => {
  if (!TEAM_VISIBLE_ROLES.includes(req.user.role)) {
    return res.status(403).json({ error: 'Only VPs and leadership have a team members list here.' });
  }
  try {
    const members = await listTeamMembers(req.user.id);
    res.json({ members });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load team members', detail: err.message });
  }
});

router.post('/', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can add a new team member now — ask them to add this login (they can still anchor it under you as the VP), or use the Admin tab.' });
  }
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const name = String((req.body && req.body.name) || '').trim();
  if (!email || !name) return res.status(400).json({ error: 'Email and name are required' });
  if (name.length > MAX_NAME_LENGTH) return res.status(400).json({ error: 'Name is too long' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email address' });

  // Leadership's request can name a different anchor — picking an existing VP for the
  // new person to join. anchorRole is what "Full access" would copy — kept separate from
  // targetRole below so "Relationships only" can override just the role without touching
  // who the person is anchored to.
  let anchorRole = req.user.role;
  let anchorUserId = req.user.id;
  let anchorLabel = null;
  if (req.body && req.body.vpUserId) {
    const vpUserId = parseInt(req.body.vpUserId, 10);
    const vpUser = vpUserId ? await findUserById(vpUserId).catch(() => null) : null;
    if (!vpUser || !VP_ROLES.includes(vpUser.role) || !vpUser.is_active) {
      return res.status(400).json({ error: 'Selected VP was not found or is not an active VP account' });
    }
    anchorRole = vpUser.role;
    anchorUserId = vpUser.id;
    anchorLabel = vpUser.name;
  }

  // "Relationships only" (config/accessMap.js's relationshipsOnly role) — for a teammate
  // who should see nothing but the Relationships tab, not the anchor's full role (Goal/
  // Sales/VP Board/etc.). "Full" (the default, and the only option before this existed)
  // copies the anchor's own role exactly, same as always.
  const accessLevel = req.body && req.body.accessLevel === 'relationshipsOnly' ? 'relationshipsOnly' : 'full';
  const targetRole = accessLevel === 'relationshipsOnly' ? 'relationshipsOnly' : anchorRole;

  try {
    const existing = await findUserByEmail(email);
    if (existing) return res.status(409).json({ error: `${email} already has an account (role: ${existing.role})` });
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
    const user = await createUser({ email, passwordHash, name, role: targetRole, invitedByUserId: anchorUserId });
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, is_active: user.is_active },
      defaultPassword: DEFAULT_PASSWORD,
      anchoredToVp: anchorLabel
    });
    notifyLeadershipOfVpActivity(
      req.user, 'Team member added',
      `${req.user.name} added ${name} (${email}) to their team — role: ${targetRole}.`
    ).catch(() => {});
  } catch (err) {
    res.status(500).json({ error: 'Failed to create team member', detail: err.message });
  }
});

module.exports = router;
