const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { findUserById, toPublicUser, logImpersonation } = require('../db');

// "Login as" from the Admin tab — lets leadership view the dashboard exactly as another
// user without knowing or resetting their password. Deliberately its own router (not
// nested under routes/admin.js's requireDataAccess('admin') gate) because /stop must
// stay reachable even while impersonating a role that doesn't hold the "admin" data key
// — gating stop the same way as start would strand an admin mid-impersonation with no
// way back. /start instead checks req.user.role directly, the same pattern
// routes/relationships.js's DELETE route already uses for its own leadership-only check.
const router = express.Router();
router.use(requireAuth);

router.post('/start/:id', async (req, res) => {
  // Checked before the role check below: once impersonating, req.user IS the
  // impersonated identity (see requireAuth), so req.user.role no longer reflects
  // whether the real, underlying account is leadership — checking impersonation state
  // first keeps the error message accurate instead of a misleading 403.
  if (req.session.impersonatorUser) {
    return res.status(400).json({ error: 'Already viewing as another user — stop that first.' });
  }
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can log in as another user.' });
  }
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  if (id === req.user.id) {
    return res.status(400).json({ error: "You're already logged in as yourself." });
  }
  try {
    const target = await findUserById(id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (!target.is_active) return res.status(400).json({ error: 'This account is deactivated.' });

    const adminUser = req.user;
    const publicTarget = toPublicUser(target);
    req.session.impersonatorUser = adminUser;
    req.session.user = publicTarget;
    await logImpersonation({
      adminUserId: adminUser.id, adminEmail: adminUser.email,
      targetUserId: target.id, targetEmail: target.email,
      action: 'start'
    });
    req.session.save((err) => {
      if (err) return res.status(500).json({ error: 'Failed to switch session' });
      res.json({ user: publicTarget });
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to log in as this user', detail: err.message });
  }
});

router.post('/stop', async (req, res) => {
  const original = req.session.impersonatorUser;
  if (!original) {
    return res.status(400).json({ error: 'Not currently viewing as another user.' });
  }
  const target = req.user; // still the impersonated identity at this point
  try {
    await logImpersonation({
      adminUserId: original.id, adminEmail: original.email,
      targetUserId: target.id, targetEmail: target.email,
      action: 'stop'
    });
    req.session.user = original;
    delete req.session.impersonatorUser;
    req.session.save((err) => {
      if (err) return res.status(500).json({ error: 'Failed to restore session' });
      res.json({ user: original });
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to stop viewing as this user', detail: err.message });
  }
});

module.exports = router;
