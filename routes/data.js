const express = require('express');
const Papa = require('papaparse');
const { requireAuth, requireDataAccess } = require('../middleware/auth');
const { SOURCES, LINKEDIN_SOURCES } = require('../config/dataSources');
// Every sheet is kept warm by a background refresh (see sheetCache.js + server.js) —
// getCachedCsv() just reads whatever's already in memory, so a request never waits on
// a live Google Sheets round-trip except right after a cold server start.
const { getCachedCsv: fetchCsvText } = require('../sheetCache');
const { fetchRecentLeads, fetchLeadsCreatedSince, fetchActivitiesForLead, fetchResponseMetrics, fetchLastTouchByLead } = require('../leadsquared');
const { getUsdInrRate } = require('../fxRate');

// How many days back the Marketing tab's LeadSquared fetch covers — all of that tab's
// breakdowns (including "Last 10 Days") are computed client-side from this one fetch,
// same pattern as the Outreach tab's "Last 7 Days" chart deriving from its full dataset.
const MARKETING_LEADS_DAYS = 90;

const router = express.Router();

function sendCsv(res, text){
  res.type('text/csv').send(text);
}

// Every route below requires a valid, authorized session first.
router.use(requireAuth);

router.get('/bookings', requireDataAccess('bookings'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.bookings)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Bookings sheet', detail: err.message }); }
});

router.get('/ewms', requireDataAccess('ewms'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.ewms)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch EWMS sheet', detail: err.message }); }
});

router.get('/hr', requireDataAccess('hr'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.hr)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch HR sheet', detail: err.message }); }
});

// Reduced view of the HR sheet — only the columns needed to resolve someone up their
// reporting chain to a VP for the Goal tab's rollup. Deliberately excludes every
// sensitive column (email, gender, pay type, bench/resign/PIP dates) so roles like
// salesVp/deliveryVp/finance — which need a working Goal tab but shouldn't see full HR
// records — can be granted this without exposing that data. See config/accessMap.js's
// "orgChart" data key.
const ORG_CHART_FIELDS = ['EmployeeCode', 'Name', 'Department', 'Designation', 'TeamLead'];

router.get('/org-chart', requireDataAccess('orgChart'), async (req, res) => {
  try {
    const hrCsvText = await fetchCsvText(SOURCES.hr);
    const { data } = Papa.parse(hrCsvText, { header: true, skipEmptyLines: true });
    const reduced = data.map(row => {
      const out = {};
      ORG_CHART_FIELDS.forEach(field => { out[field] = row[field] || ''; });
      return out;
    });
    sendCsv(res, Papa.unparse(reduced));
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch org chart', detail: err.message });
  }
});

router.get('/hrcost', requireDataAccess('hrcost'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.hrcost)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch HR cost sheet', detail: err.message }); }
});

router.get('/dept-cost', requireDataAccess('deptCost'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.deptCost)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Department Cost sheet', detail: err.message }); }
});

router.get('/financial-position', requireDataAccess('financialPosition'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.financialPosition)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Financial Position sheet', detail: err.message }); }
});

router.get('/company-dashboard', requireDataAccess('companyDashboard'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.companyDashboard)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Company Dashboard sheet', detail: err.message }); }
});

// Business Units tab's "Student Enrollments" section — same 'companyDashboard' data key
// as the route above, since these are sub-sections of that same tab, not a separate grant.
router.get('/asb-enrollment', requireDataAccess('companyDashboard'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.asbEnrollment)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch ASB enrollment sheet', detail: err.message }); }
});

router.get('/partnerverse-enrollment', requireDataAccess('companyDashboard'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.partnerverseEnrollment)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Partnerverse enrollment sheet', detail: err.message }); }
});

