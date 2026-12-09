# antier · Insights — project history & architecture handoff

This document exists so a developer picking this up cold can understand not just
*what* the code does, but *why* it's built this way — several parts look odd at
first glance and are odd on purpose, because they work around real, specific data
problems discovered during development. Reverting them "to clean up the code"
will silently reintroduce bugs that took real effort to find.

---

## 1. What this is

An internal executive dashboard for Antier Solutions, built for the CEO (Vikas
Jangra). It aggregates live data from several Google Sheets (published as CSV)
covering Sales bookings/pipeline, delivery receipts (EWMS), HR headcount, LinkedIn
outbound BDM activity, department salary costs, and company bank/investor funds —
and rolls it all up into per-VP goal tracking against a FY26-27 company target.

**Two deliverables exist, in this order of development:**

1. **`index.html`** — the original desktop dashboard. Tab bar at top, full data
   tables, wide layout. This is the "engine" — all the data-fetching and business
   logic was built and debugged here first. A copy is included at
   `deploy/reference-versions/index_desktop_original.html`.
2. **`mobile_dashboard.html`** — a UI reskin of the same engine into a mobile-first
   card/bottom-nav design, matching a mockup the CEO was sent by (presumably) a
   board member or advisor. **This is the one that then became `public/dashboard.html`
   in the server package** — i.e. the mobile version is the one going into
   production, not the original desktop one. The pre-server-integration standalone
   copy is included at `deploy/reference-versions/mobile_dashboard_standalone.html`
   for comparison against `public/dashboard.html` if you need to see exactly what
   the server integration changed (auth bootstrap, proxy URLs, removed password gate).

Both files share the same JavaScript "engine" (CSV fetching, parsing, HR-chain
resolution, currency conversion) almost verbatim — only the HTML/CSS/DOM-rendering
layer differs between them. If you fix a data bug in one, check whether the other
needs the same fix.

---

## 2. Architecture (current, server-based version)

```
Browser (public/dashboard.html)
   │  fetch('/api/data/bookings') — same-origin, no external URLs visible
   ▼
Express server (server.js)
   │  requireAuth → requireDataAccess(key) middleware chain
   ▼
routes/data.js  (proxies + 30s in-memory cache)
   │  fetch(realGoogleSheetURL)
   ▼
Google Sheets (published-to-web CSV endpoints)
```

- **No database anywhere.** All "data" is Google Sheets CSVs, fetched live on
  each page load (with a 30-second server-side cache to avoid hammering Google
  when multiple people load the dashboard at once). This was an explicit
  requirement — CSVs stay the source of truth, not a DB.
- **Auth**: Google OAuth (`passport-google-oauth20`), restricted to a configured
  Workspace domain. Session cookie via `express-session` (in-memory store by
  default — see README's "Scaling the session store" if this needs to survive
  server restarts or run on more than one instance).
- **RBAC**: role → allowed tabs + allowed data-source keys, defined in
  `config/accessMap.js`. Enforcement happens **twice**: the frontend hides nav
  buttons for tabs a role can't see (cosmetic), and the backend's
  `requireDataAccess` middleware returns a flat 403 on the actual proxy endpoint
  regardless of what the UI shows (the real security boundary).
- **Known gap**: RBAC currently works at the tab/data-source level, not the row
  level. A Delivery VP who can see the Receipts tab sees *all* verticals'
  receipts, not just their own. Fixing this means porting the HR-resolution
  engine (section 4 below) to run server-side too, so the proxy can filter rows
  before sending them down. Not done yet — flagged as future work in the
  server's README.

---

## 3. Data sources (all published Google Sheets, as CSV)

