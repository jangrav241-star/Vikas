#!/usr/bin/env node
/**
 * Generates the fictional dataset served when DEMO_MODE=true (see sheetCache.js's
 * "demo:" URL scheme and leadsquared.js's DEMO_MODE branch). Everything here is a
 * made-up company/people/numbers — none of it is derived from real Antier data.
 *
 * Re-run this (`node scripts/generateDemoFixtures.js`) any time the demo roster/story
 * needs reshaping, or to roll the lead/date "age" fields forward so the Sales Pipeline
 * tab's Fresh/Aging/Stale health pie and the HR tab's bench/resign/PIP reminders still
 * look current. Writes into fixtures/demo/.
 *
 * IMPORTANT: public/dashboard.demo.html hardcodes this exact roster (ACTIVE_SALES_PERSONS,
 * SALES_VP_NAMES, DELIVERY_HEAD_DEPARTMENTS, HR_COST_LABEL_MAP, etc. — see that file's own
 * comments). If you rename anyone/any department here, update the matching constants
 * there too, or the Goal/VP Board rollup and Dept P&L join will silently drop them.
 */
const fs = require('fs');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'fixtures', 'demo');

// Anchor "today" for lead/HR-date age math — re-running this script with a later anchor
// keeps everything date-relative looking current. Not read anywhere else.
const ANCHOR = new Date('2026-12-09T12:00:00Z');
function daysAgo(n) { return new Date(ANCHOR.getTime() - n * 24 * 60 * 60 * 1000); }
function isoDate(d) { return d.toISOString().slice(0, 10); }
function daysAgoIso(n) { return isoDate(daysAgo(n)); }
function daysFromNowIso(n) { return isoDate(daysAgo(-n)); }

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

