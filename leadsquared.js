// ============================================================================
// leadsquared.js — thin client for LeadSquared's CRM API, powering the Marketing
// tab (marketingVp role). Auth is via accessKey/secretKey query params — never
// exposed to the browser, only this server-side module ever reads them (see
// LEADSQUARED_HOST/ACCESS_KEY/SECRET_KEY in .env).
//
// Endpoint: POST {host}LeadManagement.svc/Leads.RecentlyModified — confirmed
// against the real account (LeadSquared's metadata publishing is disabled, so
// this isn't in any auto-discoverable service listing; found by testing candidate
// method names against the live API and checking 404 vs 405 responses).
//
// This endpoint caps at 5000 leads per call (confirmed: a 90-day window
// returned "RecordCount": 8229 but only 5000 leads), ordered by ModifiedOn
// descending, so larger windows need pagination — done here by walking the
// ToDate boundary back to the oldest record's ModifiedOn from the previous page
// and re-querying, until a partial page (< 5000) signals no more data remains.
// ============================================================================

const fs = require('fs');
const path = require('path');

const PAGE_SIZE = 5000;
const MAX_PAGES = 10; // safety cap (10 * 5000 = 50k leads) — far beyond any realistic window

// DEMO_MODE (see fixtures/demo/leads.json, config/dataSources.js, sheetCache.js) serves
// a fixed fictional lead list instead of ever calling the real LeadSquared API — this
// is the only place that fixture gets read, so every consumer below (fetchRecentLeads,
// fetchLeadsCreatedSince) just filters/reshapes the same in-memory array.
const DEMO_MODE = process.env.DEMO_MODE === 'true';
let demoLeadsCache = null;
function loadDemoLeads(){
  if (!demoLeadsCache) {
    const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'demo', 'leads.json'), 'utf8');
    demoLeadsCache = JSON.parse(raw);
  }
  return demoLeadsCache;
}

// Only these attributes are kept from LeadSquared's much larger (136+ field)
// per-lead attribute list — see the Marketing tab's breakdowns for what each is used for.
const ATTRS_TO_KEEP = [
  'ProspectID', 'FirstName', 'LastName', 'EmailAddress', 'Phone', 'Company',
  'Source', 'SourceCampaign', 'SourceMedium', 'SourceContent',
  'ProspectStage', 'OwnerId', 'OwnerIdName', 'OwnerIdEmailAddress',
  'CreatedOn', 'ModifiedOn', 'LeadLastModifiedOn',
  'ProspectActivityDate_Max', 'ProspectActivityDate_Min',
  'Revenue', 'Score', 'mx_Industry', 'mx_Product', 'mx_Product_Category', 'mx_Lead_Channel',
  'mx_Country', 'mx_City', 'mx_State',
  // Free-text form submission LeadSquared assembles at capture time (Name/Email/Phone/
  // Mobile/Nature of Work/Purpose/Preferred Meeting Date & Time/Country/Lead Channel/
  // Website Source) — powers the Marketing tab's "Lead Requirement" panel.
  'mx_Requirement_Summary'
];

function getAttr(rawLead, name) {
  const prop = (rawLead.LeadPropertyList || []).find(p => p.Attribute === name);
  return prop ? prop.Value : null;
}

// mx_Requirement_Summary is a single free-text blob with "Email: x@y.com" / "Phone: ..."
// / "Mobile: ..." lines embedded in it — mask those three specifically before this ever
// leaves the server, same redaction style as the reference UI this panel is modeled on
// (first char + *** + @domain for email; first 3 + **** + last 2 for phone/mobile).
function maskEmailValue(email) {
  const at = email.indexOf('@');
  if (at <= 0) return email;
  return email[0] + '***' + email.slice(at);
}
function maskPhoneValue(v) {
  if (v.length <= 5) return (v[0] || '') + '***';
  return v.slice(0, 3) + '****' + v.slice(-2);
}
function maskRequirementSummary(text) {
  if (!text) return text;
  return text
    .replace(/^(Email:\s*)(\S.*)$/m, (m, prefix, val) => prefix + maskEmailValue(val.trim()))
    .replace(/^(Phone:\s*)(\S.*)$/m, (m, prefix, val) => prefix + maskPhoneValue(val.trim()))
    .replace(/^(Mobile:\s*)(\S.*)$/m, (m, prefix, val) => prefix + maskPhoneValue(val.trim()));
}

