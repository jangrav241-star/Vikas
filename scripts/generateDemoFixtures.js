#!/usr/bin/env node
/**
 * Generates the fictional dataset served when DEMO_MODE=true (see sheetCache.js's
 * "demo:" URL scheme and leadsquared.js's DEMO_MODE branch). Everything here is a
 * made-up company/people/numbers — none of it is derived from real Antier data.
 *
 * Re-run this (`node scripts/generateDemoFixtures.js`) any time the demo roster/story
 * needs reshaping, or to roll the lead "age" dates forward so the Sales Pipeline tab's
 * Fresh/Aging/Stale health pie still looks current. Writes into fixtures/demo/.
 *
 * IMPORTANT: public/dashboard.demo.html hardcodes this exact roster (ACTIVE_SALES_PERSONS,
 * SALES_VP_NAMES, DELIVERY_HEAD_DEPARTMENTS, etc. — see that file's own comments). If you
 * rename anyone here, update the matching constants there too, or the Goal/VP Board
 * rollup will silently drop them into "Not Yet Mapped".
 */
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'fixtures', 'demo');

// Anchor "today" for lead-age math — re-running this script with a later anchor keeps
// the Sales Pipeline tab's aging distribution looking fresh. Not read anywhere else.
const ANCHOR = new Date('2026-12-09T12:00:00Z');

// ---------------------------------------------------------------------------
// Roster — a fictional company, matched 1:1 against public/dashboard.demo.html's
// swapped-in name constants.
// ---------------------------------------------------------------------------
const SALES_VPS = [
  { name: 'Priya Nair', code: 'DEMO-S01', reps: [
    { name: 'Rohan Mehta', code: 'DEMO-S02' },
    { name: 'Ayesha Khan', code: 'DEMO-S03' }
  ] },
  { name: 'Owen Castillo', code: 'DEMO-S04', reps: [
    { name: 'Liam Carter', code: 'DEMO-S05' },
    { name: 'Sofia Rossi', code: 'DEMO-S06' }
  ] },
  { name: 'Imran Siddiqui', code: 'DEMO-S07', reps: [
    { name: 'Noah Becker', code: 'DEMO-S08' }
  ] }
];

// Delivery verticals — Project Owner literal names. No HR record needed (the real
// app's resolveVpForDeliveryHead() maps these by plain dictionary lookup, not an HR
// chain walk — see dashboard.html's own comment above that function).
const DELIVERY_HEADS = [
  'Arjun Vale',        // Cloud Platforms
  'Ines Moreau',        // Data & Analytics
  'Tariq Hassan',       // Fintech Solutions
  'Grace Lindqvist',    // Digital Experience
  'Marco Duarte'        // Enterprise Integration
];
const DELIVERY_VERTICAL_BY_HEAD = {
  'Arjun Vale': 'Cloud Platforms',
  'Ines Moreau': 'Data & Analytics',
  'Tariq Hassan': 'Fintech Solutions',
  'Grace Lindqvist': 'Digital Experience',
  'Marco Duarte': 'Enterprise Integration'
};

const CLIENTS = [
  'Northwind Retail', 'Blue Harbor Bank', 'Summit Logistics', 'Cedarline Health',
  'Vantage Energy', 'Marlowe Media', 'Coral Bay Insurance', 'Falcon Robotics',
  'Granite Capital', 'Everpeak Telecom', 'Hartley Foods', 'Lumen Biotech'
];
const COUNTRIES = ['USA', 'UK', 'UAE', 'Singapore', 'Germany', 'Australia', 'Canada'];
const PRODUCTS = [
  'Cloud Migration Suite', 'Data Analytics Platform', 'Payments Gateway',
  'Digital Experience Studio', 'Integration Hub', 'Managed Cloud Ops'
];
const CATEGORIES = ['Fresh', 'Crossell', 'Upsell', 'Milestone'];
const CATEGORY_RANGE = {
  Fresh: [50000, 250000],
  Crossell: [20000, 80000],
  Upsell: [15000, 60000],
  Milestone: [100000, 400000]
};

const QUARTERS = [
  { fy: '2025-2026', q: 'Q1', yearStart: 2025, complete: true },
  { fy: '2025-2026', q: 'Q2', yearStart: 2025, complete: true },
  { fy: '2025-2026', q: 'Q3', yearStart: 2025, complete: true },
  { fy: '2025-2026', q: 'Q4', yearStart: 2025, complete: true },
  { fy: '2026-2027', q: 'Q1', yearStart: 2026, complete: true },
  { fy: '2026-2027', q: 'Q2', yearStart: 2026, complete: true },
  { fy: '2026-2027', q: 'Q3', yearStart: 2026, complete: false } // current quarter, still collecting
];

