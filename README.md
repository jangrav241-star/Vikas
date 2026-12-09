# antier · Insights — internal server

Replaces the Vercel + client-side-password setup with:
- **Real login**: Google OAuth, restricted to your company's Workspace domain
- **Role-based access**: each person sees only the tabs their role allows (`config/accessMap.js`)
- **Hidden data sources**: the actual Google Sheet URLs live only on the server (`config/dataSources.js`) — they never appear in the browser's page source anymore, and each proxy endpoint checks the logged-in person's role before fetching anything

This was tested end-to-end in a sandboxed environment (domain rejection, per-role tab/data restrictions, unlisted-employee fallback, dashboard page gating) — see "What was tested" at the bottom. It has **not** been tested against real Google OAuth or your real Google Sheets, since that requires your actual credentials and network access this environment doesn't have.

## 1. Install

Requires Node.js 18+.

```bash
npm install
```

## 2. Google OAuth setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → create a project (or use an existing one your IT team manages).
2. **APIs & Services → OAuth consent screen**:
   - User type: **Internal** (if you're on Google Workspace — this alone restricts login to your org, before your own domain check even runs) or **External** with publishing status "Testing"/"In production" if Internal isn't available on your plan.
   - Fill in app name ("antier · Insights"), support email, etc.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorized redirect URIs: add your real callback URL, e.g. `http://your-internal-server:3000/auth/google/callback` (or your real domain once behind HTTPS, e.g. `https://insights.antiersolutions.com/auth/google/callback`)
4. Copy the generated **Client ID** and **Client Secret**.

## 3. Configure

```bash
cp .env.example .env
```

Fill in `.env`:
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — from step 2
- `GOOGLE_CALLBACK_URL` — must exactly match the redirect URI you added in step 2
- `SESSION_SECRET` — generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `PORT` — whatever's free on your server
- `NODE_ENV=production` once you're behind real HTTPS (see step 5)

Then edit **`config/accessMap.js`**:
- Set `ALLOWED_DOMAIN` to your real Google Workspace domain
- Fill in the `USERS` map with real email → role pairs (placeholders are there now — Vikas, the VPs, HR, Finance)
- Adjust the `ROLES` themselves if the tab groupings aren't quite right for your org (it's plain JS objects/arrays, no build step needed — edit and restart the server)

## 4. Run it

```bash
npm start
```

Visit `http://localhost:PORT` (or your server's address). You'll be redirected to Google login, then back to the dashboard.

## 5. Deploying for real use

- **Put it behind HTTPS.** Google OAuth callbacks and session cookies both expect this in production. Easiest options: an `nginx` or `Caddy` reverse proxy in front of this Node process, or your cloud provider's load balancer with TLS termination.
- **Keep the process alive.** Use `pm2` (`pm2 start server.js --name antier-insights`) or a `systemd` unit, so it restarts if it crashes or the server reboots.
- **Scaling the session store.** The default (`express-session`'s `MemoryStore`) keeps everyone's login in the Node process's memory — fine for one server, but it forgets all logins on every restart/deploy, and won't work if you ever run more than one instance behind a load balancer. If either becomes a problem, swap in `connect-redis` (a few lines in `server.js` where the `session(...)` middleware is configured) — Redis is the standard choice here.

## What was tested (in this sandbox, without real Google/Sheets access)

Verified with a temporary test harness (not shipped) that logged in as different fake users directly, bypassing only the Google OAuth screen itself:

| Scenario | Expected | Result |
|---|---|---|
| Login from a non-company domain (`@gmail.com`) | Denied everywhere | ✅ `403` on `/auth/me` and every `/api/data/*` route |
| Login from company domain, not listed in `USERS` | Falls back to the narrow `unlisted` role (just the Goal tab) | ✅ `tabs: ["goal"]`, HR data `403`, Bookings data passed the role check |
| HR role | Sees HR + Goal tabs only | ✅ HR data passed the role check, EWMS data `403` |
| Leadership role (Vikas) | Sees everything, dashboard page itself loads | ✅ All data sources passed the role check, `/` returned the dashboard HTML |

"Passed the role check" above means the request correctly got past `requireAuth`/`requireDataAccess` and attempted the real fetch to Google — which then failed with `502` in this sandbox because this environment's network doesn't have access to `docs.google.com`. On your real server (which has normal internet access) those same requests will return actual CSV data with `200`, not `502`.

**Not yet tested, and worth doing once you're set up**: the real Google OAuth consent screen end-to-end (this needs your real Client ID/Secret), and the real Google Sheets fetches (this needs your real server's internet access). Both should work off this same code — the parts that were mocked here (`passport`'s Google strategy callback, and `fetch()` against real sheet URLs) are thin, well-tested library code, not custom logic that was skipped.

## What's role-scoped and what isn't (yet)

Access control here works at the **tab / data-source level** — e.g. a Sales VP's role doesn't include the `hr` data key at all, so `/api/data/hr` is a flat `403` for them regardless of what the UI shows. That's a real security boundary, not just a hidden button.

What it does **not** yet do is filter rows *within* a data source — e.g. every Delivery VP who can see the Receipts tab currently sees all verticals' receipts, not just their own. Adding that (VP-level row filtering) means porting the dashboard's HR-resolution logic (the `resolveVpForDeliveryHead` / `resolveSalesRepIdentity` engine) to run server-side too, so the proxy can filter before sending data down. That's a meaningful next chunk of work — happy to build it once the login/role layer above is confirmed working with your real accounts.

## 6. Sanitized-data demo deployment

A separate, fictional-data deployment exists for showing the dashboard to prospects/
investors without exposing any real Antier figures — covers Overview, Sales, Sales
Pipeline, and the Goal/VP Board rollup only.

To run it: copy `.env.demo.example` to `.env` on a **separate** instance (its own
Postgres database, never the production one), then start the server normally. With
`DEMO_MODE=true` set:

- All data comes from `fixtures/demo/` (a made-up company/people/numbers — regenerate
  with `node scripts/generateDemoFixtures.js`), not real Google Sheets or LeadSquared.
- `scripts/seedUsers.js` additionally seeds one login (`DEMO_LOGIN_EMAIL`/
  `DEMO_LOGIN_PASSWORD`) with the `demo` role (`config/accessMap.js`), scoped to just
  those four tabs.
- The server serves `public/dashboard.demo.html` instead of `public/dashboard.html` —
  same engine, a fictional name roster swapped into the VP-rollup resolution constants
  (see that file's own top-of-file comment), plus a persistent "DEMO DATA" banner.

Vercel isn't a fit for this app (long-running process, Socket.io, in-memory sessions,
a background refresh interval) — Railway, Render, Fly.io, or a second PM2/systemd
service + nginx vhost on the existing VPS all work with the current `Dockerfile`
unchanged.