function flattenLead(rawLead) {
  const out = {};
  ATTRS_TO_KEEP.forEach(name => { out[name] = getAttr(rawLead, name); });
  out.mx_Requirement_Summary = maskRequirementSummary(out.mx_Requirement_Summary);
  return out;
}

function fmtDate(d) {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

// Plain fetch() has no default timeout — if the network can't reach LeadSquared
// cleanly (firewall silently dropping packets rather than rejecting the connection),
// this would otherwise hang until the OS's own TCP timeout, holding the whole HTTP
// request open long enough for a fronting proxy (e.g. Cloudflare) to time out and
// return its own opaque 502 before this code ever gets to return a clear error.
const FETCH_TIMEOUT_MS = 20000;

async function fetchPage(host, accessKey, secretKey, fromDate, toDate) {
  const url = `${host}LeadManagement.svc/Leads.RecentlyModified?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`;
  const body = {
    SqlDateFormat: 'yyyy-MM-dd HH:mm:ss',
    Parameter: { FromDate: fmtDate(fromDate), ToDate: fmtDate(toDate), Type: 1 }
  };
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new Error(`LeadSquared did not respond within ${FETCH_TIMEOUT_MS / 1000}s — the server may not have outbound network access to ${host}`);
    }
    throw err;
  }
  if (!response.ok) throw new Error(`LeadSquared returned HTTP ${response.status}`);
  const data = await response.json();
  return data.Leads || [];
}

// A simple TTL cache (not the proactive background-refresh pattern the Google Sheets
// sources use) — CRM lead analysis doesn't need per-request freshness, and a multi-page
// fetch is slow enough that every page load hitting it live would be a poor tradeoff.
let cachedLeads = null;
let cachedAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Returns a flattened, deduped array of leads modified within the last `daysBack` days.
async function fetchRecentLeads(daysBack) {
  if (DEMO_MODE) return loadDemoLeads();
  if (cachedLeads && (Date.now() - cachedAt) < CACHE_TTL_MS) return cachedLeads;

  const host = process.env.LEADSQUARED_HOST;
  const accessKey = process.env.LEADSQUARED_ACCESS_KEY;
  const secretKey = process.env.LEADSQUARED_SECRET_KEY;
  if (!host || !accessKey || !secretKey) {
    throw new Error('LEADSQUARED_HOST/ACCESS_KEY/SECRET_KEY not configured');
  }

  const overallFrom = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000);
  let toDate = new Date();
  const seenIds = new Set();
  const leads = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const rawBatch = await fetchPage(host, accessKey, secretKey, overallFrom, toDate);
    if (!rawBatch.length) break;

    let addedThisPage = 0;
    rawBatch.forEach(raw => {
      const flat = flattenLead(raw);
      if (flat.ProspectID && !seenIds.has(flat.ProspectID)) {
        seenIds.add(flat.ProspectID);
        leads.push(flat);
        addedThisPage++;
      }
    });

    if (rawBatch.length < PAGE_SIZE) break; // a partial page means no more data remains

    const oldestModifiedOn = getAttr(rawBatch[rawBatch.length - 1], 'ModifiedOn');
    const nextToDate = oldestModifiedOn ? new Date(oldestModifiedOn.replace(' ', 'T')) : null;
    // Safety: stop if the cursor isn't moving backward or this page added nothing new —
    // either would otherwise loop forever re-fetching the same window.
    if (!nextToDate || nextToDate >= toDate || addedThisPage === 0) break;
    toDate = nextToDate;
  }

  cachedLeads = leads;
  cachedAt = Date.now();
  return leads;
}

