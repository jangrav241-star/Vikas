// ============================================================================
// api/index.js — Vercel serverless entry point for the sanitized-data DEMO deployment
// ONLY. Not used by the real production deployment (that's server.js, a long-running
// process behind PM2/systemd — see deploy/).
//
// Deliberately has NO database at all — unlike the real app (which keeps logins in
// Postgres via db.js), this demo only ever has exactly one login, so that whole layer
// is replaced with a plain comparison against DEMO_LOGIN_EMAIL/DEMO_LOGIN_PASSWORD env
// vars. This is what makes the Vercel deploy simple: no Neon/Postgres setup, no seed
// script, nothing to connect — just four env vars (see .env.vercel.example).
//
// Also deliberately has NO express-session / server-side session store. A normal
// session (session ID cookie -> server-memory lookup) breaks on Vercel specifically:
// each serverless invocation can land on a different warm container, and MemoryStore
// lives in exactly one of them — so a page that fires several concurrent /api/data/*
// calls on load can have some succeed (lucky, same container that handled login) and
// others 401 (routed elsewhere, no idea who you are). Confirmed in practice: Overview's
// bookings fetch worked while its marketing/leads fetch 401'd, same page load, same
// login. Fix: the ENTIRE session is the cookie itself (a signed JSON blob, see
// signSession/verifySession below) — stateless, so any container can verify it alone.
//
// Why a separate entry file instead of server.js: Vercel's Node serverless functions
// have no persistent process, so two more things server.js relies on don't translate:
//   1. Socket.io (routes/chat.js) needs a real http.Server to attach to — not available
//      here. Not a loss for the demo: the "demo" role (config/accessMap.js) never grants
//      the "messages" tab in the first place.
//   2. sheetCache.js's background setInterval refresh — pointless in a function that
//      doesn't stay alive between requests. Harmless to skip: DEMO_MODE's "demo:" sheet
//      sources already resolve from a local fixture file on every call (see
//      sheetCache.js's readDemoFixture), so there's no real network round-trip to warm a
//      cache against anyway.
//
// This file only mounts what the demo role's tabs (config/accessMap.js's "demo" role)
// actually need: a minimal login + the data routes. routes/data.js's requireAuth/
// requireDataAccess (middleware/auth.js) only ever reads req.session.user and
// config/accessMap.js — neither touches a database — so it works unmodified here as
// long as something populates req.session.user before it runs, which the cookie
// middleware below does.
// ============================================================================
require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const dataRoutes = require('../routes/data');
const { getRolePermissions, getExtraAccess, isMessagingExcluded } = require('../config/accessMap');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const COOKIE_NAME = 'demo_session';
const COOKIE_MAX_AGE_MS = 1000 * 60 * 60 * 12; // 12h, same as the real app's session cookie

if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET env var is not set — falling back to a placeholder. Set it in Vercel\'s Environment Variables for anything beyond a throwaway demo.');
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'insights-demo-fallback-secret-set-a-real-one-in-vercel-env-vars';

// Vercel's edge sits in front of this function — same reasoning as server.js's own
// `trust proxy`, needed for the `secure` cookie flag to actually get set correctly.
app.set('trust proxy', 1);

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// ---- Stateless "session" — the cookie IS the session, verified fresh on every request
// by any container, no server-side store to go stale/miss. Only ever holds the one
// small demo user object (id/email/name/role), never anything sensitive beyond that. ----
function base64url(buf) { return buf.toString('base64url'); }

