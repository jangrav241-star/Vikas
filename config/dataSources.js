// ============================================================================
// dataSources.js — every published Google Sheets CSV URL the dashboard needs.
// These used to live directly in the browser-side JavaScript, which meant
// anyone could open "View Source" and read every sheet URL straight out of
// the page. Moving them here means the browser only ever talks to OUR
// server (/api/data/...), and only an authenticated, authorized user's
// session can make this server fetch the real sheet.
// ============================================================================

const SOURCES = {
  bookings: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRm-yObrkAiOFp3L_MfVFJKlq6Gv86Mc-n94RfyzetrvkCYj0PY9yikw7NA7UNPPlbPfN4NmPNbSxvz/pub?gid=456245453&single=true&output=csv',
  // "pipeline" (periodic CSV export of LeadSquared's Proposal Shared stage) removed —
  // the Sales/Portfolio/Goal/VP Board tabs now derive this live from the same
  // LeadSquared lead feed the Marketing tab already uses (see dashboard.html's
  // buildCrmPipelineRows), so this snapshot sheet is no longer read anywhere.
  ewms: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRm-yObrkAiOFp3L_MfVFJKlq6Gv86Mc-n94RfyzetrvkCYj0PY9yikw7NA7UNPPlbPfN4NmPNbSxvz/pub?gid=249659915&single=true&output=csv',
  hr: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRm-yObrkAiOFp3L_MfVFJKlq6Gv86Mc-n94RfyzetrvkCYj0PY9yikw7NA7UNPPlbPfN4NmPNbSxvz/pub?gid=52764210&single=true&output=csv',
  // Department salary/headcount block — its own sheet tab. Superseded for the
  // Performance tab's Department P&L by deptCost below (which carries a full
  // per-department direct cost, not just salary) — kept only in case something
  // else still needs the plain salary figure.
  hrcost: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ0Fo90QrjB5a25SY-YgkaDcO7k81VrDIVNlv_DP7GxIQ2xUYWupniTuM3u5PnE1hpD1dbwV1lYzNIn/pub?gid=0&single=true&output=csv',
  // Department "Direct Cost" block (headcount + total cost including salary, per
  // department per month) — a newer tab in the same spreadsheet as hrcost above. This
  // is now the Department P&L table's cost source (see dashboard.html's
  // buildCostPerfRows), replacing hrcost's salary-only figure plus the old flat
  // per-head "Other Cost" overhead estimate, which this direct-cost figure already
  // bakes in.
  deptCost: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ0Fo90QrjB5a25SY-YgkaDcO7k81VrDIVNlv_DP7GxIQ2xUYWupniTuM3u5PnE1hpD1dbwV1lYzNIn/pub?gid=1449882440&single=true&output=csv',
  // Financial Position / Bank & Fund breakdown — added later as its own separate "Banks"
  // sheet tab, not the same gid as hrcost above (they used to share a tab; no longer do).
  financialPosition: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ0Fo90QrjB5a25SY-YgkaDcO7k81VrDIVNlv_DP7GxIQ2xUYWupniTuM3u5PnE1hpD1dbwV1lYzNIn/pub?gid=1537195016&single=true&output=csv',
  // Company tab — monthly Employee Count/Revenue/Salary for the group's other
  // companies (ASB, JUSST, FOUNDARY LLP), a different tab in the same spreadsheet as
  // hrcost/financialPosition above. Antier Solutions itself isn't a row in this sheet —
  // the rest of this app already covers Antier Solutions in full.
  companyDashboard: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ0Fo90QrjB5a25SY-YgkaDcO7k81VrDIVNlv_DP7GxIQ2xUYWupniTuM3u5PnE1hpD1dbwV1lYzNIn/pub?gid=1938421393&single=true&output=csv',
  // Business Units tab's "Student Enrollments" section — three separate ASB Group
  // business lines (ASB's own course academy, its Partnerverse program, and JUSST),
  // each a one-row-per-enrolled-student ledger: Sno/Date/Unique ID/Name/Course/Total
  // Fee/Installment 1/2/3/Transaction ID1/2/3/Fee Pending. Independent published sheets,
  // not tabs of the companyDashboard workbook above — gated by the same 'companyDashboard'
  // data key (see routes/data.js), since they're sub-sections of that same tab.
  asbEnrollment: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTGc59UGZLUesOe2u6zPe57vuHggRU9769gs3nKlsobffZ-sGMbbb-97LmFalH0Ov6iO6t7lkt6vUAL/pub?gid=0&single=true&output=csv',
  partnerverseEnrollment: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQOcFhvq8AHwdLBlVadVAyzPSVEIWIHXm0J9-w-t6hxwYpGVr-YF35OjQ4mCqM4VU51x8K58CH-CZa9/pub?gid=0&single=true&output=csv',
  jusstEnrollment: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQFxcR6-K0K8pZfzHGMoFiBnnLxfwLGoQVA2Ri9N6HQQy_SCvQVt4Q9aDQoEBb73rQOd_D5lH3r_tLi/pub?gid=0&single=true&output=csv',
  // Sales Pipeline tab's "Pipeline by Product" section — a manually-tracked shortlist of
  // active opportunities per product (Opportunity/Value/Stage/Status & Next Step), NOT
  // derived from LeadSquared like the rest of that tab: that curation (which leads count
  // as "real" pipeline, the $ quotes, the call/next-step notes) doesn't exist as CRM
  // fields at all. Empty until the sheet exists and is published — see routes/data.js's
  // /product-pipeline route and sheetCache.js/server.js, both of which skip blank URLs.
  productPipeline: '',
  // Govt Projects tab (leadership + Vivek Aggarwal only) — a Purchase-Order-driven revenue
  // model (PO received once, recognized across a multi-year schedule, invoiced against
  // milestones, collected against those invoices) that doesn't fit the Bookings sheet's
  // flat one-row-per-transaction shape every other vertical uses. One row per milestone:
  // POCode/Client/ProjectName/POValue/PODate/MilestoneName/ProjectedQuarter/ProjectedYear/
  // ProjectedValue/InvoiceNumber/InvoiceDate/InvoiceAmount/CollectedAmount/CollectionDate.
  // POCode/Client/ProjectName/POValue are only filled on a PO's first milestone row (a
  // "merged cell" convention) — dashboard.html's loadGovtProjects() forward-fills them
  // onto every later milestone row under the same PO. ProjectedQuarter is never actually
  // populated in practice (only ProjectedYear, e.g. "2026-27") — see govtProjectsFilterState's
  // own comment for why its default is 'All' quarters, not the current one.
  govtProjects: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTtJrweYRgTHExmVEAuAKDhWIqBKXPUxazz3IB-VwfZxN70WEFxcJvqLFcFmufNBMKXKTC5C_5PL3FO/pub?gid=1421183996&single=true&output=csv',
  // "Invoice Mapping | PO Wise" tab, same workbook as govtProjects above — the real
  // invoicing/collection ledger (per Vivek Aggarwal), used instead of govtProjects' own
  // InvoiceAmount/CollectedAmount columns (which are never actually filled in there).
  // Multiple stacked tables on this one tab — dashboard.html's parseGovtInvoiceMappingTable1()
  // reads only "1. COMPLETE INVOICES AUDIT & FINANCIAL YEAR TRACKER (LINE-ITEM LEVEL)",
  // ignoring "2. WORK ORDER RECONCILIATION & DEFICIT ANALYSIS" and anything after it.
  govtInvoiceMapping: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTtJrweYRgTHExmVEAuAKDhWIqBKXPUxazz3IB-VwfZxN70WEFxcJvqLFcFmufNBMKXKTC5C_5PL3FO/pub?gid=664923358&single=true&output=csv',
  // "Work Order | Received" tab, same workbook — one row per work order (not per invoice
  // line item like govtInvoiceMapping above), with its own "Order Book" column. Per Vivek,
  // this is the single authoritative source for the Order Book KPI — summed in full
  // (lifetime, every work order, not FY-filtered), replacing the earlier two-source
  // (milestone-tracker-PO-values + a separate "Order Book" tab) approach entirely.
  govtWorkOrderReceived: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTtJrweYRgTHExmVEAuAKDhWIqBKXPUxazz3IB-VwfZxN70WEFxcJvqLFcFmufNBMKXKTC5C_5PL3FO/pub?gid=308167538&single=true&output=csv'
  // Relationships tab used to be sourced from a manually-maintained Google Sheet here —
  // that's been retired and fully migrated into Postgres (see
  // scripts/migrateRelationshipsFromSheet.js and routes/relationships.js). "relationships"
  // is still a valid data-access key in config/accessMap.js, it just no longer maps to a
  // sheet URL in this file.
};