// ============================================================================
// Leads created since a given date — via Leads.Get ("Search Leads by Criteria"),
// LookupName=CreatedOn. Used only by the Sales tab's "Lead Assigned"/"Conversion %"
// columns: fetchRecentLeads() above is activity-based (Leads.RecentlyModified), so a
// lead created 4 months ago that hasn't been touched since is invisible to it even
// though it was genuinely created inside a quarter someone might filter to — confirmed
// against the live account (a rep's real Q1 FY26-27 lead count of 222 came back as only
// ~130 through the activity-based feed, all 222 through this one).
//
// Response shape is a flat array of plain objects using the exact field names requested
// in Include_CSV (confirmed against the live account) — no LeadPropertyList wrapper, so
// no flattenLead() step is needed; the returned objects can be used directly anywhere a
// "lead" object is expected elsewhere in this app, as long as the requested columns
// cover what that caller reads.
// ============================================================================
const CREATED_SINCE_COLUMNS = 'ProspectID,FirstName,LastName,OwnerIdName,Source,ProspectStage,mx_Product_Category,mx_Product,mx_Lead_Channel,mx_Country,CreatedOn,ProspectActivityDate_Max,ModifiedOn';
const CREATED_SINCE_PAGE_SIZE = 1000; // LeadSquared's documented max page size for this endpoint
const CREATED_SINCE_MAX_PAGES = 20; // safety cap (20k leads) — this is meant to cover one fiscal year of creation, not the account's full history
const CREATED_SINCE_RATE_LIMIT_DELAY_MS = 300; // stays well under LeadSquared's 20-calls-per-5-seconds limit on this endpoint

let cachedCreatedSince = null; // { key: 'YYYY-MM-DD', leads, cachedAt }
const CREATED_SINCE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes, same as fetchRecentLeads above

async function fetchLeadsCreatedSince(sinceDate) {
  if (DEMO_MODE) {
    // This route's real shape is a flat object using exactly CREATED_SINCE_COLUMNS'
    // field names (no flattenLead() step — see this function's own header comment) —
    // the fixture already carries every one of those fields, so just filter + pick them.
    return loadDemoLeads()
      .filter(l => new Date(l.CreatedOn) >= sinceDate)
      .map(l => ({
        ProspectID: l.ProspectID, FirstName: l.FirstName, LastName: l.LastName,
        OwnerIdName: l.OwnerIdName, Source: l.Source, ProspectStage: l.ProspectStage,
        mx_Product_Category: l.mx_Product_Category, mx_Product: l.mx_Product,
        mx_Lead_Channel: l.mx_Lead_Channel, mx_Country: l.mx_Country,
        CreatedOn: l.CreatedOn, ProspectActivityDate_Max: l.ProspectActivityDate_Max,
        ModifiedOn: l.ModifiedOn
      }));
  }
  const key = fmtDate(sinceDate).slice(0, 10);
  if (cachedCreatedSince && cachedCreatedSince.key === key && (Date.now() - cachedCreatedSince.cachedAt) < CREATED_SINCE_CACHE_TTL_MS) {
    return cachedCreatedSince.leads;
  }

  const host = process.env.LEADSQUARED_HOST;
  const accessKey = process.env.LEADSQUARED_ACCESS_KEY;
  const secretKey = process.env.LEADSQUARED_SECRET_KEY;
  if (!host || !accessKey || !secretKey) {
    throw new Error('LEADSQUARED_HOST/ACCESS_KEY/SECRET_KEY not configured');
  }

  const url = `${host}LeadManagement.svc/Leads.Get?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}`;
  const leads = [];
  for (let pageIndex = 1; pageIndex <= CREATED_SINCE_MAX_PAGES; pageIndex++) {
    const body = {
      Parameter: { LookupName: 'CreatedOn', LookupValue: fmtDate(sinceDate), SqlOperator: '>=' },
      Columns: { Include_CSV: CREATED_SINCE_COLUMNS },
      Paging: { PageIndex: pageIndex, PageSize: CREATED_SINCE_PAGE_SIZE }
    };
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        throw new Error(`LeadSquared did not respond within ${FETCH_TIMEOUT_MS / 1000}s — the server may not have outbound network access to ${host}`);
      }
      throw err;
    }
    if (!response.ok) throw new Error(`LeadSquared returned HTTP ${response.status}`);
    const batch = await response.json();
    if (!Array.isArray(batch) || !batch.length) break;
    leads.push(...batch);
    if (batch.length < CREATED_SINCE_PAGE_SIZE) break;
    await new Promise(r => setTimeout(r, CREATED_SINCE_RATE_LIMIT_DELAY_MS));
  }

  cachedCreatedSince = { key, leads, cachedAt: Date.now() };
  return leads;
}

