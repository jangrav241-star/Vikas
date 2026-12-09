// ============================================================================
// api/index.js — Vercel serverless entry point for the sanitized-data DEMO deployment
// ONLY. Not used by the real production deployment (that's server.js, a long-running
// process behind PM2/systemd — see deploy/).
//
// Why a separate entry file instead of server.js: Vercel's Node serverless functions
// have no persistent process, so three things server.js relies on don't translate:
//   1. Socket.io (routes/chat.js) needs a real http.Server to attach to — not available
//      here. Not a loss for the demo: the "demo" role (config/accessMap.js) never grants
//      the "messages" tab in the first place.
//   2. sheetCache.js's background setInterval refresh — pointless in a function that
//      doesn't stay alive between requests. Harmless to skip: DEMO_MODE's "demo:" sheet
//      sources already resolve from a local fixture file on every call (see
//      sheetCache.js's readDemoFixture), so there's no real network round-trip to warm a
//      cache against anyway.
//   3. express-session's default MemoryStore doesn't survive across separate serverless
//      invocations — expect occasional "logged out, please sign in again" on this
//      deployment. Acceptable for a low-traffic demo link; swap in connect-redis (e.g.
//      Vercel's Upstash integration) if that becomes annoying.
//
// This file only mounts what the demo role's 4 tabs (Overview/Goal/Sales/Sales
// Pipeline) actually need: auth + data. See .env.vercel.example for required env vars.
// ============================================================================
require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');

const authRoutes = require('../routes/auth');
const dataRoutes = require('../routes/data');
const { initDb } = require('../db');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

// Vercel's edge sits in front of this function — same reasoning as server.js's own
// `trust proxy`, needed for secure session cookies to actually get set.
app.set('trust proxy', 1);

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET env var is not set — falling back to a placeholder. Set it in Vercel\'s Environment Variables for anything beyond a throwaway demo.');
}

app.use(session({
  secret: process.env.SESSION_SECRET || 'insights-demo-fallback-secret-set-a-real-one-in-vercel-env-vars',
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    maxAge: 1000 * 60 * 60 * 12,
    secure: process.env.COOKIE_SECURE === 'false' ? false : isProduction,
    httpOnly: true,
    sameSite: 'lax'
  }
}));

app.use('/auth', authRoutes);
app.use('/api/data', dataRoutes);
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect('/auth/login');
  }
  // Always the demo file here — this entry point only ever runs with DEMO_MODE=true
  // (see the startup check below), so there's no non-demo dashboard to branch to.
  res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.demo.html'));
});

// One DB init per cold start, memoized so every warm invocation after the first skips
// straight to handling the request instead of re-running CREATE TABLE IF NOT EXISTS.
let dbReady = null;
function ensureDbReady() {
  if (!dbReady) dbReady = initDb();
  return dbReady;
}

module.exports = async (req, res) => {
  if (process.env.DEMO_MODE !== 'true') {
    res.statusCode = 500;
    res.end('This entry point is for the DEMO_MODE deployment only — set DEMO_MODE=true in this project\'s Vercel env vars.');
    return;
  }
  try {
    await ensureDbReady();
  } catch (err) {
    console.error('DB init failed:', err.message);
    res.statusCode = 500;
    res.end('Database not reachable — check DATABASE_URL/PG* env vars.\n\n' + err.message);
    return;
  }
  // Express 4's own error handling only catches SYNCHRONOUS throws inside a route —
  // an async route that rejects without its own try/catch would otherwise escape as an
  // unhandled rejection and surface as Vercel's opaque "FUNCTION_INVOCATION_FAILED" page
  // instead of a readable message. Catch everything here as the last line of defense.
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
