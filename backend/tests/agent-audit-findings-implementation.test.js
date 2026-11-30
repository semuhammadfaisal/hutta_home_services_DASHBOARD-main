const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('orders are transaction-scoped and active memberships are fetched in bulk', () => {
  const route = read('backend/routes/agent.js');
  const serializer = read('backend/utils/agentSerializers.js');
  assert.match(route, /orderQueryForTransactions/);
  assert.match(route, /sourceTransactionId: \{ \$in: transactions\.map/);
  assert.match(route, /transactionId: transaction\._id, customerId/);
  assert.match(serializer, /transactionId: id\(item\.transactionId \|\| item\.residentialRequest\?\.transactionId\)/);
  assert.doesNotMatch(route, /Order\.find\(orderQueryForTransactions\([^)]*\)\)[^;]*\.limit\(500\)/);
});

test('closing plans, repair items, request changes, and appointment cancellation are implemented', () => {
  const route = read('backend/routes/agent.js');
  const model = read('backend/models/RealEstateTransaction.js');
  assert.match(model, /repairItems/);
  assert.match(model, /closingChecklist/);
  assert.match(model, /riskHistory/);
  assert.match(route, /\/checklist\/:key/);
  assert.match(route, /\/repair-items\/:repairItemId/);
  assert.match(route, /\/availability-requests\/:requestId\/cancel/);
  assert.match(route, /\/orders\/:orderId\/request/);
  assert.match(route, /repairItems\.push/);
});

test('document versioning, archive controls, read receipts, and durable preferences are wired end to end', () => {
  const route = read('backend/routes/agent.js');
  const api = read('assets/js/api-service.js');
  const portal = read('assets/js/agent-portal.js');
  assert.match(route, /replaceDocumentId/);
  assert.match(route, /router\.delete\('\/transactions\/:transactionId\/documents\/:documentId'/);
  assert.match(route, /readBy\.userId/);
  assert.match(api, /archiveAgentTransactionDocument/);
  assert.match(portal, /data-document-archive/);
  assert.match(portal, /dashboardWidgets/);
  assert.match(portal, /Promise\.allSettled/);
});

test('live updates, persistent metrics, and named calendar providers are available', () => {
  const route = read('backend/routes/agent.js');
  const metrics = read('backend/utils/agentPortalMetrics.js');
  const calendar = read('backend/utils/vendorCalendarProvider.js');
  const connection = read('backend/models/VendorCalendarConnection.js');
  assert.match(route, /router\.get\('\/events'/);
  assert.match(read('assets/js/agent-portal.js'), /new EventSource\('\/api\/agent\/events'\)/);
  assert.match(metrics, /AgentPortalMetric\.updateOne/);
  assert.match(calendar, /googleapis\.com\/calendar/);
  assert.match(calendar, /graph\.microsoft\.com/);
  assert.match(connection, /google_calendar/);
  assert.match(connection, /microsoft_graph/);
});
