// ============================================================================
// accessMap.js — role permission sets (tabs + data keys).
// WHO has which role now lives in the DB users.role column — not in a JS map.
// ============================================================================

const ROLES = {
  leadership: {
    // "relationships" (external referral/BD contacts — who introduced whom, status, and
    // the Add Activity log on top of it — see routes/relationshipActivity.js) is granted
    // to every role in this file, so anyone can add their own contacts. Leadership is the
    // only role that sees every tile unfiltered — dashboard.html's renderRelationships()
    // filters every other role down to just the tile matching their own name.
    // "admin" (see routes/admin.js) — add a new dashboard login and set/change
    // anyone's role from the dashboard itself. Deliberately not granted to any other
    // role below; unlike most data keys here, this one directly controls who can
    // create accounts and grant roles, so it stays leadership-only.
    tabs: ['starActivities', 'overview', 'goal', 'sales', 'receipt', 'portfolio', 'projects', 'linkedin', 'bank', 'investments', 'hr', 'performance', 'marketing', 'company', 'govtProjects', 'businessReviews', 'messages', 'relationships', 'admin'],
    data: ['bookings', 'ewms', 'hr', 'hrcost', 'deptCost', 'financialPosition', 'linkedin', 'marketing', 'companyDashboard', 'productPipeline', 'govtProjects', 'businessReviews', 'relationships', 'admin']
  },
  // "orgChart" below grants only the reduced HR columns (name/department/designation/
  // reporting line — see routes/data.js's /org-chart route) needed for the Goal tab's
  // VP rollup, without exposing the full HR sheet's sensitive fields (bench/resign/PIP
  // dates, pay type, gender) to roles outside HR/leadership.
  // "marketing" data (not the "marketing" tab) is granted to every role below that needs
  // the Sales/Portfolio/Goal/Projects pipeline rollup — as of the live-CRM-pipeline
  // migration, that rollup is derived from the same live LeadSquared lead feed the
  // Marketing tab uses (see dashboard.html's buildCrmPipelineRows), not a separate
  // "pipeline" data key/sheet anymore. Granting "marketing" data without "marketing" in
  // tabs means these roles can fetch the underlying lead list but never see the
  // Marketing tab's own UI/nav button.
  salesVp: {
    // "receipt" (Receipts tab) + "ewms" data added for the whole role — Sales VPs asked to
    // see Receipts by Delivery Head/EWMS projection the same way deliveryVp/finance/
    // leadership already do, not just their own sales bookings.
    tabs: ['starActivities', 'overview', 'goal', 'sales', 'receipt', 'portfolio', 'projects', 'linkedin', 'businessReviews', 'messages', 'relationships'],
    data: ['bookings', 'ewms', 'linkedin', 'orgChart', 'marketing', 'productPipeline', 'businessReviews', 'relationships']
  },
  deliveryVp: {
    // "sales"/"portfolio" (Sales Pipeline) added for the whole role — "productPipeline"
    // data goes with portfolio, since its "Pipeline by Product" section needs it.
    // Deliberately NOT "linkedin" (Outreach) — that one wasn't asked for.
    tabs: ['starActivities', 'overview', 'goal', 'sales', 'portfolio', 'receipt', 'projects', 'businessReviews', 'messages', 'relationships'],
    data: ['bookings', 'ewms', 'orgChart', 'marketing', 'productPipeline', 'businessReviews', 'relationships']
  },
  hr: {
    tabs: ['starActivities', 'overview', 'goal', 'hr', 'messages', 'relationships'],
    data: ['hr', 'relationships']
  },
  finance: {
    tabs: ['starActivities', 'overview', 'goal', 'bank', 'investments', 'performance', 'businessReviews', 'messages', 'relationships'],
    data: ['bookings', 'ewms', 'hrcost', 'deptCost', 'financialPosition', 'orgChart', 'marketing', 'businessReviews', 'relationships']
  },
  unlisted: {
    tabs: ['starActivities', 'overview', 'goal', 'messages', 'relationships'],
    data: ['bookings', 'orgChart', 'marketing', 'relationships']
  },
  // Both of these are narrow, single-purpose (and in groupCompanies' case, external,
  // non-Antier-staff) roles — a company-wide Overview summarizing tabs/data they don't
  // otherwise have access to (Sales, Bank, HR, etc.) has no place here. "messages" (the
  // internal 1:1 chat — see routes/chat.js) is granted to both, but groupCompanies gets
  // a deliberately narrower directory than everyone else here — see
  // GROUP_COMPANY_MANAGER_EMAIL in routes/chat.js for why.
  // "relationships" is granted to both — every role gets it now (see dashboard.html's
  // renderRelationships(), which filters everyone except leadership down to only the
  // tile matching their own name) so anyone can log their own contacts regardless of role.
  outreach: {
    tabs: ['starActivities', 'linkedin', 'messages', 'relationships'],
    data: ['linkedin', 'relationships']
  },
  marketingVp: {
    tabs: ['starActivities', 'overview', 'goal', 'marketing', 'businessReviews', 'messages', 'relationships'],
    data: ['bookings', 'orgChart', 'marketing', 'businessReviews', 'relationships']
  },
  // For stakeholders of the group's other companies (ASB/JUSST/FOUNDARY LLP) who
  // aren't Antier Solutions staff — no "goal" or any other Antier-specific tab, since
  // those show Antier Solutions' own internal sales/pipeline figures, not theirs.
  // "messages" is granted, but routes/chat.js restricts who a groupCompanies user can
  // actually reach to leadership plus their own business unit's manager — not the full
  // internal staff directory every other role with "messages" gets.
  groupCompanies: {
    tabs: ['starActivities', 'company', 'relationships', 'messages'],
    data: ['companyDashboard', 'relationships']
  },
  // The "Relationships only" option on routes/team.js's "Add Team Member" — for a
  // teammate whose whole job is managing PLG contacts under a VP, with none of that VP's
  // other tabs (Goal, Sales, Projects, etc.). Deliberately the narrowest role in this
  // file; a VP/leadership choosing "Full access" instead still gets the inviter's own
  // role, unchanged from before this option existed.
  relationshipsOnly: {
    tabs: ['starActivities', 'relationships', 'messages'],
    data: ['relationships']
  },
  // Sanitized-data demo deployment only (DEMO_MODE=true — see fixtures/demo/,
  // config/dataSources.js, public/dashboard.demo.html). Only ever granted to the single
  // seeded demo login (see scripts/seedUsers.js) on a demo instance, never on the real
  // production DB. Covers Overview, Sales, Sales Pipeline, Goal/VP Board, HR, Receipts,
  // Performance (Dept P&L), Funds/Treasury, and the Marketing (CRM) tab — all backed by
  // the fictional dataset in fixtures/demo/. No businessReviews/messages/relationships/
  // admin/projects/govtProjects/company — those aren't part of the fabricated story.
  demo: {
    tabs: ['overview', 'goal', 'sales', 'portfolio', 'hr', 'receipt', 'performance', 'bank', 'marketing'],
    data: ['bookings', 'ewms', 'hr', 'orgChart', 'deptCost', 'financialPosition', 'marketing']
  }
};

