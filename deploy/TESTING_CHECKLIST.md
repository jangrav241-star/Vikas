# antier · Insights server — pre-deployment test checklist

Work through this in order. Each item should be checked on a TEST setup first
(separate OAuth redirect URI / separate port from anything real) — don't point
this at the real production domain until everything below passes.

## Setup
- [ ] `npm install` completes with no errors
- [ ] `.env` filled in (real Client ID/Secret from Vikas, generated SESSION_SECRET, correct PORT)
- [ ] `config/accessMap.js` — `ALLOWED_DOMAIN` set correctly, at least the test accounts added to `USERS`
- [ ] `npm start` — server boots, prints its "running on" message, no crash

## Login flow
- [ ] Visiting the server's URL while logged out redirects to `/auth/login`
- [ ] `/auth/login` shows the branded "Sign in with Google" page (not a bare Google screen)
- [ ] Clicking through actually completes Google's OAuth consent screen and lands back on the dashboard
- [ ] Logging in with a Google account **not** on the company domain is rejected (should land on the "Access denied" page, not the dashboard)
- [ ] Logging in with a domain account that is **not** listed in `accessMap.js`'s `USERS` still logs in, but only sees the narrow default (Goal tab only) — confirms the "new hire isn't locked out" fallback works as intended
- [ ] Logout button actually ends the session — visiting the dashboard URL again afterward redirects back to login, doesn't just show a logged-out-looking page while still authenticated

## Role-based access — repeat per role you've configured (Leadership, Sales VP, Delivery VP, HR, Finance)
- [ ] Bottom nav shows exactly the tabs that role's entry in `accessMap.js` lists — nothing extra, nothing missing
- [ ] Every visible tab actually loads real data (not blank/error) — this is the part that can't be tested without real internet access to Google Sheets, so this MUST be tested from the real deployment server, not just a laptop
- [ ] Manually hitting a data endpoint the role shouldn't have (e.g. a Sales VP hitting `/api/data/hr` directly in the browser bar) returns a 403, not data — confirms the restriction is enforced server-side, not just hidden in the UI

## Session behavior
- [ ] Refreshing the page mid-session keeps you logged in
- [ ] Session survives normal use for a while (don't need to re-login every few minutes)
- [ ] After the server process restarts, you do have to log in again (expected with the default in-memory session store — not a bug, just something to be aware of; see README's "Scaling the session store" if this needs to survive restarts)

## Server resilience
- [ ] Stopping and restarting the process (`npm start` again, or via systemd/pm2) brings the server back up cleanly
- [ ] If using systemd: `sudo systemctl restart antier-insights` works, and `systemctl status` shows it running
- [ ] If using PM2: `pm2 restart antier-insights` works, and `pm2 logs` shows no repeated crash loop

## Only once ALL of the above passes on the test setup
- [ ] Update `GOOGLE_CALLBACK_URL` in `.env` to the real production URL
- [ ] Add that real URL as an authorized redirect URI in Google Cloud Console (keep the test one too, or remove it once done)
- [ ] Swap `accessMap.js`'s `USERS` from test accounts to real employee emails
- [ ] Re-run the Login flow and Role-based access sections above one more time against production, with real accounts, before telling anyone else it's live