// ============================================================================
// Per-lead activity timeline — Marketing tab's "Lead Activities" popup. Confirmed
// against the live account (like Leads.RecentlyModified above, LeadSquared's metadata
// publishing is disabled): ProspectActivity.svc/Retrieve must be called as POST, with
// the lead's ProspectID passed as a "leadId" QUERY STRING param (not a JSON body field —
// every body-based variant tried returned "Parameter found empty! Parameter Name: Lead
// Id" regardless of body content, while ?leadId=... on an otherwise-empty POST works).
// ============================================================================

// Some activity types (Email Sent/Received) pack their real content into a single
// "NotableEventDescription" string using LeadSquared's own encoding:
// "{keyvalueinfo}{Key1:{=}Value1{next}Key2:{=}Value2{next}...", with long HTML mail
// bodies further wrapped as "{htmlcontenturlstarts}<url>{htmlcontenturlends}
// {htmlcontentsummarystarts}<plain text preview>{htmlcontentsummaryends}". This unpacks
// that into a plain { Key: Value } object, keeping only the plain-text preview for a
// mail body rather than the raw HTML/URL wrapper.
function parseKeyValueInfo(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('{keyvalueinfo}')) return null;
  // LeadSquared wraps the whole blob in one more brace after the "{keyvalueinfo}" marker
  // itself (e.g. "{keyvalueinfo}{Mail Received:{=}...") — strip that too before splitting.
  let rest = raw.slice('{keyvalueinfo}'.length);
  if (rest.startsWith('{')) rest = rest.slice(1);
  const out = {};
  rest.split('{next}').forEach(part => {
    const idx = part.indexOf('{=}');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim().replace(/:$/, '');
    let value = part.slice(idx + 3).trim();
    const summaryMatch = value.match(/\{htmlcontentsummarystarts\}([\s\S]*?)\{htmlcontentsummaryends\}/);
    value = summaryMatch ? summaryMatch[1].trim() : value.replace(/\{htmlcontenturlstarts\}[\s\S]*?\{htmlcontenturlends\}/g, '').trim();
    if (key) out[key] = value;
  });
  return out;
}

// Flattens one raw ProspectActivity into { id, eventName, createdOn, createdBy, note,
// details } — dropping LeadSquared-internal fields (SessionId, owner GUIDs in
// ActivityFields, etc.) that have no meaning to a viewer of this dashboard.
function flattenActivity(raw) {
  const dataMap = {};
  (raw.Data || []).forEach(kv => {
    if (kv.Key === 'EventName' || kv.Key === 'HasAttachments') return;
    dataMap[kv.Key] = kv.Value;
  });
  const rawNote = dataMap.NotableEventDescription;
  let note = null;
  let details = dataMap;
  if (rawNote) {
    const parsed = parseKeyValueInfo(rawNote);
    details = { ...dataMap };
    delete details.NotableEventDescription;
    if (parsed) Object.assign(details, parsed);
    else note = rawNote;
  }
  return {
    id: raw.Id,
    eventName: raw.EventName,
    createdOn: raw.CreatedOn,
    createdBy: dataMap.CreatedByName || dataMap.CreatedBy || '',
    note,
    details
  };
}

// Per-lead cache — the popup this feeds is opened on demand per click, so there's no
// value in prefetching every lead's activities the way the bulk leads list is cached.
const activitiesCache = new Map();
const ACTIVITY_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function fetchActivitiesForLead(prospectId) {
  const cached = activitiesCache.get(prospectId);
  if (cached && (Date.now() - cached.cachedAt) < ACTIVITY_CACHE_TTL_MS) return cached.activities;

  const host = process.env.LEADSQUARED_HOST;
  const accessKey = process.env.LEADSQUARED_ACCESS_KEY;
  const secretKey = process.env.LEADSQUARED_SECRET_KEY;
  if (!host || !accessKey || !secretKey) {
    throw new Error('LEADSQUARED_HOST/ACCESS_KEY/SECRET_KEY not configured');
  }

  const url = `${host}ProspectActivity.svc/Retrieve?accessKey=${encodeURIComponent(accessKey)}&secretKey=${encodeURIComponent(secretKey)}&leadId=${encodeURIComponent(prospectId)}`;
  // This endpoint rate-limits hard (confirmed live: even fully sequential single-lead
  // calls returned HTTP 429 during testing) — retry with backoff instead of treating a
  // 429 as a real failure, since fetchResponseMetrics below calls this per lead in a loop.
  const MAX_ATTEMPTS = 4;
  let response;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
    } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') {
        throw new Error(`LeadSquared did not respond within ${FETCH_TIMEOUT_MS / 1000}s — the server may not have outbound network access to ${host}`);
      }
      throw err;
    }
    if (response.status !== 429 || attempt === MAX_ATTEMPTS) break;
    await sleep(500 * attempt); // 500ms, 1s, 1.5s
  }
  if (!response.ok) throw new Error(`LeadSquared returned HTTP ${response.status}`);
  const data = await response.json();
  const activities = (data.ProspectActivities || [])
    .map(flattenActivity)
    .sort((a, b) => new Date(b.createdOn) - new Date(a.createdOn));

  activitiesCache.set(prospectId, { activities, cachedAt: Date.now() });
  return activities;
}

