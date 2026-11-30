const SERVICE_CATEGORIES = new Set(require('./residentialRequests').SERVICE_CATEGORIES);

function credentialName(key) {
  return `CALENDAR_PROVIDER_TOKEN_${String(key || '').replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`;
}

function normalizeWindow(window) {
  const startsAt = new Date(window.startsAt); const endsAt = new Date(window.endsAt);
  const incomingPostalCodes = Array.isArray(window.postalCodes) ? window.postalCodes : String(window.postalCodes || '').split(',');
  const postalCodes = [...new Set(incomingPostalCodes.map(value => String(value).trim()).filter(value => /^\d{5}$/.test(value)))];
  if (!SERVICE_CATEGORIES.has(window.serviceCategory) || !Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt || endsAt - startsAt > 86400000 || !postalCodes.length) return null;
  return { serviceCategory: window.serviceCategory, postalCodes, startsAt, endsAt };
}

async function fetchAvailability(connection, { fetchImpl = global.fetch, now = new Date() } = {}) {
  if (connection.provider === 'manual') return [];
  if (!['generic_json', 'google_calendar', 'microsoft_graph'].includes(connection.provider)) throw new Error('Unsupported calendar provider');
  const token = process.env[credentialName(connection.credentialKey)];
  if (!token) throw new Error('Calendar provider credential is not configured');
  let url;
  if (connection.provider === 'google_calendar') {
    url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(connection.externalCalendarId)}/events`);
    url.searchParams.set('timeMin', now.toISOString()); url.searchParams.set('singleEvents', 'true'); url.searchParams.set('orderBy', 'startTime'); url.searchParams.set('maxResults', '500');
  } else if (connection.provider === 'microsoft_graph') {
    const end = new Date(now.getTime() + 90 * 86400000);
    url = new URL(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(connection.externalCalendarId)}/calendarView`);
    url.searchParams.set('startDateTime', now.toISOString()); url.searchParams.set('endDateTime', end.toISOString()); url.searchParams.set('$top', '500');
  } else {
    const baseUrl = process.env.CALENDAR_PROVIDER_BASE_URL;
    if (!baseUrl) throw new Error('Calendar provider URL is not configured');
    url = new URL('/availability', baseUrl); url.searchParams.set('calendarId', connection.externalCalendarId); url.searchParams.set('from', now.toISOString());
  }
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Calendar provider returned ${response.status}`);
  const payload = await response.json();
  let rows;
  if (connection.provider === 'google_calendar') rows = (payload.items || []).map(item => ({ ...item.extendedProperties?.private, startsAt: item.start?.dateTime || item.start?.date, endsAt: item.end?.dateTime || item.end?.date }));
  else if (connection.provider === 'microsoft_graph') rows = (payload.value || []).map(item => ({ startsAt: item.start?.dateTime, endsAt: item.end?.dateTime, serviceCategory: item.categories?.[0], postalCodes: item.location?.postalAddress?.postalCode ? [item.location.postalAddress.postalCode] : [] }));
  else rows = Array.isArray(payload) ? payload : payload.windows;
  return (Array.isArray(rows) ? rows : []).map(normalizeWindow).filter(Boolean).slice(0, 500);
}

module.exports = { credentialName, fetchAvailability, normalizeWindow };
