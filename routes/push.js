const express = require('express');
const webpush = require('web-push');
const { requireAuth } = require('../middleware/auth');
const { savePushSubscription, deletePushSubscriptionByEndpoint, listLeadershipPushSubscriptions, listPushSubscriptionsForUser, getAppConfig, setAppConfig } = require('../db');

// Web Push — originally just leadership's "a VP updated something" mobile notifications,
// now also used for 1:1 chat (see notifyUserOfNewChatMessage() below), so any
// authenticated user can enable it, not only leadership. Each user enables this once per
// browser/device (see dashboard.html's initPushNotifications()), which registers
// public/sw.js and POSTs the resulting subscription here. Everything else in this app
// that wants to push a notification calls a function below directly (not over HTTP —
// same process), rather than going through a route.
//
// The VAPID keypair itself is read from Postgres (app_config table), NOT process.env —
// on this app's actual hosting, the container gets silently recreated from scratch by
// something outside this app's control, wiping any file written into its own
// filesystem (a plain .env included) on every recreation. Postgres is the one thing
// this app already depends on being persistent, so that's where this lives. .env/
// process.env is kept ONLY as a convenience fallback for local dev — see initPushVapid().
let vapidPublicKey = null;

async function initPushVapid() {
  const dbPublicKey = await getAppConfig('vapid_public_key');
  const dbPrivateKey = await getAppConfig('vapid_private_key');
  const dbSubject = await getAppConfig('vapid_subject');
  const publicKey = dbPublicKey || process.env.VAPID_PUBLIC_KEY;
  const privateKey = dbPrivateKey || process.env.VAPID_PRIVATE_KEY;
  const subject = dbSubject || process.env.VAPID_SUBJECT || 'mailto:admin@example.com';
  if (!publicKey || !privateKey) return; // not configured anywhere — push stays a no-op
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidPublicKey = publicKey;
}

const router = express.Router();
router.use(requireAuth);

router.get('/vapid-public-key', (req, res) => {
  res.json({ publicKey: vapidPublicKey });
});

// Leadership-only, one-time setup: store the VAPID keypair in Postgres so it survives
// a container recreation. Call once (see the server operator's own notes/runbook for
// the exact request), then initPushVapid() picks it up on the NEXT server restart —
// it doesn't hot-swap webpush's already-set VAPID details mid-process.
router.post('/vapid-config', async (req, res) => {
  if (req.user.role !== 'leadership') {
    return res.status(403).json({ error: 'Only leadership can configure push notifications.' });
  }
  const { publicKey, privateKey, subject } = req.body || {};
  if (!publicKey || !privateKey) {
    return res.status(400).json({ error: 'publicKey and privateKey are required' });
  }
  try {
    await setAppConfig('vapid_public_key', String(publicKey).trim());
    await setAppConfig('vapid_private_key', String(privateKey).trim());
    if (subject) await setAppConfig('vapid_subject', String(subject).trim());
    res.json({ ok: true, note: 'Saved. Restart the server process for this to take effect.' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save VAPID config', detail: err.message });
  }
});

router.post('/subscribe', async (req, res) => {
  const sub = req.body || {};
  const endpoint = String(sub.endpoint || '').trim();
  const p256dh = sub.keys && sub.keys.p256dh;
  const auth = sub.keys && sub.keys.auth;
  if (!endpoint || !p256dh || !auth) {
    return res.status(400).json({ error: 'Invalid push subscription' });
  }
  try {
    await savePushSubscription(req.user.id, endpoint, p256dh, auth);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save subscription', detail: err.message });
  }
});

router.post('/unsubscribe', async (req, res) => {
  const endpoint = String((req.body && req.body.endpoint) || '').trim();
  if (!endpoint) return res.status(400).json({ error: 'endpoint is required' });
  try {
    await deletePushSubscriptionByEndpoint(endpoint);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove subscription', detail: err.message });
  }
});

// Shared by every notify* function below: sends one payload to each subscription,
// pruning any the browser/OS has permanently invalidated (404/410 — uninstalled,
// notifications revoked, etc.) so it stops being retried forever.
async function sendToSubscriptions(subs, payload) {
  if (!vapidPublicKey || !subs.length) return;
  const body = JSON.stringify(payload);
  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body
      );
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await deletePushSubscriptionByEndpoint(sub.endpoint).catch(() => {});
      }
    }
  }));
}

// Called directly (not over HTTP) from routes/relationships.js, routes/
// relationshipActivity.js, and routes/vpTargets.js right after a write by anyone who
// ISN'T leadership — "everything a VP can write" per the feature request. Fire-and-forget:
// a push failure should never fail the write it's reporting on, so every caller does
// `notifyLeadershipOfVpActivity(...).catch(() => {})` rather than awaiting it inline.
async function notifyLeadershipOfVpActivity(actingUser, title, body) {
  if (!vapidPublicKey) return; // not configured — no-op
  if (!actingUser || actingUser.role === 'leadership') return; // only notify ABOUT non-leadership activity
  const subs = await listLeadershipPushSubscriptions();
  await sendToSubscriptions(subs, { title, body, tag: 'vp-activity' });
}

// Called directly (not over HTTP) from routes/chat.js right after a DM is sent, ONLY for
// a recipient with no live Socket.io connection right now — someone with the dashboard
// open already gets the message instantly over the socket (and an in-page Notification()
// if they're not looking at that thread), so pushing here too would just double them up.
// Same fire-and-forget contract as notifyLeadershipOfVpActivity above.
async function notifyUserOfNewChatMessage(recipientId, senderId, senderName, text) {
  if (!vapidPublicKey) return; // not configured — no-op
  const subs = await listPushSubscriptionsForUser(recipientId);
  // Trimmed so one very long DM can't blow past a push payload's practical size limit —
  // the notification is just a heads-up, the full message is waiting in the app.
  const preview = text.length > 150 ? text.slice(0, 150) + '…' : text;
  // Tagged per sender (not one shared 'chat-message' tag) so unread DMs from two
  // different people don't collapse into a single notification and silently lose one.
  await sendToSubscriptions(subs, { title: `New message from ${senderName}`, body: preview, tag: `chat-message-${senderId}` });
}

module.exports = router;
module.exports.notifyLeadershipOfVpActivity = notifyLeadershipOfVpActivity;
module.exports.notifyUserOfNewChatMessage = notifyUserOfNewChatMessage;
module.exports.initPushVapid = initPushVapid;
module.exports.isVapidConfigured = () => !!vapidPublicKey;
