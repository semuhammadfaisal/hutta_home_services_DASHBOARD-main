const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('unified migration covers new agent portal operational models and stays dry-run by default', () => {
  const source = read('backend/migrate-agent-portal.js');
  for (const name of ['AgentNotificationPreference', 'AgentAvailabilityRequest', 'AgentReferralLedger', 'VendorAvailabilitySlot', 'VendorCalendarConnection', 'InspectionParseDraft']) assert.match(source, new RegExp(name));
  assert.match(source, /if \(!APPLY\)/);
  assert.match(source, /Model\.createIndexes\(\)/);
  const pkg = JSON.parse(read('backend/package.json'));
  assert.equal(pkg.scripts['migrate:agent-portal'], 'node migrate-agent-portal.js');
  assert.equal(pkg.scripts['migrate:agent-portal:apply'], 'node migrate-agent-portal.js --apply');
});

test('agent API exposes pagination, notification preferences, uploads, extraction review and scheduling requests', () => {
  const route = read('backend/routes/agent.js');
  for (const phrase of ['/notifications/read-all', '/notification-preferences', '/documents/:documentId/extraction/review', '/availability-requests', 'nextCursor']) assert.match(route, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(route, /uploadAgent|InspectionParseDraft|parseInspectionDocument/);
  assert.match(route, /approvedRewardUnits/);
});

test('staff API supports availability CRUD, calendar sync, scheduling decisions, metrics and reward review', () => {
  const route = read('backend/routes/agentAdmin.js');
  for (const phrase of ['/availability-slots', '/calendar-connections', '/availability-requests', '/metrics', '/referral-ledger', '/access-history']) assert.match(route, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(route, /overlapping confirmed availability/);
  assert.match(route, /fetchAvailability/);
});

test('portal UI connects document upload, notification controls, scheduling requests and staff availability', () => {
  const html = read('pages/agent-portal.html'); const client = read('assets/js/agent-portal.js'); const admin = read('assets/js/agent-availability-admin.js'); const dashboard = read('pages/admin-dashboard.html');
  for (const id of ['documentUploadForm', 'notificationFilter', 'markAllNotificationsRead', 'notificationPreferencesForm']) assert.match(html, new RegExp(`id="${id}"`));
  for (const call of ['uploadAgentTransactionDocument', 'requestAgentAvailability', 'readAllAgentNotifications', 'updateAgentNotificationPreferences']) assert.match(client, new RegExp(call));
  assert.match(dashboard, /agentAvailabilityForm/); assert.match(dashboard, /agentCalendarConnectionForm/); assert.match(admin, /decideAgentAdminAvailabilityRequest/);
});

test('overview v2 guides empty accounts and unifies setup, actions, deadlines, and quick tasks', () => {
  const route = read('backend/routes/agent.js'); const html = read('pages/agent-portal.html'); const client = read('assets/js/agent-portal.js'); const css = read('assets/css/agent-portal.css');
  for (const field of ['setupProgress', 'quickActions', 'actionItems', 'deadlines', 'pendingDocumentReviews', 'pendingSchedulingRequests', 'actionsDue', 'unreadUpdates']) assert.match(route, new RegExp(field));
  for (const id of ['overviewStarter', 'overviewQuickActions', 'overviewSetup', 'overviewSetupSteps', 'overviewRange', 'overviewWidgetControls', 'overviewReferralSnapshot']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /Today’s action center/); assert.match(html, /Appointments & deadlines/);
  assert.match(client, /downloadCalendarEvent/); assert.match(client, /copy_referral/); assert.match(client, /overview-readiness/); assert.match(client, /overviewWidgetPreferences/); assert.match(client, /overviewRange/);
  assert.match(css, /\.overview-starter/); assert.match(css, /\.quick-action-list/); assert.match(css, /\.setup-step-list/); assert.match(css, /\.referral-snapshot/);
});

test('client portfolio provides readiness, access, filtering, export, pagination, and direct actions', () => {
  const route = read('backend/routes/agent.js'); const html = read('pages/agent-portal.html'); const client = read('assets/js/agent-portal.js'); const api = read('assets/js/api-service.js'); const css = read('assets/css/agent-portal.css');
  for (const field of ['accessDaysRemaining', 'openWorkItems', 'atRiskItems', 'nextAppointment', 'accessExpiringWithinSevenDays']) assert.match(route, new RegExp(field));
  for (const id of ['portfolioMetrics', 'portfolioFilter', 'portfolioSort', 'portfolioResultCount', 'portfolioExport', 'loadMoreInvitations']) assert.match(html, new RegExp(`id="${id}"`));
  for (const behavior of ['exportPortfolioSummary', 'loadMoreInvitations', 'data-portfolio-request', 'data-portfolio-document', 'portfolio-readiness']) assert.match(client, new RegExp(behavior));
  assert.match(api, /client-invitations\?limit=/); assert.match(css, /\.portfolio-property/); assert.match(css, /\.permission-chips/);
});

test('manual inspection parser preserves a human-review fallback', async () => {
  const { parseInspectionDocument } = require('../utils/inspectionParser');
  const result = await parseInspectionDocument({ buffer: Buffer.from('%PDF-test'), mimeType: 'application/pdf', filename: 'inspection.pdf' }, 'manual');
  assert.equal(result.status, 'not_configured'); assert.deepEqual(result.items, []); assert.match(result.message, /review the original/i);
});

test('calendar adapter validates imported windows and never accepts arbitrary service names', () => {
  const { normalizeWindow, credentialName } = require('../utils/vendorCalendarProvider');
  const valid = normalizeWindow({ serviceCategory: 'Plumbing', postalCodes: ['85001', 'bad'], startsAt: '2027-01-01T17:00:00Z', endsAt: '2027-01-01T18:00:00Z' });
  assert.equal(valid.serviceCategory, 'Plumbing'); assert.deepEqual(valid.postalCodes, ['85001']);
  assert.equal(normalizeWindow({ serviceCategory: 'Anything', postalCodes: ['85001'], startsAt: '2027-01-01T17:00:00Z', endsAt: '2027-01-01T18:00:00Z' }), null);
  assert.equal(credentialName('smplfix-primary'), 'CALENDAR_PROVIDER_TOKEN_SMPLFIX_PRIMARY');
});

test('portal metrics produce counters and timing summaries without customer data', () => {
  const metrics = require('../utils/agentPortalMetrics'); metrics.increment('test_counter', { outcome: 'ok' }); metrics.observe('test_timer', 25, { outcome: 'ok' }); const snapshot = metrics.snapshot();
  assert.ok(snapshot.counters.some(item => item.key.includes('test_counter'))); assert.ok(snapshot.timings.some(item => item.key.includes('test_timer') && item.averageMs === 25));
  assert.doesNotMatch(JSON.stringify(snapshot), /customer|email|phone/i);
});