| Source | What it contains | Used by |
|---|---|---|
| Bookings | One row per sales deal: Sales Person, Booking value, Receipt Amount, Project Owner, Sales Category (Fresh/Crossell/Upsell/Milestone), Quarter, FY | Sales tab, Goal tab, Department P&L |
| Pipeline | LeadSquared CRM export, one row per open lead at "Proposal Shared" stage: LeadOwner, OrderValue, CreatedOn | Sales tab, Goal tab, Sales Pipeline tab |
| EWMS | Delivery payment projections per vertical: DivisionHead, Received, Pending, Quarter/Year | Receipts tab, Goal tab (delivery VPs' "Pipeline" = EWMS Pending) |
| HR | Employee roster: Name, Department, Designation, TeamLead, EmployeeStatus, EmployeeCode, etc. | HR tab, and critically — the name-resolution engine (section 4) |
| HR Cost sheet | A single messy multi-table Google Sheet with FOUR different tables stacked in it: (1) department headcount/salary by month, (2) an ASB turnover mini-table, (3) a "Financial Position" bank/investor-fund block, (4) marketing ad spend. Only (1) and (3) are currently parsed. | Performance tab (Department P&L), Funds tab |
| LinkedIn ×9 | One CSV per BDM (business development manager), each row = one prospect contacted, with a funnel status field | Outreach tab |

**Important**: the HR Cost sheet's multi-table structure is fragile by nature —
it's a human-maintained spreadsheet, not a database export. The parser
(`parseHrCostSheet` / `parseFinancialPositionBlock`) makes structural assumptions
(e.g. splits Bank Fund vs Investor Fund at a row literally containing "Total
Banking Operational Fund") rather than hardcoding exact row names, specifically
because the row names in this sheet **have already changed once** during
development and broke a hardcoded-name version. See section 5 for the specific
history.

---

## 4. The HR name-resolution engine — why it's complicated

This is the single most bug-prone part of the whole codebase, and most of the
back-and-forth during development was fixing this. Understand this section before
touching any of `resolveSalesRepIdentity`, `resolveVpForDeliveryHead`, or
`walkUpToVp`.

**The problem**: Bookings/Pipeline rows identify a person by a name string (often
just a first name, e.g. `"Gaurav"`, `"Daljinder"`). To roll their numbers up to
the correct VP, the code has to find that person in the HR sheet and walk up their
`TeamLead` chain until it finds a VP. This sounds simple and repeatedly wasn't,
because:

1. **HR has genuine duplicate names.** More than one "Gagandeep Singh", more than
   one "Arun ___", at least one collision on "Nitin Kumar" where the wrong person
   (a Tech Defi engineer, not a Sales rep) was being matched instead of the
   intended Sales rep, because a bare first-name lookup picked whichever HR row
   happened to appear first in the sheet.
   - **Fix**: `KNOWN_NAME_OVERRIDE_EMPLOYEE_CODES` / `KNOWN_FIRST_NAME_OVERRIDE_EMPLOYEE_CODES`
     in the resolution function — explicit EmployeeCode-based overrides for known
     collisions. Add more here as new collisions are found; don't try to make the
     general matching logic "smarter" to guess correctly, since that's exactly
     what caused the original bug.

2. **Department strings don't say what you'd expect.** The code originally
   checked `Department === 'Sales'` exactly. Real HR data uses
   `"Sales - Gaurav Sahni"`, `"Sales - Karan Bhai"` etc. — a different string per
   VP's sub-team. The fix was a prefix-match helper (`isSalesDept`,
   `/^sales\b/i`), not a hardcoded list.

3. **Not everyone with "VP" responsibilities has "VP" in their job title.** Some
   delivery heads are literally titled "Delivery Manager" — the original
   VP-detection regex (`isVpDesignation`, looking for "Vice President" or "VP" in
   the Designation field) missed these people entirely, silently dropping their
   whole vertical's revenue into "unmapped." **Fix**: delivery heads are no longer
   required to satisfy a designation regex at all — every entry in
   `CANONICAL_DELIVERY_HEADS` / `DELIVERY_HEAD_DEPARTMENTS` is treated as a VP for
   this rollup by definition, since that's literally what those constants mean.

4. **Some real VPs don't appear in the HR reporting chain at all** ("Daljinder",
   "Nitin Sokhey" — their bookings/pipeline exist, but no amount of HR-chain
   walking resolves them to a VP, for reasons that were never fully diagnosed —
   possibly they're not in the HR sheet under a name that matches, or their
   `TeamLead` chain is broken/blank). **Fix**: `STANDALONE_VP_NAMES` — these two
   names bypass HR resolution entirely and become their own VP bar directly, no
   chain-walking involved. If a similar case comes up again, add it here rather
   than trying to force it through the normal path.

5. **A "Not Yet Mapped to a VP" diagnostic panel exists on the Goal tab
   specifically because of all the above.** Any booking/receipt/pipeline value
   that fails resolution shows up there with its source name and value, rather
   than silently vanishing. **Do not remove this panel** — it's the only way
   anyone will notice a *new* name-collision bug in the future without manually
   auditing every VP's numbers.

**One deliberate design choice**: Sales-side "Pipeline" (CRM open opportunities)
and delivery-side "Pipeline" (EWMS Pending payments) are fundamentally different
concepts that happen to share a column in the VP rollup chart/table. A Sales VP's
"Pipeline" is real CRM pipeline value; a Delivery VP's "Pipeline" is their
vertical's EWMS Pending total, because delivery verticals don't have CRM
opportunities at all. This is intentional, not a bug — see the code comment above
`pipelineVals` in `renderGoals()`.

---

## 5. Feature-by-feature notes (things a developer should know per tab)