const DEFAULT_ROLE = 'unlisted';

// Per-user overrides layered on top of the role system — for the rare case where one
// person needs access beyond what their shared role grants, without affecting everyone
// else who has that role. Gaurav Sahni shares salesVp with Daljinder Uberoi and Nitin
// Sokhey, but only Gaurav asked for the Marketing/LeadSquared tab.
const EXTRA_ACCESS = {
  'gaurav.sahni@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  // These 5 delivery VPs asked for the Marketing tab — they share deliveryVp with
  // several other VPs (Danesh, Deepak Sharma, etc.) who didn't ask for it.
  'gagandeep@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  'karan.bhai@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  'karan.chopra@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  'swati.rana@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  'nikhil.uppal@antiersolutions.com': { tabs: ['marketing'], data: ['marketing'] },
  // Deepak Sharma is the named contact for ASB/JUSST/FOUNDARY LLP in the Company tab's
  // sheet — he shares deliveryVp with 8 other VPs who have no reason to see those
  // companies' headcount/revenue/salary figures.
  'deepak.sharma@antiersolutions.com': { tabs: ['company'], data: ['companyDashboard'] },
  // Vivek Aggarwal is the only person who should see the Edublock Pro business unit —
  // he's deliveryVp by default with no Company tab access at all otherwise. The
  // dashboard.html chip logic further restricts him to seeing ONLY Edublock Pro, not
  // the other business units this same data grant would otherwise expose.
  // "govtProjects" is a separate grant on the same entry — his own PO/milestone/invoice/
  // collection tracking tab (see routes/data.js's /govt-projects route), unrelated to the
  // Company tab's Edublock Pro business-unit figures above despite sharing his name.
  'vivek.aggarwal@antiersolutions.com': { tabs: ['company', 'govtProjects'], data: ['companyDashboard', 'govtProjects'] },
  // Aneesh Sharma is the named contact for Helium Wars in the Company tab's sheet — he's
  // deliveryVp by default with no Company tab access at all otherwise. Per explicit
  // request, dashboard.html's chip logic (RESTRICTED_BUSINESS_UNIT_VIEWERS) further
  // restricts him to seeing ONLY Helium Wars, not the other business units this same
  // data grant would otherwise expose.
  'aneesh.sharma@antiersolutions.com': { tabs: ['company'], data: ['companyDashboard'] }
};

