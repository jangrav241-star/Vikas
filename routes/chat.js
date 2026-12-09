const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getRolePermissions, getExtraAccess, isMessagingExcluded } = require('../config/accessMap');
const { notifyUserOfNewChatMessage } = require('./push');
const {
  listUsers,
  findUserById,
  createMessage,
  listConversations,
  listMessagesBetween,
  markThreadRead
} = require('../db');

// Messages longer than this are rejected outright rather than silently truncated —
// generous enough for any real DM, small enough to keep the table sane.
const MAX_MESSAGE_LENGTH = 4000;

// A user is DM-able only if their role actually grants the "messages" tab (see
// config/accessMap.js) AND they aren't individually excluded (MESSAGING_EXCLUDED_EMAILS
// — a per-person override for someone who otherwise keeps their normal role/tabs).
// Checked both ways: the caller (requireMessagesAccess, below) and every recipient
// (directory filtering + the POST route), so an excluded person can neither open the
// chat UI nor be reached through it even if someone already knows their user id.
function hasMessagesAccess(user) {
  if (isMessagingExcluded(user.email)) return false;
  const perms = getRolePermissions(user);
  const extra = getExtraAccess(user.email);
  return perms.tabs.includes('messages') || extra.tabs.includes('messages');
}

// groupCompanies covers external, non-Antier stakeholders (ASB/JUSST/FOUNDARY LLP) —
// unlike every other role with "messages", they don't get the full internal directory,
// only leadership plus whoever's named here as their own business unit's contact (same
// person as the Company tab's data — see accessMap.js's EXTRA_ACCESS comment for
// Deepak Sharma). All 4 restricted ASB/JUSST accounts plus the 2 original ASB-group
// logins currently map to him; add an entry here if a different unit ever gets its own
// external stakeholder account with a different manager.
const GROUP_COMPANY_MANAGER_EMAIL = {
  'gurinder@oneasb.com': 'deepak.sharma@antiersolutions.com',
  'deepak@oneasb.com': 'deepak.sharma@antiersolutions.com',
  'sandia@jusst.xyz': 'deepak.sharma@antiersolutions.com',
  'deepinder@oneasb.com': 'deepak.sharma@antiersolutions.com',
  'saurabh@oneasb.com': 'deepak.sharma@antiersolutions.com',
  'harsh@oneasb.com': 'deepak.sharma@antiersolutions.com'
};
// Single source of truth for "can these two people DM each other" — used by both the
// directory listing (who shows up to start a new conversation with) and the send route
// (so the restriction can't be bypassed by posting directly to a user id that isn't in
// the directory). Symmetric: applies the same whichever side initiates.
function canMessage(a, b) {
  if (!hasMessagesAccess(a) || !hasMessagesAccess(b)) return false;
  if (a.role !== 'groupCompanies' && b.role !== 'groupCompanies') return true;
  if (a.role === 'groupCompanies' && b.role === 'groupCompanies') return false; // two external stakeholders can't DM each other
  const external = a.role === 'groupCompanies' ? a : b;
  const internal = a.role === 'groupCompanies' ? b : a;
  const managerEmail = GROUP_COMPANY_MANAGER_EMAIL[external.email.toLowerCase()];
  return internal.role === 'leadership' || internal.email.toLowerCase() === managerEmail;
}

function requireMessagesAccess(req, res, next) {
  if (!hasMessagesAccess(req.user)) {
    return res.status(403).json({ error: 'Your role does not have access to Messages.' });
  }
  next();
}

const router = express.Router();
router.use(requireAuth);
router.use(requireMessagesAccess);

// Set by server.js once Socket.io is created, so a sent message can be pushed live to
// both ends of the conversation without this route file needing to know how the
// real-time transport works.
let io = null;
function attachIo(ioInstance) {
  io = ioInstance;
}

router.get('/directory', async (req, res) => {
  try {
    const users = await listUsers();
    const directory = users
      .filter(u => u.is_active && u.id !== req.user.id && canMessage(req.user, u))
      .map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role }));
    res.json({ users: directory });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load directory', detail: err.message });
  }
});

router.get('/conversations', async (req, res) => {
  try {
    const conversations = (await listConversations(req.user.id))
      .filter(c => !isMessagingExcluded(c.email));
    res.json({ conversations });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load conversations', detail: err.message });
  }
});

router.get('/conversations/:userId/messages', async (req, res) => {
  const otherId = parseInt(req.params.userId, 10);
  if (!otherId) return res.status(400).json({ error: 'Invalid user id' });
  try {
    const messages = await listMessagesBetween(req.user.id, otherId, {
      before: req.query.before || null,
      limit: Math.min(parseInt(req.query.limit, 10) || 50, 200)
    });
    await markThreadRead(req.user.id, otherId);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load messages', detail: err.message });
  }
});

router.post('/conversations/:userId/messages', async (req, res) => {
  const recipientId = parseInt(req.params.userId, 10);
  if (!recipientId || recipientId === req.user.id) {
    return res.status(400).json({ error: 'Invalid recipient' });
  }
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'Message text is required' });
  if (text.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters)` });
  }

  try {
    const recipient = await findUserById(recipientId);
    if (!recipient || !recipient.is_active || !canMessage(req.user, recipient)) {
      return res.status(404).json({ error: 'Recipient not found' });
    }

    const message = await createMessage(req.user.id, recipientId, text);
    if (io) {
      io.to(`user:${req.user.id}`).to(`user:${recipientId}`).emit('chat:message', message);
    }
    // Only push to a recipient with no live socket connection right now — someone with
    // the dashboard open already got the line above instantly, so pushing here too would
    // just double-notify them.
    const recipientOnline = !!(io && io.sockets.adapter.rooms.get(`user:${recipientId}`)?.size);
    if (!recipientOnline) {
      notifyUserOfNewChatMessage(recipientId, req.user.id, req.user.name, text).catch(() => {});
    }
    res.json({ message });
  } catch (err) {
    res.status(500).json({ error: 'Failed to send message', detail: err.message });
  }
});

module.exports = router;
module.exports.attachIo = attachIo;