// ============================================================================
// Lead response-time metrics — Marketing tab's "Lead Response Performance" table
// (Avg/Median time to first reachout, % reached within 1h/24h, touches per lead, %
// not yet reached out).
//
// Deliberately NOT derived from the bulk lead list's own ProspectActivityDate_Min field
// — checked that against real data first and it's unusable for this: median gap vs
// CreatedOn is ~0 (an automatic system activity fires at creation) while the tail is
// contaminated by merged/re-created records with activity dates years apart, some even
// preceding CreatedOn by a fixed ~8.6h (a data artifact, not a real event order). Instead
// this walks each lead's REAL activity timeline (fetchActivitiesForLead, cached 5min per
// lead already) and finds the first genuine outbound touch — an actual call, email sent,
// or SMS — ignoring system/admin events like StageChange or LeadAssigned.
// ============================================================================
const OUTBOUND_TOUCH_EVENTS = new Set(['Email Sent', 'EmailSent', '01.Make a Call', '02. SMS Sent']);
// One LeadSquared call per lead in the window — capped so a wide window can't turn this
// into hundreds of sequential/parallel calls; concurrency-limited so it doesn't fire them
// all at once either.
const RESPONSE_METRICS_MAX_LEADS = 200;
// Confirmed live: this account's rate limit on ProspectActivity.svc/Retrieve is tight
// enough that even fully sequential calls can 429 — keep concurrency low (retry/backoff
// in fetchActivitiesForLead absorbs the rest) rather than fighting the limit harder.
const RESPONSE_METRICS_CONCURRENCY = 3;
const responseMetricsCache = new Map(); // daysBack -> { data, cachedAt }
const RESPONSE_METRICS_CACHE_TTL_MS = 5 * 60 * 1000;

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) || 1 }, worker));
  return results;
}

async function fetchResponseMetrics(daysBack) {
  const cached = responseMetricsCache.get(daysBack);
  if (cached && (Date.now() - cached.cachedAt) < RESPONSE_METRICS_CACHE_TTL_MS) return cached.data;

  const leads = await fetchRecentLeads(Math.max(daysBack, 1));
  const now = Date.now();
  const windowMs = daysBack * 24 * 60 * 60 * 1000;
  const inWindow = leads.filter(l => l.CreatedOn && (now - new Date(l.CreatedOn).getTime()) <= windowMs);
  const sample = inWindow.slice(0, RESPONSE_METRICS_MAX_LEADS);

  const perLead = await mapWithConcurrency(sample, RESPONSE_METRICS_CONCURRENCY, async (lead) => {
    let activities;
    try {
      activities = await fetchActivitiesForLead(lead.ProspectID);
    } catch (err) {
      return { touched: false, error: true };
    }
    const created = new Date(lead.CreatedOn);
    const touches = activities.filter(a => OUTBOUND_TOUCH_EVENTS.has(a.eventName));
    if (!touches.length) return { touched: false, touchCount: 0 };
    const firstTouchMs = touches.reduce((earliest, a) => {
      const t = new Date(a.createdOn).getTime();
      return (earliest === null || t < earliest) ? t : earliest;
    }, null);
    const hoursToFirstTouch = (firstTouchMs - created.getTime()) / (1000 * 60 * 60);
    return { touched: true, touchCount: touches.length, hoursToFirstTouch };
  });

  const successful = perLead.filter(r => !r.error);
  const validHours = successful.filter(r => r.touched && r.hoursToFirstTouch >= 0).map(r => r.hoursToFirstTouch).sort((a, b) => a - b);
  const avgHours = validHours.length ? validHours.reduce((s, h) => s + h, 0) / validHours.length : null;
  const medianHours = validHours.length ? validHours[Math.floor(validHours.length / 2)] : null;
  const within1h = validHours.length ? (validHours.filter(h => h <= 1).length / validHours.length * 100) : null;
  const within24h = validHours.length ? (validHours.filter(h => h <= 24).length / validHours.length * 100) : null;
  const avgTouchesPerLead = successful.length ? (successful.reduce((s, r) => s + (r.touchCount || 0), 0) / successful.length) : null;
  const untouchedCount = successful.filter(r => !r.touched).length;
  const untouchedPct = successful.length ? (untouchedCount / successful.length * 100) : null;

  const result = {
    windowDays: daysBack,
    leadsInWindow: inWindow.length,
    leadsSampled: sample.length,
    leadsAnalyzed: successful.length,
    avgHoursToFirstTouch: avgHours,
    medianHoursToFirstTouch: medianHours,
    pctReachedWithin1Hour: within1h,
    pctReachedWithin24Hours: within24h,
    avgTouchesPerLead,
    untouchedCount,
    untouchedPct
  };
  responseMetricsCache.set(daysBack, { data: result, cachedAt: Date.now() });
  return result;
}