### Goal tab (FY26-27 rollup / "VP Leader — Achieved vs Pipeline")
- "Achieved" = Booking value for Sales VPs, Receipts collected for Delivery VPs.
- Per-VP quarterly targets (`VP_TARGETS_CSV`) were never actually configured by
  the business — the constant is an empty string. Every "% of Goal" calculation
  correctly shows "Goal not set" rather than a fake 0% or fabricated placeholder
  number. If/when that sheet gets created, just fill in `VP_TARGETS_CSV`.
- The "Not Yet Mapped to a VP" panel (section 4) lives here.

### Sales tab
- The Sales-person roster (`ACTIVE_SALES_PERSONS`) is a hardcoded list of first
  names matching literally what's typed in the Bookings sheet's "Sales Person"
  column. If a new sales rep joins, add their first name here or their bookings
  won't show up in the "Active Only" filter.
- "Management" is a literal, valid value in that same column — bookings not
  attributed to an individual rep. It's treated as its own pseudo-entity in
  several places (Department P&L, the Goal tab's unmapped panel), not an error.

### Receipts tab
- Delivery head name aliasing (`DELIVERY_HEAD_ALIASES`, `canonicalDeliveryHead`)
  exists because the same person appears under a short name in some sheets
  ("Gagan") and a full name in others ("Gagandeep Singh"). Add new aliases here
  if a delivery head's receipts stop showing up correctly after a name change.

### Sales Pipeline tab (was "Portfolio" — renamed per CEO's mockup)
- Reuses the exact same Pipeline data as the Sales tab's "Open Pipeline" section,
  just presented as a health pie (Fresh/Aging/Stale by age) + flat client list
  instead of grouped-by-owner. Not a separate data fetch.

### VP Board tab
- Leaderboard-card presentation of the same `lastGoalVpRows` the Goal tab
  computes — not a separate rollup. Clicking a card jumps to the Goal tab with
  that VP's drilldown pre-opened (`jumpToGoalDrilldown`).

### Outreach tab (was "LinkedIn")
- 9 separate CSV sources, one per BDM. If a BDM leaves or a new one is added,
  update `LINKEDIN_SOURCES` (frontend) — in the server version, that list moved
  to `config/dataSources.js` and the frontend just requests
  `/api/data/linkedin/0` through `/8` by index.
- Funnel stage aliasing (`LI_STATUS_ALIASES`) handles legacy status names from
  before the BDM team's stage taxonomy was finalized.

### Funds tab (was "Bank (Treasury)")
- Parses the same "HR Cost" sheet's Financial Position block (section 3). This
  went through several iterations:
  1. Originally hardcoded exact item names (`Indian Bank Balance`,
     `Mutual Funds`, etc.) — broke when the sheet's item list changed.
  2. Now splits Bank Fund vs Investor Fund structurally, at a row containing
     "Total Banking Operational Fund" (a running subtotal), not by name list.
  3. Handles case-duplicate rows ("Investor Funds" vs "Investor funds") by
     merging case-insensitively.
  4. "Investor Funds FDR" and "PMS Funds" are folded into a single displayed
     "Investor Funds" line, and the *standalone* "Investor Funds" row's own
     value is deliberately discarded (not summed) — per Vikas's explicit
     correction, that row was a stale/duplicate label, not a real additional
     amount. See `IGNORE_OWN_VALUE_LABELS` in `parseFinancialPositionBlock`.
  5. "Mutual Fund - Gratuity" and "OD Available to Use" were later split out
     into their own named cards + KPIs, separate from the general Investor Fund
     total, because they're conceptually different (a liability provision, and
     unused credit headroom, respectively — not free investment capital).
- **Unresolved open question, flagged to Vikas but not yet answered**: whether
  "OD Available to Use" (unused overdraft limit, not actual cash) should count
  toward the "Total Liquidity" KPI at all. Currently it does. Worth confirming
  with Finance before this number gets quoted anywhere important.

### Investments tab
- Still a placeholder — waiting on a CSV from the CFO (Ashish) with a portfolio-
  company investment schedule. A recommended column format was proposed earlier
  in the project (CompanyName, InvestmentDate, InstrumentType, AmountInvested,
  Currency, OwnershipPct, CurrentValuation, Stage, Status, ExitDate, ExitValue,
  Notes) but the sheet doesn't exist yet.

### HR tab
- Headcount figures explicitly exclude "Inactive" status employees, per a CEO
  requirement — Working + Benched + Resigned + PIP only.

### Performance tab (Department P&L — Cost vs Revenue)
- This is the most computationally involved tab. Salary Cost comes from the HR
  Cost sheet in **raw INR rupees**; Revenue (Booking/Receipts) is already in the
  app's internal USD-equivalent unit. A real bug existed here where cost was fed
  directly into the currency formatter without converting — under the $ toggle it
  showed rupee figures mislabeled as dollars (~84x too large); under the ₹ toggle
  it double-converted. Fixed by dividing raw INR by the exchange rate before any
  formatting. If you ever add a new cost-sheet-derived number, check this
  conversion is applied — it's easy to reintroduce.