router.get('/jusst-enrollment', requireDataAccess('companyDashboard'), async (req, res) => {
  try { sendCsv(res, await fetchCsvText(SOURCES.jusstEnrollment)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch JUSST enrollment sheet', detail: err.message }); }
});

// Sales Pipeline tab's "Pipeline by Product" section — see config/dataSources.js's
// comment. Returns an empty CSV (not an error) while the sheet doesn't exist yet, so the
// frontend's empty-state message renders instead of a red error banner.
router.get('/product-pipeline', requireDataAccess('productPipeline'), async (req, res) => {
  if (!SOURCES.productPipeline) return sendCsv(res, '');
  try { sendCsv(res, await fetchCsvText(SOURCES.productPipeline)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Product Pipeline sheet', detail: err.message }); }
});

// Govt Projects tab — see config/dataSources.js's comment. Same "empty CSV, not an error,
// while the sheet doesn't exist yet" pattern as /product-pipeline above.
router.get('/govt-projects', requireDataAccess('govtProjects'), async (req, res) => {
  if (!SOURCES.govtProjects) return sendCsv(res, '');
  try { sendCsv(res, await fetchCsvText(SOURCES.govtProjects)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Govt Projects sheet', detail: err.message }); }
});

// Same gates/pattern as /govt-projects above — see config/dataSources.js's comments on
// govtInvoiceMapping/govtWorkOrderReceived for what each of these actually is.
router.get('/govt-invoice-mapping', requireDataAccess('govtProjects'), async (req, res) => {
  if (!SOURCES.govtInvoiceMapping) return sendCsv(res, '');
  try { sendCsv(res, await fetchCsvText(SOURCES.govtInvoiceMapping)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Govt Invoice Mapping sheet', detail: err.message }); }
});
router.get('/govt-work-order-received', requireDataAccess('govtProjects'), async (req, res) => {
  if (!SOURCES.govtWorkOrderReceived) return sendCsv(res, '');
  try { sendCsv(res, await fetchCsvText(SOURCES.govtWorkOrderReceived)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch Govt Work Order Received sheet', detail: err.message }); }
});

router.get('/linkedin/:idx', requireDataAccess('linkedin'), async (req, res) => {
  const idx = parseInt(req.params.idx, 10);
  const url = LINKEDIN_SOURCES[idx];
  if (!url) return res.status(404).json({ error: `No LinkedIn source at index ${idx}` });
  try { sendCsv(res, await fetchCsvText(url)); }
  catch (err) { res.status(502).json({ error: 'Failed to fetch LinkedIn sheet', detail: err.message }); }
});

// Lets the frontend discover how many LinkedIn sources exist without hardcoding the
// count in two places.
router.get('/linkedin-count', requireDataAccess('linkedin'), (req, res) => {
  res.json({ count: LINKEDIN_SOURCES.length });
});

router.get('/marketing/leads', requireDataAccess('marketing'), async (req, res) => {
  try {
    const leads = await fetchRecentLeads(MARKETING_LEADS_DAYS);
    res.json({ leads });
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch LeadSquared leads', detail: err.message });
  }
});

// Leads created since a given date (YYYY-MM-DD) — used only by the Sales tab's "Lead
// Assigned"/"Conversion %" columns. The route above is activity-based (misses a lead
// created in-window that hasn't been touched since — see fetchLeadsCreatedSince's
// comment in leadsquared.js), so those columns need this separate, CreatedOn-based
// fetch instead of the shared 90-day feed every other tab uses.
router.get('/marketing/leads-created-since', requireDataAccess('marketing'), async (req, res) => {
  const since = req.query.since;
  if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
    return res.status(400).json({ error: 'since query param must be YYYY-MM-DD' });
  }
  try {
    const leads = await fetchLeadsCreatedSince(new Date(since + 'T00:00:00Z'));
    res.json({ leads });
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch LeadSquared leads by creation date', detail: err.message });
  }
});

// One lead's full activity timeline (emails, calls, SMS, stage/owner changes) — powers
// the Marketing tab's "Lead Activities" popup, so a VP can see this without a separate
// LeadSquared login.
router.get('/marketing/leads/:prospectId/activities', requireDataAccess('marketing'), async (req, res) => {
  try {
    const activities = await fetchActivitiesForLead(req.params.prospectId);
    res.json({ activities });
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch lead activities', detail: err.message });
  }
});

// Aggregate lead-response-time metrics (avg/median time to first reachout, % reached
// within 1h/24h, touches per lead, % not yet touched) — powers the Marketing tab's "Lead
// Response Performance" table. One LeadSquared call per lead in the window internally
// (see fetchResponseMetrics), so the first load for a given window can take up to a
// minute; cached 5 minutes after that.
const RESPONSE_METRICS_MAX_DAYS = 30; // beyond this the per-lead-activity-call cost gets steep
router.get('/marketing/response-metrics', requireDataAccess('marketing'), async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), RESPONSE_METRICS_MAX_DAYS);
  try {
    const metrics = await fetchResponseMetrics(days);
    res.json(metrics);
  } catch (err) {
    res.status(502).json({ error: 'Failed to compute lead response metrics', detail: err.message });
  }
});

// Real last-activity timestamp per lead (any logged event, not just an outbound reach-
// out) for leads created in the same MARKETING_LEADS_DAYS window — powers the Overview
// tab's "needs a follow-up" Smart Insight. Same cost profile as /response-metrics above
// (one LeadSquared call per lead, capped/cached — see fetchLastTouchByLead), fixed to the
// Marketing tab's own 90-day window rather than a caller-supplied days param.
router.get('/marketing/last-touch', requireDataAccess('marketing'), async (req, res) => {
  try {
    const data = await fetchLastTouchByLead(MARKETING_LEADS_DAYS);
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: 'Failed to compute lead last-touch activity', detail: err.message });
  }
});

// Live USD/INR market rate — only Gaurav Sahni's account uses this (see dashboard.html's
// applyRoleBasedNav), to lock his display to a fixed rate ₹5 below the real market price
// instead of the app's own editable default rate. No requireDataAccess gate: this isn't
// sheet data, just an FX quote, and any authenticated user is fine to see it.
router.get('/fx-rate', async (req, res) => {
  try {
    const usdInr = await getUsdInrRate();
    res.json({ usdInr });
  } catch (err) {
    res.status(502).json({ error: 'Failed to fetch USD/INR rate', detail: err.message });
  }
});

module.exports = router;
