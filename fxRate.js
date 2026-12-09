// ============================================================================
// fxRate.js — live USD → INR market rate, used only to lock Gaurav Sahni's own
// account to a fixed rate ₹5 below the real market price (see dashboard.html's
// applyRoleBasedNav). Every other role uses the dashboard's own editable default
// rate and never calls this.
// ============================================================================

const FX_API_URL = 'https://open.er-api.com/v6/latest/USD';
const FX_FETCH_TIMEOUT_MS = 8000;
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours — a market rate this stale is still fine for this use

let cachedRate = null;
let cachedAt = 0;

async function fetchLiveRate() {
  let response;
  try {
    response = await fetch(FX_API_URL, { signal: AbortSignal.timeout(FX_FETCH_TIMEOUT_MS) });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new Error(`FX rate provider did not respond within ${FX_FETCH_TIMEOUT_MS / 1000}s`);
    }
    throw err;
  }
  if (!response.ok) throw new Error(`FX rate provider returned HTTP ${response.status}`);
  const data = await response.json();
  const rate = data && data.rates && data.rates.INR;
  if (typeof rate !== 'number' || !(rate > 0)) throw new Error('FX rate provider response missing a usable INR rate');
  return rate;
}

// Returns the live USD/INR rate, cached for FX_CACHE_TTL_MS so normal traffic never waits
// on the external API. Throws only if there's no cached value yet AND the live fetch fails
// (a stale cached rate is always preferred over an error, since this only feeds a "current
// market rate minus 5" display lock, not anything transactional).
async function getUsdInrRate() {
  const isStale = (Date.now() - cachedAt) >= FX_CACHE_TTL_MS;
  if (cachedRate === null || isStale) {
    try {
      cachedRate = await fetchLiveRate();
      cachedAt = Date.now();
    } catch (err) {
      if (cachedRate === null) throw err;
      console.error('FX rate refresh failed, serving last known rate:', err.message);
    }
  }
  return cachedRate;
}

module.exports = { getUsdInrRate };
