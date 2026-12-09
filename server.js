require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const { Server: SocketIoServer } = require('socket.io');

const authRoutes = require('./routes/auth');
const dataRoutes = require('./routes/data');
const chatRoutes = require('./routes/chat');
const relationshipsRoutes = require('./routes/relationships');
const relationshipActivityRoutes = require('./routes/relationshipActivity');
const adminRoutes = require('./routes/admin');
const impersonationRoutes = require('./routes/impersonation');
const vpTargetsRoutes = require('./routes/vpTargets');
const starOfWeekRoutes = require('./routes/starOfWeek');
const teamRoutes = require('./routes/team');
const pushRoutes = require('./routes/push');
const businessUnitsRoutes = require('./routes/businessUnits');
const { initDb, describeDb } = require('./db');
const { startBackgroundRefresh } = require('./sheetCache');
const { SOURCES, LINKEDIN_SOURCES } = require('./config/dataSources');

// How often every Google Sheet source is proactively re-fetched in the background —
// dashboard requests always read from this cache, so they're instant regardless of this
// interval; this only controls how stale the data can be before it's refreshed.
const SHEET_REFRESH_INTERVAL_MS = Number(process.env.SHEET_REFRESH_INTERVAL_MS || 30 * 1000);

const REQUIRED_ENV_CHECKS = [];
if (!process.env.SESSION_SECRET) REQUIRED_ENV_CHECKS.push('SESSION_SECRET');
if (!(process.env.PGUSER || process.env.POSTGRES_USER)) REQUIRED_ENV_CHECKS.push('PGUSER (or POSTGRES_USER)');
if (!(process.env.PGDATABASE || process.env.POSTGRES_DB)) REQUIRED_ENV_CHECKS.push('PGDATABASE (or POSTGRES_DB)');
if (REQUIRED_ENV_CHECKS.length) {
  console.error(`\nMissing required environment variable(s): ${REQUIRED_ENV_CHECKS.join(', ')}`);
  console.error('Copy .env.example to .env and fill PostgreSQL + SESSION_SECRET values.\n');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';
// Behind nginx/ALB in Docker — Express must trust X-Forwarded-Proto or secure
// session cookies are never sent (login succeeds then immediately loops back).
const trustProxy = process.env.TRUST_PROXY !== 'false';
if (trustProxy) {
  app.set('trust proxy', 1);
}

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const cookieSecure = process.env.COOKIE_SECURE === 'true'
  ? true
  : process.env.COOKIE_SECURE === 'false'
    ? false
    : isProduction;

// Named so it can also be registered on the Socket.io engine below — the chat socket
// reads req.session/req.session.user from this exact same store, no separate auth path.
const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  proxy: trustProxy,
  cookie: {
    maxAge: 1000 * 60 * 60 * 12,
    secure: cookieSecure,
    httpOnly: true,
    sameSite: 'lax'
  }
});
app.use(sessionMiddleware);

// Random per-process string — stable for this server's whole lifetime, but different on
// every restart (which is exactly when a fresh `bash dev.sh` deploy's code has landed,
// per this app's rebuild+restart flow — there's no separate "version" concept to track).
// public/dashboard.html polls this (see startVersionPolling()) so a browser tab left open
// from before a deploy gets reloaded onto the new code automatically, instead of silently
// running stale JS until someone remembers to hit refresh. No auth needed — it's just an
// opaque string, not data.
const APP_BUILD_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
app.get('/api/build-id', (req, res) => { res.json({ buildId: APP_BUILD_ID }); });

app.use('/auth', authRoutes);
app.use('/api/data', dataRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/relationships', relationshipsRoutes);
app.use('/api/relationship-activity', relationshipActivityRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/impersonation', impersonationRoutes);
app.use('/api/vp-targets', vpTargetsRoutes);
app.use('/api/star-of-week', starOfWeekRoutes);
app.use('/api/team', teamRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/business-units', businessUnitsRoutes);
app.use(express.static(path.join(__dirname, 'public')));

// Sanitized-data demo deployment (DEMO_MODE=true) serves a separate static file —
// public/dashboard.demo.html — a fork of dashboard.html with only its hardcoded
// name constants (ACTIVE_SALES_PERSONS, SALES_VP_NAMES, DELIVERY_HEAD_DEPARTMENTS,
// etc.) swapped to match the fictional roster in fixtures/demo/. See that file's own
// top-of-file comment for why this is a separate file rather than a runtime branch.
const isDemoMode = process.env.DEMO_MODE === 'true';
const DASHBOARD_FILE = isDemoMode ? 'dashboard.demo.html' : 'dashboard.html';

app.get('/', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.redirect('/auth/login');
  }
  res.sendFile(path.join(__dirname, 'public', DASHBOARD_FILE));
});

// A plain http.Server (rather than app.listen()'s implicit one) so Socket.io can
// attach to the same underlying server and share its port — the dashboard's chat tab
// talks to this same origin, no separate real-time server/port to configure.
const server = http.createServer(app);
const io = new SocketIoServer(server);
// Runs the same session middleware on every socket handshake, so socket.request.session
// is populated from the identical cookie/store the HTTP routes already trust.
io.engine.use(sessionMiddleware);
chatRoutes.attachIo(io);

io.on('connection', (socket) => {
  const user = socket.request.session && socket.request.session.user;
  if (!user) {
    socket.disconnect(true);
    return;
  }
  // Per-user room (not per-socket) — a user with the dashboard open in two tabs/devices
  // gets the live push in both, and routes/chat.js doesn't need to track socket ids.
  socket.join(`user:${user.id}`);
});

async function start() {
  // Doesn't depend on Postgres — start warming the sheet cache immediately, in
  // parallel with the DB connection below, so it's ready as early as possible.
  const allSheetSources = [...Object.values(SOURCES), ...LINKEDIN_SOURCES];
  startBackgroundRefresh(allSheetSources, SHEET_REFRESH_INTERVAL_MS);

  try {
    await initDb();
  } catch (err) {
    console.error('\nFailed to connect/initialize PostgreSQL:', err.message);
    console.error('Check PGHOST / PGUSER / PGPASSWORD / PGDATABASE in .env\n');
    process.exit(1);
  }

  await pushRoutes.initPushVapid();

  server.listen(PORT, () => {
    console.log(`antier · Insights server running on http://localhost:${PORT}`);
    console.log(`PostgreSQL: ${describeDb()}`);
    console.log(`Sheet cache: refreshing ${allSheetSources.length} sources every ${SHEET_REFRESH_INTERVAL_MS / 1000}s`);
    console.log('Login: email + password (POST /auth/login)');
    console.log('Chat: Socket.io live on the same port (see routes/chat.js)');
    console.log(`Push notifications: ${pushRoutes.isVapidConfigured() ? 'configured' : 'not configured (see routes/push.js)'}`);
    if (isDemoMode) console.log('DEMO_MODE=true — serving public/dashboard.demo.html with fixture data from fixtures/demo/, no real Google Sheets/LeadSquared calls.');
  });
}

start();