// Deterministic cycling instead of Math.random() — reviewable, reproducible output.
function cycle(arr, i) { return arr[i % arr.length]; }

function csvEscape(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(rows, headers) {
  const lines = [headers.join(',')];
  rows.forEach(r => lines.push(headers.map(h => csvEscape(r[h])).join(',')));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// HR fixture — only the Goal tab's VP-rollup needs this (EmployeeCode/Name/Department/
// Designation/TeamLead — the same reduced set routes/data.js's /org-chart route exposes).
// ---------------------------------------------------------------------------
const hrRows = [];
SALES_VPS.forEach(vp => {
  hrRows.push({
    EmployeeCode: vp.code, Name: vp.name, Department: `Sales - ${vp.name}`,
    Designation: 'Vice President - Sales', TeamLead: ''
  });
  vp.reps.forEach(rep => {
    hrRows.push({
      EmployeeCode: rep.code, Name: rep.name, Department: `Sales - ${vp.name}`,
      Designation: 'Business Development Manager', TeamLead: vp.name
    });
  });
});

// ---------------------------------------------------------------------------
// Bookings fixture
// ---------------------------------------------------------------------------
let projectSeq = 1;
const bookingRows = [];
QUARTERS.forEach((qInfo, qIdx) => {
  SALES_VPS.forEach((vp, vpIdx) => {
    const sellers = [vp.name, ...vp.reps.map(r => r.name)];
    sellers.forEach((seller, sIdx) => {
      const category = cycle(CATEGORIES, qIdx + vpIdx + sIdx);
      const [lo, hi] = CATEGORY_RANGE[category];
      const booking = Math.round((lo + (hi - lo) * ((qIdx * 7 + vpIdx * 3 + sIdx * 2) % 10) / 10) / 1000) * 1000;
      // Fully collected on completed quarters; partially collected on the current,
      // still-in-progress quarter — mirrors how a real in-flight quarter looks.
      const receiptPct = qInfo.complete ? (0.85 + 0.15 * ((sIdx + vpIdx) % 2)) : (0.3 + 0.1 * (sIdx % 3));
      const receipt = Math.round(booking * receiptPct);
      const owner = cycle(DELIVERY_HEADS, qIdx + vpIdx + sIdx + 1);
      bookingRows.push({
        'Project ID': `DEMO-PRJ-${String(projectSeq++).padStart(4, '0')}`,
        'Project Name': `${DELIVERY_VERTICAL_BY_HEAD[owner]} Engagement — ${cycle(CLIENTS, qIdx + sIdx)}`,
        'Client Name': cycle(CLIENTS, qIdx + vpIdx + sIdx),
        'Location': cycle(COUNTRIES, qIdx + sIdx),
        'Status': qInfo.complete ? 'Delivered' : 'In Progress',
        'Sales Category': category,
        'Product Name': cycle(PRODUCTS, qIdx + vpIdx),
        'Sales Person': seller,
        'Booking': booking,
        'Receipt Amount': receipt,
        'Quarter': qInfo.q,
        'FY': qInfo.fy,
        'Project Owner': owner
      });
    });
  });
});

// ---------------------------------------------------------------------------
// EWMS fixture — one row per delivery vertical per quarter.
// ---------------------------------------------------------------------------
const ewmsRows = [];
QUARTERS.forEach((qInfo, qIdx) => {
  DELIVERY_HEADS.forEach((head, hIdx) => {
    const received = qInfo.complete ? (300000 + 40000 * ((qIdx + hIdx) % 6)) : (120000 + 20000 * hIdx);
    const pending = qInfo.complete ? (20000 + 8000 * (hIdx % 4)) : (150000 + 25000 * ((hIdx + qIdx) % 5));
    ewmsRows.push({
      DivisionHead: head,
      Received: received,
      PendingPayment: pending,
      Quarter: qInfo.q,
      Year: qInfo.yearStart
    });
  });
});

// ---------------------------------------------------------------------------
// LeadSquared-shaped leads fixture (CRM pipeline). OwnerIdName must exactly match a
// name in hrRows/SALES_VPS so resolveSalesRepIdentity() in the demo dashboard resolves
// it to a VP — see buildCrmPipelineRows() in dashboard.html.
// ---------------------------------------------------------------------------
const ALL_SELLERS = SALES_VPS.flatMap(vp => [vp.name, ...vp.reps.map(r => r.name)]);
function daysAgo(n) { return new Date(ANCHOR.getTime() - n * 24 * 60 * 60 * 1000).toISOString(); }

// [stage, how many, day-ago spread (min,max)]
const STAGE_PLAN = [
  ['Lead', 8, 2, 45],
  ['Attempted to Contact', 5, 5, 60],
  ['Not Responding', 4, 10, 70],
  ['In Discussion – SQL Qualified', 6, 15, 90],
  ['Proposal Shared', 12, 10, 220], // spread across Fresh (<=90d) / Aging (91-180d) / Stale (>180d)
  ['Closed – Won', 5, 20, 150],
  ['Closed - Lost', 5, 20, 150]
];
const INDUSTRIES = ['Retail', 'BFSI', 'Logistics', 'Healthcare', 'Energy', 'Media', 'Telecom'];
const CITIES = ['New York', 'London', 'Dubai', 'Singapore', 'Berlin', 'Sydney', 'Toronto'];

let leadSeq = 1;
const leads = [];
STAGE_PLAN.forEach(([stage, count, minDays, maxDays]) => {
  for (let i = 0; i < count; i++) {
    const owner = cycle(ALL_SELLERS, leadSeq + i);
    const spread = count > 1 ? i / (count - 1) : 0;
    const ageDays = Math.round(minDays + (maxDays - minDays) * spread);
    const createdOn = daysAgo(ageDays);
    const revenue = 15000 + 5000 * ((leadSeq + i) % 12);
    leads.push({
      ProspectID: `DEMO-LEAD-${String(leadSeq++).padStart(4, '0')}`,
      FirstName: cycle(['Jordan', 'Casey', 'Riley', 'Morgan', 'Taylor', 'Avery', 'Quinn'], i),
      LastName: cycle(['Blake', 'Reed', 'Parker', 'Sawyer', 'Hale', 'Fenn', 'Voss'], i + 1),
      EmailAddress: `prospect${leadSeq}@example-client.com`,
      Phone: `+1-555-01${String(leadSeq).padStart(2, '0')}`,
      Company: cycle(CLIENTS, leadSeq + i),
      Source: cycle(['Inbound Web', 'Referral', 'Outbound', 'Partner', 'Event'], i),
      SourceCampaign: cycle(['Q-Demo-Gen', 'Partner-Co-Market', 'Outbound-ABM'], i),
      SourceMedium: cycle(['Organic', 'Paid', 'Email', 'Direct'], i),
      SourceContent: '',
      ProspectStage: stage,
      OwnerId: `OWNER-${owner.replace(/\s+/g, '').toUpperCase()}`,
      OwnerIdName: owner,
      OwnerIdEmailAddress: `${owner.toLowerCase().replace(/\s+/g, '.')}@example-demo.com`,
      CreatedOn: createdOn,
      ModifiedOn: createdOn,
      LeadLastModifiedOn: createdOn,
      ProspectActivityDate_Max: createdOn,
      ProspectActivityDate_Min: createdOn,
      Revenue: revenue,
      Score: 40 + ((leadSeq * 7) % 60),
      mx_Industry: cycle(INDUSTRIES, leadSeq),
      mx_Product: cycle(PRODUCTS, leadSeq),
      mx_Product_Category: cycle(PRODUCTS, leadSeq).split(' ')[0],
      mx_Lead_Channel: cycle(['Website', 'Referral', 'Outbound', 'Event'], leadSeq),
      mx_Country: cycle(COUNTRIES, leadSeq),
      mx_City: cycle(CITIES, leadSeq),
      mx_State: '',
      mx_Requirement_Summary: `Name: ${cycle(['Jordan', 'Casey', 'Riley'], i)}\nEmail: prospect${leadSeq}@example-client.com\nPurpose: Evaluating ${cycle(PRODUCTS, leadSeq)}`
    });
  }
});

// ---------------------------------------------------------------------------
// Write everything
// ---------------------------------------------------------------------------
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'hr.csv'), toCsv(hrRows, ['EmployeeCode', 'Name', 'Department', 'Designation', 'TeamLead']));
fs.writeFileSync(path.join(OUT_DIR, 'bookings.csv'), toCsv(bookingRows, [
  'Project ID', 'Project Name', 'Client Name', 'Location', 'Status', 'Sales Category',
  'Product Name', 'Sales Person', 'Booking', 'Receipt Amount', 'Quarter', 'FY', 'Project Owner'
]));
fs.writeFileSync(path.join(OUT_DIR, 'ewms.csv'), toCsv(ewmsRows, ['DivisionHead', 'Received', 'PendingPayment', 'Quarter', 'Year']));
fs.writeFileSync(path.join(OUT_DIR, 'leads.json'), JSON.stringify(leads, null, 2) + '\n');

console.log(`Wrote ${hrRows.length} HR rows, ${bookingRows.length} booking rows, ${ewmsRows.length} EWMS rows, ${leads.length} leads to ${OUT_DIR}`);
