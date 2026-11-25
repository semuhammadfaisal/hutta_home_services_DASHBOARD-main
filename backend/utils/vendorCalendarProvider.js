const SERVICE_CATEGORIES = new Set(require('./residentialRequests').SERVICE_CATEGORIES);

function credentialName(key) {
  return `CALENDAR_PROVIDER_TOKEN_${String(key || '').replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`;
}

function normalizeWindow(window) {
  const startsAt = new Date(window.startsAt); const endsAt = new Date(window.endsAt);
  const postalCodes = Array.isArray(window.postalCodes) ? [...new Set(window.postalCodes.map(String).filter(value => /^\d{5}$/.test(value)))] : [];
  if (!SERVICE_CATEGORIES.has(window.serviceCategory) || !Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt || endsAt - startsAt > 86400000 || !postalCodes.length) return null;
  return { serviceCategory: window.serviceCategory, postalCodes, startsAt, endsAt };
}

async function fetchAvailability(connection, { fetchImpl = global.fetch, now = new Date() } = {}) {
  if (connection.provider === 'manual') return [];
  if (connection.provider !== 'generic_json') throw new Error('Unsupported calendar provider');
  const baseUrl = process.env.CALENDAR_PROVIDER_BASE_URL;
  const token = process.env[credentialName(connection.credentialKey)];
  if (!baseUrl || !token) throw new Error('Calendar provider URL or credential is not configured');
  const url = new URL('/availability', baseUrl); url.searchParams.set('calendarId', connection.externalCalendarId); url.searchParams.set('from', now.toISOString());
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Calendar provider returned ${response.status}`);
  const payload = await response.json(); const rows = Array.isArray(payload) ? payload : payload.windows;
  return (Array.isArray(rows) ? rows : []).map(normalizeWindow).filter(Boolean).slice(0, 500);
}

module.exports = { credentialName, fetchAvailability, normalizeWindow };