// Delivery verticals — Project Owner literal names. No HR record needed for the heads
// themselves (the real app's resolveVpForDeliveryHead() maps these by plain dictionary
// lookup, not an HR chain walk — see dashboard.html's own comment above that function).
// Each also carries a department-cost profile used by the Dept P&L (deptCost) fixture.
const DELIVERY_HEADS = ['Arjun Vale', 'Ines Moreau', 'Tariq Hassan', 'Grace Lindqvist', 'Marco Duarte'];
const DEPARTMENTS = [
  { dept: 'Cloud Platforms', head: 'Arjun Vale', headcount: 16, avgMonthlyCostInr: 140000 },
  { dept: 'Data & Analytics', head: 'Ines Moreau', headcount: 13, avgMonthlyCostInr: 150000 },
  { dept: 'Fintech Solutions', head: 'Tariq Hassan', headcount: 20, avgMonthlyCostInr: 130000 },
  { dept: 'Digital Experience', head: 'Grace Lindqvist', headcount: 10, avgMonthlyCostInr: 120000 },
  { dept: 'Enterprise Integration', head: 'Marco Duarte', headcount: 12, avgMonthlyCostInr: 135000 }
];
// Support departments — no revenue of their own (REVENUE_DEPARTMENTS in dashboard.demo.html
// doesn't include these), just headcount + cost for the HR tab and Dept P&L's "support" rows.
const SUPPORT_DEPARTMENTS = [
  { dept: 'HR', headcount: 4, avgMonthlyCostInr: 95000, leadDesignation: 'HR Manager', designation: 'HR Executive' },
  { dept: 'Finance', headcount: 5, avgMonthlyCostInr: 110000, leadDesignation: 'Finance Manager', designation: 'Finance Executive' },
  { dept: 'IT & DevOps', headcount: 4, avgMonthlyCostInr: 105000, leadDesignation: 'IT Manager', designation: 'IT Support Specialist' },
  { dept: 'Admin', headcount: 3, avgMonthlyCostInr: 70000, leadDesignation: 'Admin Manager', designation: 'Admin Executive' }
];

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
function toRawCsv(grid) {
  return grid.map(row => row.map(csvEscape).join(',')).join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// HR fixture — EmployeeCode/Name/Department/Designation/TeamLead/EmployeeStatus plus
// the bench/resign/PIP/joining date fields the HR tab reads. Covers: the 3 Sales VPs +
// reps (needed for the Goal tab's VP rollup — see resolveSalesRepIdentity), every
// delivery vertical's headcount (for the HR tab + Dept P&L's live-headcount join —
// see HR_COST_LABEL_MAP/computeLiveHeadcounts in dashboard.demo.html), and 4 support
// departments (HR/Finance/IT & DevOps/Admin) for company-wide headcount completeness.
// ---------------------------------------------------------------------------
const FIRST_NAMES = [
  'Oliver', 'Mia', 'Ethan', 'Zara', 'Lucas', 'Nadia', 'Henry', 'Priyanka', 'Felix', 'Amara',
  'Leo', 'Ingrid', 'Victor', 'Chidi', 'Sana', 'Dmitri', 'Elena', 'Kwame', 'Freya', 'Tomas',
  'Aisha', 'Milo', 'Ravi', 'Clara', 'Omar', 'Yuki', 'Ines', 'Pablo', 'Nina', 'Arjun'
];
const LAST_NAMES = [
  'Hartman', 'Okafor', 'Petrov', 'Lindqvist', 'Mendes', 'Novak', 'Suleiman', 'Fontaine',
  'Larsson', 'Diallo', 'Kowalski', 'Ferraro', 'Nakamura', 'Osei', 'Rask', 'Vance',
  'Abara', 'Castellano', 'Dubois', 'Winslow'
];
let nameSeq = 0;
function nextPersonName() {
  const first = cycle(FIRST_NAMES, nameSeq);
  const last = cycle(LAST_NAMES, nameSeq + 3);
  nameSeq++;
  return `${first} ${last}`;
}

const DESIGNATIONS_BY_LEVEL = {
  lead: 'Engineering Manager',
  senior: 'Senior Engineer',
  mid: 'Engineer',
  junior: 'Associate Engineer',
  analyst: 'Business Analyst',
  qa: 'QA Engineer'
};

const hrRows = [];
let empCodeSeq = 1;
function nextEmpCode() { return `DEMO-E${String(empCodeSeq++).padStart(3, '0')}`; }

// Sales VPs + reps — see SALES_VP_NAMES/resolveSalesRepIdentity in dashboard.demo.html.
SALES_VPS.forEach(vp => {
  hrRows.push({
    EmployeeCode: vp.code, Name: vp.name, Department: `Sales - ${vp.name}`,
    Designation: 'Vice President - Sales', TeamLead: '', EmployeeStatus: 'Working',
    JoiningDate: daysAgoIso(900 + nameSeq * 11), BenchDate: '', BenchEndDate: '',
    ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
  });
  vp.reps.forEach(rep => {
    hrRows.push({
      EmployeeCode: rep.code, Name: rep.name, Department: `Sales - ${vp.name}`,
      Designation: 'Business Development Manager', TeamLead: vp.name, EmployeeStatus: 'Working',
      JoiningDate: daysAgoIso(400 + nameSeq * 17), BenchDate: '', BenchEndDate: '',
      ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
    });
  });
});

// A handful of non-"Working" statuses spread across delivery departments, so the HR
// tab's bench/resign/PIP widgets have something real to show — indices chosen so each
// status lands in a different department rather than all piling into one.
const SPECIAL_STATUS_PLAN = [
  { deptIdx: 0, offset: 2, status: 'Benched' },
  { deptIdx: 1, offset: 3, status: 'Benched' },
  { deptIdx: 2, offset: 1, status: 'Resigned' },
  { deptIdx: 3, offset: 2, status: 'PIP' },
  { deptIdx: 4, offset: 1, status: 'Benched' },
  { deptIdx: 0, offset: 7, status: 'PIP' },
  { deptIdx: 2, offset: 9, status: 'Resigned' }
];

DEPARTMENTS.forEach((d, deptIdx) => {
  const leadName = nextPersonName();
  hrRows.push({
    EmployeeCode: nextEmpCode(), Name: leadName, Department: d.dept,
    Designation: DESIGNATIONS_BY_LEVEL.lead, TeamLead: '', EmployeeStatus: 'Working',
    JoiningDate: daysAgoIso(1100 + deptIdx * 40), BenchDate: '', BenchEndDate: '',
    ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
  });
  for (let i = 1; i < d.headcount; i++) {
    const name = nextPersonName();
    const level = cycle(['senior', 'mid', 'mid', 'junior', 'analyst', 'qa'], i + deptIdx);
    const special = SPECIAL_STATUS_PLAN.find(s => s.deptIdx === deptIdx && s.offset === i);
    const status = special ? special.status : 'Working';
    const row = {
      EmployeeCode: nextEmpCode(), Name: name, Department: d.dept,
      Designation: DESIGNATIONS_BY_LEVEL[level], TeamLead: leadName, EmployeeStatus: status,
      JoiningDate: daysAgoIso(150 + i * 23 + deptIdx * 31),
      BenchDate: '', BenchEndDate: '', ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
    };
    if (status === 'Benched') {
      row.BenchDate = daysAgoIso(25 + i * 3);
      row.BenchEndDate = ''; // still ongoing
    } else if (status === 'Resigned') {
      row.ResignStartDate = daysAgoIso(60 + i * 2);
      row.ResignEndDate = daysAgoIso(15 + i);
    } else if (status === 'PIP') {
      row.PipStartDate = daysAgoIso(35 + i);
      row.PipEndDate = daysFromNowIso(20 + i);
    }
    hrRows.push(row);
  }
});

SUPPORT_DEPARTMENTS.forEach((d, sIdx) => {
  const leadName = nextPersonName();
  hrRows.push({
    EmployeeCode: nextEmpCode(), Name: leadName, Department: d.dept,
    Designation: d.leadDesignation, TeamLead: '', EmployeeStatus: 'Working',
    JoiningDate: daysAgoIso(1000 + sIdx * 50), BenchDate: '', BenchEndDate: '',
    ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
  });
  for (let i = 1; i < d.headcount; i++) {
    hrRows.push({
      EmployeeCode: nextEmpCode(), Name: nextPersonName(), Department: d.dept,
      Designation: d.designation, TeamLead: leadName, EmployeeStatus: 'Working',
      JoiningDate: daysAgoIso(300 + i * 40 + sIdx * 13), BenchDate: '', BenchEndDate: '',
      ResignStartDate: '', ResignEndDate: '', PipStartDate: '', PipEndDate: ''
    });
  }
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
        'Project Name': `${DEPARTMENTS.find(d => d.head === owner).dept} Engagement — ${cycle(CLIENTS, qIdx + sIdx)}`,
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
// Department Cost sheet (Dept P&L) — raw grid, no header:true (see
// parseHrCostSheet() in dashboard.demo.html). Row 0: one "Mon-YY" label per month
// above its Headcount/Direct-Cost column pair. Row 1: "Headcount" / "<Month> Direct
// Cost (₹)" captions. Rows 2+: one per department, ending wherever the rows stop.
// Row labels match hr.csv's "Department" field EXACTLY (see HR_COST_LABEL_MAP in
// dashboard.demo.html) so no HR_LIVE_DEPT_OVERRIDES-style alias is needed.
// ---------------------------------------------------------------------------
const COST_MONTHS = [
  { label: 'Jul-26', word: 'July' }, { label: 'Aug-26', word: 'August' }, { label: 'Sep-26', word: 'September' },
  { label: 'Oct-26', word: 'October' }, { label: 'Nov-26', word: 'November' }, { label: 'Dec-26', word: 'December' }
];
function liveWorkingHeadcount(dept) {
  return hrRows.filter(r => r.Department === dept && r.EmployeeStatus === 'Working').length;
}
const deptCostGrid = [];
const row0 = [''];
const row1 = [''];
COST_MONTHS.forEach(m => {
  row0.push(m.label, '');
  row1.push('Headcount', `${m.word} Direct Cost (₹)`);
});
deptCostGrid.push(row0, row1);
[...DEPARTMENTS, ...SUPPORT_DEPARTMENTS].forEach((d, i) => {
  const headcount = liveWorkingHeadcount(d.dept);
  const row = [d.dept];
  COST_MONTHS.forEach((m, mi) => {
    const variance = 1 + (((i + mi) % 5) - 2) * 0.01; // small month-to-month wobble, +/-2%
    row.push(headcount, Math.round(headcount * d.avgMonthlyCostInr * variance));
  });
  deptCostGrid.push(row);
});
deptCostGrid.push(['Total']);

// ---------------------------------------------------------------------------
// Financial Position / Bank & Fund breakdown — raw grid (see
// parseFinancialPositionBlock() in dashboard.demo.html). Values already in ₹ Crore.
// Blocks are separated by a fully-blank-first-cell row.
// ---------------------------------------------------------------------------
const financialPositionGrid = [
  ['Financial Position as on 30-Nov-2026', ''],
  [''],
  ['Indian Bank Balance', '12.50'],
  ['Kotak', '5.20'],
  ['ICICI', '4.10'],
  ['HDFC', '3.20'],
  [''],
  ['Dubai Bank Balance', '3.80'],
  ['Emirates NBD', '3.80'],
  [''],
  ['Total Banking Operational Fund', '16.30'],
  [''],
  ['Investor Funds', ''],
  ['Investor Funds FDR', '8.00'],
  ['PMS Funds', '5.50'],
  ['Investor Funds Total', '13.50'],
  [''],
  ['Mutual Fund - Gratuity', '2.10'],
  [''],
  ['OD Available to Use', '4.00'],
  [''],
  ['Proposed Investment', '1.50'],
  [''],
  ['Total', '33.40']
];

// ---------------------------------------------------------------------------
// LeadSquared-shaped leads fixture (CRM pipeline). OwnerIdName must exactly match a
// name in hrRows/SALES_VPS so resolveSalesRepIdentity() in the demo dashboard resolves
// it to a VP — see buildCrmPipelineRows() in dashboard.html.
// ---------------------------------------------------------------------------
const ALL_SELLERS = SALES_VPS.flatMap(vp => [vp.name, ...vp.reps.map(r => r.name)]);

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
    const createdOn = daysAgo(ageDays).toISOString();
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
fs.writeFileSync(path.join(OUT_DIR, 'hr.csv'), toCsv(hrRows, [
  'EmployeeCode', 'Name', 'Department', 'Designation', 'TeamLead', 'EmployeeStatus',
  'JoiningDate', 'BenchDate', 'BenchEndDate', 'ResignStartDate', 'ResignEndDate', 'PipStartDate', 'PipEndDate'
]));
fs.writeFileSync(path.join(OUT_DIR, 'bookings.csv'), toCsv(bookingRows, [
  'Project ID', 'Project Name', 'Client Name', 'Location', 'Status', 'Sales Category',
  'Product Name', 'Sales Person', 'Booking', 'Receipt Amount', 'Quarter', 'FY', 'Project Owner'
]));
fs.writeFileSync(path.join(OUT_DIR, 'ewms.csv'), toCsv(ewmsRows, ['DivisionHead', 'Received', 'PendingPayment', 'Quarter', 'Year']));
fs.writeFileSync(path.join(OUT_DIR, 'deptCost.csv'), toRawCsv(deptCostGrid));
fs.writeFileSync(path.join(OUT_DIR, 'financialPosition.csv'), toRawCsv(financialPositionGrid));
fs.writeFileSync(path.join(OUT_DIR, 'leads.json'), JSON.stringify(leads, null, 2) + '\n');

console.log(`Wrote ${hrRows.length} HR rows, ${bookingRows.length} booking rows, ${ewmsRows.length} EWMS rows, ${deptCostGrid.length} dept-cost grid rows, ${financialPositionGrid.length} financial-position grid rows, ${leads.length} leads to ${OUT_DIR}`);