// ============================================================================
// Real "last touched" timestamp per lead — Overview tab's "needs a follow-up" Smart
// Insight. Deliberately NOT restricted to OUTBOUND_TOUCH_EVENTS above (that set exists
// specifically to find a genuine outbound reach-out for "time to FIRST touch") — this
// counts ANY logged activity (SMS sent, email, a comment, LeadAssigned, StageChange,
// everything) as a touch, since the question here is just "has anyone done anything on
// this lead recently," not "did we proactively reach out." Same reasoning as
// fetchResponseMetrics above for why this walks each lead's REAL activity timeline
// instead of trusting the bulk list's ProspectActivityDate_Max/ModifiedOn fields, and the
// same rate-limited per-lead-call + concurrency cap.
const STALE_LEADS_MAX_LEADS = 300;
const STALE_LEADS_CONCURRENCY = 3;
const staleLeadsCache = new Map(); // daysBack -> { data, cachedAt }
const STALE_LEADS_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchLastTouchByLead(daysBack) {
  const cached = staleLeadsCache.get(daysBack);
  if (cached && (Date.now() - cached.cachedAt) < STALE_LEADS_CACHE_TTL_MS) return cached.data;

  const leads = await fetchRecentLeads(Math.max(daysBack, 1));
  const now = Date.now();
  const windowMs = daysBack * 24 * 60 * 60 * 1000;
  const inWindow = leads.filter(l => l.CreatedOn && (now - new Date(l.CreatedOn).getTime()) <= windowMs);
  // Oldest-first — a lead that's been sitting around the longest is the most likely to
  // actually be stale, so if the window is bigger than the sample cap, these are the ones
  // worth spending the limited per-lead calls on rather than whichever 300 happen to sort
  // first out of fetchRecentLeads' own ModifiedOn-descending order.
  const sample = inWindow.slice().sort((a, b) => new Date(a.CreatedOn) - new Date(b.CreatedOn)).slice(0, STALE_LEADS_MAX_LEADS);

  const perLead = await mapWithConcurrency(sample, STALE_LEADS_CONCURRENCY, async (lead) => {
    try {
      const activities = await fetchActivitiesForLead(lead.ProspectID);
      return { prospectId: lead.ProspectID, lastTouch: activities.length ? activities[0].createdOn : null };
    } catch (err) {
      return { prospectId: lead.ProspectID, lastTouch: null, error: true };
    }
  });

  const data = {
    // null here is a real, confirmed answer ("this lead has zero logged activities ever")
    // — distinct from a prospectId simply being absent from this map (not sampled/fetch
    // failed), which the caller should treat as "unknown, fall back to the approximation."
    lastTouchByProspectId: Object.fromEntries(perLead.filter(p => !p.error).map(p => [p.prospectId, p.lastTouch])),
    leadsInWindow: inWindow.length,
    leadsSampled: sample.length
  };
  staleLeadsCache.set(daysBack, { data, cachedAt: Date.now() });
  return data;
}

module.exports = { fetchRecentLeads, fetchLeadsCreatedSince, fetchActivitiesForLead, fetchResponseMetrics, fetchLastTouchByLead };