function signSession(payload) {
  const json = Buffer.from(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(json).digest();
  return `${base64url(json)}.${base64url(sig)}`;
}

function verifySession(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [jsonB64, sigB64] = parts;
  let json, sig;
  try {
    json = Buffer.from(jsonB64, 'base64url');
    sig = Buffer.from(sigB64, 'base64url');
  } catch { return null; }
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(json).digest();
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  try { return JSON.parse(json.toString('utf8')); } catch { return null; }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function setSessionCookie(res, user) {
  const token = signSession(user);
  const secure = process.env.COOKIE_SECURE === 'false' ? false : isProduction;
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${Math.floor(COOKIE_MAX_AGE_MS / 1000)}`
  ];
  if (secure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`);
}

// Populates req.session.user the same shape middleware/auth.js's requireAuth expects,
// from the signed cookie alone — no DB/memory-store lookup, so it's correct on every
// container every time.
app.use((req, res, next) => {
  const cookies = parseCookies(req);
  const user = verifySession(cookies[COOKIE_NAME]);
  req.session = { user: user || null };
  next();
});

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function loginPage(errorMessage = '') {
  const errHtml = errorMessage ? `<div style="margin-bottom:14px;padding:10px 12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-size:12px;">${escapeHtml(errorMessage)}</div>` : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Sign in — Antier · Insights (Demo)</title>
  <style>
    body{ margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
      background:#f4f6fb; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; }
    .card{ background:#fff; border:1px solid #e7eaf1; border-radius:20px; padding:36px 32px; width:340px; text-align:center; box-shadow:0 4px 20px rgba(15,23,42,.06); }
    .brand{ font-weight:800; font-size:19px; color:#0f1b3d; margin-bottom:2px; }
    .brand span{ color:#2563eb; }
    .sub{ color:#6b7280; font-size:13px; margin-bottom:22px; }
    form{ text-align:left; }
    label{ display:block; font-size:12px; font-weight:600; color:#374151; margin:0 0 6px; }
    input{ width:100%; box-sizing:border-box; padding:10px 12px; border:1px solid #d1d5db; border-radius:10px; font-family:inherit; font-size:14px; margin-bottom:14px; }
    .g-btn{ display:flex; align-items:center; justify-content:center; width:100%; padding:11px; border:none; border-radius:10px; background:#0f1b3d; color:#fff; font-family:inherit; font-size:14px; font-weight:600; cursor:pointer; }
  </style></head>
  <body>
    <div class="card">
      <div class="brand">Antier <span>·</span> Insights <span>·</span> Demo</div>
      <div class="sub">Sign in with the demo credentials.</div>
      ${errHtml}
      <form method="POST" action="/auth/login">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" required>
        <button class="g-btn" type="submit">Sign in</button>
      </form>
    </div>
  </body></html>`;
}

app.get('/auth/login', (req, res) => {
  if (req.session && req.session.user) return res.redirect('/');
  res.send(loginPage(typeof req.query.error === 'string' ? req.query.error : ''));
});

app.post('/auth/login', (req, res) => {
  const email = String((req.body && req.body.email) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const demoEmail = (process.env.DEMO_LOGIN_EMAIL || '').trim().toLowerCase();
  const demoPassword = process.env.DEMO_LOGIN_PASSWORD || '';

  if (!demoEmail || !demoPassword) {
    return res.status(500).send(loginPage('DEMO_LOGIN_EMAIL/DEMO_LOGIN_PASSWORD are not set in this project\'s Vercel env vars.'));
  }
  if (email !== demoEmail || password !== demoPassword) {
    return res.status(401).send(loginPage('Invalid email or password.'));
  }

  setSessionCookie(res, { id: 1, email: demoEmail, name: 'Demo Viewer', role: 'demo', is_active: true });
  res.redirect('/');
});

app.post('/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.redirect('/auth/login');
});

app.get('/auth/me', (req, res) => {
  const user = req.session && req.session.user;
  if (!user) return res.status(401).json({ authenticated: false });
  const role = getRolePermissions(user);
  const extra = getExtraAccess(user.email);
  let tabs = Array.from(new Set([...role.tabs, ...extra.tabs]));
  if (isMessagingExcluded(user.email)) tabs = tabs.filter(t => t !== 'messages');
  res.json({ authenticated: true, id: user.id, email: user.email, name: user.name, role: role.roleName, tabs, impersonating: false, impersonatorName: null });
});

app.use('/api/data', dataRoutes);
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect('/auth/login');
  }
  res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.demo.html'));
});

module.exports = async (req, res) => {
  if (process.env.DEMO_MODE !== 'true') {
    res.statusCode = 500;
    res.end('This entry point is for the DEMO_MODE deployment only — set DEMO_MODE=true in this project\'s Vercel env vars.');
    return;
  }
  try {
    return await app(req, res);
  } catch (err) {
    console.error('Request handling failed:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Unexpected server error: ' + err.message);
    }
  }
};