- Revenue is matched to the **same quarter the cost sheet covers**
  (`monthLabelToQuarterFy`, `sumCostForQuarter`), independent of whatever
  Quarter/FY the person has toggled in the top filter bar — otherwise a fixed
  historical cost quarter gets compared against a currently-selected, unrelated
  revenue period, producing nonsense margins.
- Two departments' revenue attribution required manual reconciliation:
  - **ASB**: Bookings/Receipts attribute ASB revenue to "Deepak," but the cost
    sheet lists ASB's headcount/salary under "Gurinder Singh." Per Vikas's
    instruction, these are merged into one combined "Deepak (ASB + Technology &
    Digital Operations)" row — summing both cost lines, joined once to Deepak's
    single combined revenue figure (`MERGED_ROW_LABEL_OVERRIDES`).
  - **"Management"**: the cost sheet's Management line is joined to the literal
    Booking rows where Sales Person = "Management" (not run through the normal
    VP-resolution chain — see `type: 'literal_sales_person'` in
    `HR_COST_LABEL_MAP`).
- Table has both horizontal and vertical grid lines and short-form (K/M, Cr/L)
  currency formatting — this was a specific late-stage polish request; if you
  add new tables elsewhere, they intentionally do NOT have this treatment.

---

## 6. The UI redesign (mobile-first)

Partway through the project, the CEO received a mockup from elsewhere (a static
HTML file, `antier_insights_dashboard.html`, not connected to real data) and
asked for the dashboard's look to match it. Rather than rebuilding from scratch,
the existing tab-based structure was reskinned:

- Top tab bar → fixed bottom nav bar (mobile convention), horizontally scrollable
  to fit more tabs than the mockup's original 5.
- Desktop `<header>` → navy "hero" card showing Total Liquidity + KPI chips (the
  chips were later removed per Vikas's request — the header now just shows the
  headline number).
- Two tabs that didn't exist before were added purely for visual parity with the
  mockup, both built from data the dashboard already computed rather than new
  fetches: **Sales Pipeline** (health pie) and **VP Board** (leaderboard cards).
- All existing tabs (LinkedIn/Outreach, HR, Funds, Investments, Performance) were
  kept and added as extra scrollable bottom-nav items, per Vikas's explicit
  choice not to drop anything from the original desktop version.
- Responsive: single-column card stack under ~860px, multi-column CSS grid above
  that, so it isn't just a narrow phone layout stretched across a monitor.

---

## 7. Server / RBAC layer

Built last, after the mobile UI was finalized. See the server package's own
`README.md` for setup steps and `deploy/TESTING_CHECKLIST.md` for the QA process
before going live. The short version of what exists:

- `config/accessMap.js` — edit this when someone joins/leaves/changes role.
  Currently has **placeholder email addresses** — must be replaced with real
  ones before production use.
- `config/dataSources.js` — the actual Google Sheet URLs, moved server-side so
  they no longer appear in the browser's page source.
- A branded login page (`/auth/login`) was added after the initial build — the
  first version skipped straight to Google's bare consent screen.
- Tested (with a throwaway test harness, not shipped) against simulated logins
  for: wrong domain (denied), unlisted employee (narrow default role), HR role,
  and leadership role. Real Google OAuth and real Sheet fetches have **not**
  been tested end-to-end, since that needs real credentials and the sandbox this
  was built in can't reach Google's servers.

---

## 8. Known limitations / suggested next steps, in rough priority order

1. **Replace placeholder emails in `accessMap.js`** before anyone real logs in.
2. **Row-level RBAC** (section 2) — currently a Delivery VP sees all verticals'
   receipts, not just their own, within a tab they're allowed to see.
3. **Resolve the ASB ownership question** with the business (is it really
   Deepak, or should the cost sheet's "Gurinder Singh" be treated as the real
   owner and revenue re-attributed?) — currently merged as a workaround, not a
   resolved answer.
4. **VP_Targets sheet** doesn't exist yet — once it does, wire up
   `VP_TARGETS_CSV` and the Goal/VP Board tabs' "Goal not set" states will
   populate automatically.
5. **Investments tab** needs the CFO's portfolio CSV.
6. **Confirm with Finance** whether "OD Available to Use" should count toward
   Total Liquidity.
7. **Session store** — swap the default in-memory store for `connect-redis` (or
   similar) before this needs to survive server restarts without logging
   everyone out, or before running more than one server instance.