// LinkedIn outreach — one CSV per BDM. Indexed 0..N so the frontend can request
// /api/data/linkedin/0, /api/data/linkedin/1, etc. without knowing the real URLs.
const LINKEDIN_SOURCES = [
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vQvlCTBPQCYEivN6hNxNOqpmAk2XRno80uqQsXrnqIiXk44qRTHp3MDVC16w20MSlEMuasm2R2bTgID/pub?gid=43972979&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vSppV2iCjKM7ZSpClTtGMd1T_owb7cJ7JhPk-bHQES9S1veGVcYE-Kv0nGtgh7ojJ7KNGCqTBxGRvr0/pub?gid=441710399&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vS-5AbrxjFparn5OF97GFGR-hezeZssj8eL8-oVBXJCNdq-Q-XPCZXx2C3Kq6wcfBGHlwo2AYI3Utqi/pub?gid=1998393172&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vT6tfWISmH5vEhwZmzjW2d-M0zmjorfjdmxRu1KoOSf7PeAnsSD7DmwUshuzYgLx6qnekO4y2UBcHp4/pub?gid=1423236070&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vSrvormwe-c8KIjBqTelE71UCTpThfFsOWXoInXp5iynHlVme3kCpLp-W5pvlLD_OGmh1BzXNFEG0f3/pub?gid=526314845&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vQcSG13vTvbTQJP2nj3ejUTxMwMcj-Iei6mLu7qmExkfDkH-uL7pCBq6xTT-T-ahcsB6rfLAVyU4gts/pub?gid=1301002743&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vQv0c-L8t3pari3O4OZ6fTR7jfBWZWTl_y6uQ7jINYpSKOgxRTqUd_uSJtZ7XNJA4Sfzn_9pSaFRfv7/pub?gid=43972979&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vTSMhzXqjxbB1cpvVLzyldmOabKZJKiEA1TgfozABqQgHD7ol9ngUwjQR1rjDEjgTABxHwBGraO4wzB/pub?gid=1569258702&single=true&output=csv',
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vQUVTwyUOOnJyZ-jtYQIbMrC4fZ7z-zR7C6kC7WmCMPo8sHF646n6kDSnsKPqPS8mvJn0EkzoFzBD5L/pub?gid=43972979&single=true&output=csv'
];

// DEMO_MODE (see fixtures/demo/, sheetCache.js, leadsquared.js) swaps the handful of
// sources the demo role actually reads for a "demo:<key>" marker that sheetCache.js
// resolves to a local fixture file instead of a live Google Sheets fetch — and blanks
// out every other source so a demo deployment can never accidentally reach a real
// company sheet even if its role config were mis-set.
if (process.env.DEMO_MODE === 'true') {
  Object.keys(SOURCES).forEach(key => { SOURCES[key] = ''; });
  SOURCES.bookings = 'demo:bookings';
  SOURCES.ewms = 'demo:ewms';
  SOURCES.hr = 'demo:hr';
  SOURCES.deptCost = 'demo:deptCost';
  SOURCES.financialPosition = 'demo:financialPosition';
  LINKEDIN_SOURCES.length = 0;
}

module.exports = { SOURCES, LINKEDIN_SOURCES };
