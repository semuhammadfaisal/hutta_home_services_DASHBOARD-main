const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { safePayload } = require('../utils/portalIntegration');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const model = read('backend/models/PortalSyncEvent.js');
const integration = read('backend/utils/portalIntegration.js');
const agent = read('backend/routes/agent.js');
const crm = read('backend/routes/agentAdmin.js');
const orders = read('backend/routes/orders.js');
const residential = read('backend/routes/residentialFeatures.js');
const homeownerAccess = read('backend/routes/agentClientInvitations.js');
const vendor = read('backend/routes/vendorPortal.js');
const agentUi = read('assets/js/agent-portal.js');
const residentialUi = read('assets/js/residential-features.js');
const vendorUi = read('assets/js/vendor-portal.js');
const crmUi = read('assets/js/agent-directory-admin.js');

test('durable integration events connect internal CRM workflows to all scoped portals', () => {
  assert.match(model, /eventId.*unique: true/);
  assert.match(model, /targetPortals/);
  assert.match(model, /delivery/);
  assert.match(integration, /markPortalEventDelivered/);
  assert.match(integration, /delivery\.\$\.attempts/);
  assert.match(crm, /crm_request_advanced/);
  assert.match(orders, /vendor_assignment_created/);
  assert.match(orders, /publishCrmOrderUpdate/);
  assert.match(agent, /service_request_created/);
});

test('Residential Client Portal synchronizes messages, access decisions, and live events', () => {
  assert.match(residential, /router\.get\('\/events'/);
  assert.match(residential, /sourcePortal: 'residential'/);
  assert.match(homeownerAccess, /homeowner_agent_access_accepted/);
  assert.match(homeownerAccess, /access_extension_approved/);
  assert.match(homeownerAccess, /homeowner_agent_access_revoked/);
  assert.match(residentialUi, /new EventSource\('\/api\/residential\/features\/events'\)/);
});

test('Vendor Portal synchronizes assignment status, messages, completion, and CRM assignments', () => {
  assert.match(vendor, /router\.get\('\/events'/);
  for (const eventType of ['vendor_assignment_status_changed', 'vendor_message_sent', 'vendor_completion_submitted']) assert.match(vendor, new RegExp(eventType));
  assert.match(vendor, /publishVendorOrderUpdate/);
  assert.match(vendorUi, /new EventSource\('\/api\/vendor-portal\/events'\)/);
  assert.match(orders, /targetPortals: \['agent', 'residential', 'vendor'\]/);
});

test('cross-portal notifications are persisted for scoped homeowners and agents', () => {
  assert.match(agent, /Your agent requested service/);
  assert.match(agent, /Message from your real estate agent/);
  assert.match(vendor, /recipients\.map\(userId => Notification\.create/);
  assert.match(orders, /recipients\.map\(userId => Notification\.create/);
  assert.match(homeownerAccess, /Access extension approved/);
});

test('all four portal surfaces consume real-time synchronization events', () => {
  assert.match(agent, /event: portal-sync/);
  assert.match(crm, /router\.get\('\/events'/);
  assert.match(agentUi, /addEventListener\('portal-sync'/);
  assert.match(residentialUi, /addEventListener\('portal-sync'/);
  assert.match(vendorUi, /addEventListener\('portal-sync'/);
  assert.match(crmUi, /addEventListener\('portal-sync'/);
});

test('integration payload sealing blocks credentials and private financial fields', () => {
  assert.deepEqual(safePayload({ workflowStatus: 'scheduled', approvalAuthority: 'homeowner', paymentAuthority: 'homeowner' }), { workflowStatus: 'scheduled', approvalAuthority: 'homeowner', paymentAuthority: 'homeowner' });
  for (const payload of [{ token: 'secret' }, { passwordHash: 'secret' }, { vendorCost: 10 }, { margin: 5 }, { paymentMethod: 'card' }, { bankAccount: '123' }, { internalNotes: 'private' }]) assert.throws(() => safePayload(payload), /Private integration field blocked/);
  assert.match(integration, /FORBIDDEN/);
});

test('approval and payment boundaries remain homeowner-only across agent and vendor payloads', () => {
  assert.match(agent, /canApproveEstimates: false/);
  assert.match(agent, /canManageBilling: false/);
  assert.match(homeownerAccess, /approvalAuthority: 'homeowner'/);
  assert.match(homeownerAccess, /paymentAuthority: 'homeowner'/);
  assert.match(vendor, /internalReview: true/);
  assert.doesNotMatch(agent, /router\.(?:post|patch|put)\([^\n]*(?:approve-estimate|confirm-payment|payment-method)/i);
  assert.doesNotMatch(vendor, /router\.(?:post|patch|put)\([^\n]*(?:approve-estimate|confirm-payment|payment-method)/i);
});
