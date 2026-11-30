const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const model = read('backend/models/RealEstateTransaction.js');
const agentRoute = read('backend/routes/agent.js');
const homeownerRoute = read('backend/routes/agentClientInvitations.js');
const api = read('assets/js/api-service.js');
const portal = read('assets/js/agent-portal.js');
const residential = read('assets/js/residential-features.js');
const report = read('backend/utils/agentTransactionPackage.js');

test('inspection repair list supports manual findings, editing, deletion, priority, deadlines, and service linking', () => {
  assert.match(model, /priority: \{ type: String, enum: \['low', 'medium', 'high', 'critical'\]/);
  assert.match(agentRoute, /router\.post\('\/transactions\/:transactionId\/repair-items'/);
  assert.match(agentRoute, /router\.delete\('\/transactions\/:transactionId\/repair-items\/:repairItemId'/);
  assert.match(api, /createAgentRepairItem/);
  assert.match(api, /deleteAgentRepairItem/);
  assert.match(portal, /data-repair-request/);
  assert.match(portal, /pendingRepairItemId.*created\.order\?\.id/s);
});

test('closing readiness supports custom dated checklist items and risk acknowledgement history', () => {
  assert.match(model, /const checklistItemSchema[\s\S]*dueAt: Date/);
  assert.match(agentRoute, /repair deadline\(s\) overdue/);
  assert.match(agentRoute, /checklist deadline\(s\) overdue/);
  assert.match(agentRoute, /router\.post\('\/transactions\/:transactionId\/risks\/acknowledge'/);
  assert.match(portal, /data-add-checklist/);
  assert.match(portal, /data-risk-acknowledge/);
  assert.match(portal, /Risk history/);
});

test('communication remains transaction scoped, logged, readable, and homeowner notified', () => {
  assert.match(agentRoute, /router\.get\('\/orders\/:orderId\/messages'/);
  assert.match(agentRoute, /readBy\.userId/);
  assert.match(agentRoute, /router\.post\('\/orders\/:orderId\/messages'/);
  assert.match(agentRoute, /Message from your real estate agent/);
  assert.match(portal, /data-workspace-message-form/);
});

test('appointments expose confirmed visits, pending requests, calendar export, reschedule, and cancellation', () => {
  assert.match(agentRoute, /appointmentRequests/);
  assert.match(agentRoute, /appointments/);
  assert.match(portal, /Appointments and calendar/);
  assert.match(portal, /data-calendar-start/);
  assert.match(portal, /data-appointment-request-cancel/);
  assert.match(portal, /data-order-action="reschedule"/);
});

test('homeowner-controlled access extensions require a homeowner decision and update membership boundaries', () => {
  assert.match(model, /accessExtensionRequests/);
  assert.match(agentRoute, /router\.post\('\/transactions\/:transactionId\/access-extension-requests'/);
  assert.match(homeownerRoute, /extension-requests\/:requestId\/decision/);
  assert.match(homeownerRoute, /'permissions\.manageProperty': true/);
  assert.match(homeownerRoute, /PropertyMembership\.updateOne[\s\S]*endsAt: request\.requestedEndsAt/);
  assert.match(portal, /Homeowner-controlled access/);
  assert.match(residential, /Approve extension/);
  assert.match(residential, /Decline/);
});

test('transaction summary report includes readiness, risks, repairs, appointments, and privacy boundaries', () => {
  for (const heading of ['Closing readiness and risk', 'Inspection repair list', 'Appointments', 'Privacy boundary']) assert.match(report, new RegExp(heading));
  assert.match(agentRoute, /closing: \{ readiness: closingPlan\.readiness, risk: closingPlan\.risk, checklist: closingPlan\.checklist, repairItems: closingPlan\.repairItems, appointments \}/);
  assert.match(portal, /Current transaction summary ready/);
  assert.match(portal, /Current summary PDF/);
  assert.match(report, /Payment credentials.*internal notes.*profit.*margin/);
});
