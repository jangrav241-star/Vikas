// ============================================================================
// sheetCache.js — proactively refreshes every published Google Sheets CSV in
// the background on a fixed interval, so a dashboard request is always served
// from memory instantly instead of waiting on a live Google Sheets round-trip
// (which is what made data feel slow to "reflect" on page load/refresh).
// Falls back to a live fetch only if a URL has no cached value at all yet —
// e.g. the brief window right after a server restart before the first
// background refresh completes, or a source added after startup.
// ============================================================================

const fs = require('fs');
const path = require('path');

const cache = new Map(); // url -> { text, fetchedAt }

// DEMO_MODE's "demo:<key>" markers (see config/dataSources.js) resolve to a local CSV
// fixture instead of a live Google Sheets fetch — same cache/refresh machinery below,
// just a different read at the bottom of the chain.
function readDemoFixture(url){
  const key = url.slice('demo:'.length);
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'demo', `${key}.csv`), 'utf8');
}

async function fetchLive(url){
  if (url.startsWith('demo:')) return readDemoFixture(url);
  const bustedUrl = url + (url.includes('?') ? '&' : '?') + '_cb=' + Date.now();
  // Google's publish-to-web CSV endpoint returns 403 for requests with no User-Agent (or
  // one that doesn't look like a browser) — Node's fetch() sends nothing by default. This
  // header is the standard fix, not a workaround specific to this sandbox.
  const response = await fetch(bustedUrl, {
    method: 'GET',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    }
  });
  if (!response.ok) throw new Error(`Upstream sheet returned HTTP ${response.status}`);
  return response.text();
}

async function refreshOne(url){
  if (!url) return; // reserved-but-not-yet-published source (see config/dataSources.js) — nothing to fetch
  try {
    const text = await fetchLive(url);
    cache.set(url, { text, fetchedAt: Date.now() });
  } catch (err) {
    // Keep serving whatever was cached before — a transient Google-side hiccup
    // shouldn't break the dashboard, just leave it briefly staler than usual.
    console.error(`[sheetCache] refresh failed for ${url}:`, err.message);
  }
}

async function refreshAll(urls){
  await Promise.allSettled(urls.map(refreshOne));
}

let refreshTimer = null;

// Kicks off an immediate refresh (don't wait for the first interval tick — otherwise
// the cache would sit empty for a full interval right after every restart) and then
// re-refreshes every `intervalMs`. Safe to call once at server startup.
function startBackgroundRefresh(urls, intervalMs){
  refreshAll(urls);
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => refreshAll(urls), intervalMs);
}

// What request handlers call — instant once the cache is warm (the normal case). Only
// falls through to a live fetch if this exact URL was never seen by the background
// refresher (cold start, or a source not passed to startBackgroundRefresh).
async function getCachedCsv(url){
  if (!url) return ''; // reserved-but-not-yet-published source — see config/dataSources.js
  const cached = cache.get(url);
  if (cached) return cached.text;
  const text = await fetchLive(url);
  cache.set(url, { text, fetchedAt: Date.now() });
  return text;
}

function cacheAgeMs(url){
  const cached = cache.get(url);
  return cached ? Date.now() - cached.fetchedAt : null;
}

module.exports = { getCachedCsv, startBackgroundRefresh, cacheAgeMs };
