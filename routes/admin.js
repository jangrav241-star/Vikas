const express = require('express');
const bcrypt = require('bcryptjs');
const { requireAuth, requireDataAccess } = require('../middleware/auth');
const { listUsers, findUserByEmail, createUser, updateUserRole, setUserActive, deleteUserPermanently, updatePasswordHash } = require('../db');
const { ROLES, CUSTOM_SELECTABLE_TABS } = require('../config/accessMap');

// User management — add a new dashboard login and set/change anyone's role, without
// needing a developer to edit scripts/seedUsers.js and re-run it by hand. Gated to
// leadership only via the "admin" data key (see config/accessMap.js) — no other role
// is ever granted it.
// 'custom' is a valid role value here even though it has no entry in ROLES — it means
// "look at this user's own custom_tabs column instead" (see accessMap.js's
// getRolePermissions()), picked per-person from CUSTOM_SELECTABLE_TABS rather than a
// fixed, shared definition.
const VALID_ROLES = [...Object.keys(ROLES), 'custom'];
const DEFAULT_PASSWORD = process.env.SEED_DEFAULT_PASSWORD || 'ChangeMe@123';

const router = express.Router();
router.use(requireAuth);
router.use(requireDataAccess('admin'));

// Shared by the create and role-update routes below: when role is 'custom', every tab in
// the request body must be a real, grantable tab (never "admin" — see
// CUSTOM_SELECTABLE_TABS's own comment for why that one's permanently excluded) and at
// least one must be picked, or the account would end up with nothing but Relationships.
function parseCustomTabs(role, body) {
  if (role !== 'custom') return { customTabs: null, error: null };
  const customTabs = Array.isArray(body.customTabs) ? body.customTabs.map(t => String(t)) : [];
  const invalid = customTabs.filter(t => !CUSTOM_SELECTABLE_TABS.includes(t));
  if (invalid.length) return { customTabs: null, error: `Unknown tab(s): ${invalid.join(', ')}` };
  if (!customTabs.length) return { customTabs: null, error: 'Select at least one tab for a Custom role.' };
  return { customTabs, error: null };
}

router.get('/users', async (req, res) => {
  try {
    const users = await listUsers();
    res.json({ users, roles: VALID_ROLES, customSelectableTabs: CUSTOM_SELECTABLE_TABS });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load users', detail: err.message });
  }
});

router.post('/users', async (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const name = String((req.body && req.body.name) || '').trim();
  const role = String((req.body && req.body.role) || '').trim();
  if (!email || !name) return res.status(400).json({ error: 'Email and name are required' });
  if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: `Role must be one of: ${VALID_ROLES.join(', ')}` });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Invalid email address' });
  const { customTabs, error: customTabsError } = parseCustomTabs(role, req.body || {});
  if (customTabsError) return res.status(400).json({ error: customTabsError });

  try {
    const existing = await findUserByEmail(email);
    if (existing) return res.status(409).json({ error: `${email} already has an account (role: ${existing.role})` });
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
    const user = await createUser({ email, passwordHash, name, role, customTabs });
    res.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role, is_active: user.is_active, custom_tabs: user.custom_tabs },
      defaultPassword: DEFAULT_PASSWORD
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create user', detail: err.message });
  }
});

router.patch('/users/:id/role', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const role = String((req.body && req.body.role) || '').trim();
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: `Role must be one of: ${VALID_ROLES.join(', ')}` });
  const { customTabs, error: customTabsError } = parseCustomTabs(role, req.body || {});
  if (customTabsError) return res.status(400).json({ error: customTabsError });
  try {
    const user = await updateUserRole(id, role, customTabs);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update role', detail: err.message });
  }
});

router.patch('/users/:id/active', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const isActive = !!(req.body && req.body.isActive);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  try {
    const user = await setUserActive(id, isActive);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update user', detail: err.message });
  }
});

// Resets a forgotten password back to the standard default — for when self-service
// change-password (routes/auth.js) can't help because the user doesn't remember their
// CURRENT password either. Returns the plaintext default once, same as account creation
// above, so the admin can relay it to the user.
router.post('/users/:id/reset-password', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  try {
    const target = (await listUsers()).find(u => u.id === id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
    await updatePasswordHash(id, passwordHash);
    res.json({ ok: true, email: target.email, defaultPassword: DEFAULT_PASSWORD });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reset password', detail: err.message });
  }
});

// Permanent delete — requires the caller to pass the target's exact email as
// confirmation (checked here too, not just in the confirm-prompt the frontend already
// makes them type into), since this is irreversible and destroys message history.
router.delete('/users/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const confirmEmail = String((req.body && req.body.confirmEmail) || '').trim().toLowerCase();
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  try {
    const target = (await listUsers()).find(u => u.id === id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (confirmEmail !== target.email.toLowerCase()) {
      return res.status(400).json({ error: 'Confirmation email does not match — nothing deleted.' });
    }
    await deleteUserPermanently(id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete user', detail: err.message });
  }
});

module.exports = router;