// The Admin tab's "Custom" role (see routes/admin.js, db.js's users.custom_tabs column) —
// every tab a leadership user can hand-pick for one specific person, independent of any
// named role. Computed from the union of every named role's own tabs rather than
// hand-maintained, so a tab added to any role above is automatically offered here too —
// minus two deliberate exclusions:
// - "admin": same reasoning as leadership's own "admin" comment above — it directly
//   controls who can create accounts and grant roles, so it must never be grantable
//   through the generic custom-tab picker, only the fixed leadership role.
// - "investments": doesn't gate anything of its own in the frontend — the Investor Fund
//   content it was meant for is just a section inside the "Bank" tab's single page, with
//   no separate view/nav button tied to this key specifically. Selecting it alone would
//   grant financialPosition data but show no screen; anyone who needs that content should
//   just be given "Bank" instead, which already includes it.
const CUSTOM_SELECTABLE_TABS = Array.from(
  new Set(Object.values(ROLES).flatMap(r => r.tabs))
).filter(t => t !== 'admin' && t !== 'investments');

// What underlying data key(s) each tab actually needs to render its real content —
// lets the Admin tab's Custom picker work off tabs alone (what a non-technical admin
// actually thinks in) while still granting the right "data" permissions underneath
// automatically. "relationships" isn't listed per-tab here because every role already
// gets it unconditionally (see the "relationships" comment on EXTRA_ACCESS below) — a
// custom user gets it the same way, regardless of which tabs are picked.
const TAB_DATA_REQUIREMENTS = {
  goal: ['bookings', 'orgChart', 'marketing'],
  sales: ['bookings', 'marketing'],
  portfolio: ['bookings', 'marketing', 'productPipeline'],
  receipt: ['bookings', 'ewms'],
  // "bookings" too — the Collected KPI intentionally sources from the Bookings sheet
  // (whatever Receipt Amount is tagged to Project Owner "Vivek Aggarwal"), not from the
  // Govt Projects workbook at all. Without it, a custom-role user granted only this tab
  // has an empty rawBookingRows, so Collected silently shows ₹0 and the FY filter (which
  // used to derive its own options from rawBookingRows too) had nothing to show but "All".
  govtProjects: ['govtProjects', 'bookings'],
  // Self-contained — confirmed this is a brand-new manual log, independent of the
  // Bookings sheet (the Sales/Receipts/Goal tabs stay the only "real" revenue source).
  businessReviews: ['businessReviews'],
  projects: ['bookings', 'orgChart'],
  linkedin: ['linkedin'],
  bank: ['financialPosition'],
  hr: ['hr'],
  performance: ['bookings', 'ewms', 'hrcost', 'deptCost', 'financialPosition', 'orgChart', 'marketing'],
  marketing: ['marketing'],
  company: ['companyDashboard']
  // starActivities, overview, messages, relationships, admin: no data key of their own —
  // self-contained (own DB tables) or gracefully degrade with whatever's already granted.
};

function tabsAndDataForCustom(customTabs) {
  const tabs = Array.from(new Set([...(customTabs || []).filter(t => CUSTOM_SELECTABLE_TABS.includes(t)), 'relationships']));
  const data = Array.from(new Set(tabs.flatMap(t => TAB_DATA_REQUIREMENTS[t] || []).concat('relationships')));
  return { tabs, data };
}

// Takes the full user row (or session user), not just the role name — a 'custom' role has
// no fixed entry in ROLES at all, so resolving it needs that user's own custom_tabs.
function getRolePermissions(user) {
  const roleName = (user && user.role) || '';
  if (roleName === 'custom') {
    return { roleName: 'custom', ...tabsAndDataForCustom(user.custom_tabs) };
  }
  const name = ROLES[roleName] ? roleName : DEFAULT_ROLE;
  return { roleName: name, ...ROLES[name] };
}

function getExtraAccess(email) {
  const key = (email || '').trim().toLowerCase();
  return EXTRA_ACCESS[key] || { tabs: [], data: [] };
}

// Per-person override in the opposite direction from EXTRA_ACCESS — removes just the
// in-dashboard chat feature (see routes/chat.js) for someone who otherwise keeps their
// normal role/tabs/data. Excluded both ways: not listed as a contact for anyone else,
// and can't use Messages themselves.
const MESSAGING_EXCLUDED_EMAILS = new Set([
  // Developer who built this server — never meant to hold a standing role/login here at
  // all; already deactivated (is_active=false) separately, this is belt-and-suspenders.
  'anish.kumar@antiersolutions.com',
  // Requested removed from the chat directory outright.
  'danesh@antiersolutions.com',
  // Duplicate account for the same person as the already-active vikas@antiersolutions.com.
  'vikas.jangra@antiersolutions.com'
]);
function isMessagingExcluded(email) {
  return MESSAGING_EXCLUDED_EMAILS.has((email || '').trim().toLowerCase());
}

module.exports = { ROLES, DEFAULT_ROLE, getRolePermissions, getExtraAccess, isMessagingExcluded, CUSTOM_SELECTABLE_TABS };
