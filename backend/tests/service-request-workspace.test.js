const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PORTAL_SOURCES, ISOLATED_INTAKE_SOURCES, REQUEST_INBOX_SOURCES, workspaceFilter } = require('../utils/serviceRequestWorkspace');
const read = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
test('Service Requests is an inbound inbox and accepted work enters Workflow Center', () => {
  assert.deepEqual(workspaceFilter({ query: { workspace: 'service-requests' } }), {
    $and: [
      { source: { $in: REQUEST_INBOX_SOURCES } },
      { workflowStatus: 'request_received' }
    ]
  });
  const workflow = {
    $and: [
      { source: { $nin: ISOLATED_INTAKE_SOURCES } },
      { $or: [
        { source: { $nin: REQUEST_INBOX_SOURCES } },
        { workflowStatus: { $ne: 'request_received' } }
      ] }
    ]
  };
  assert.deepEqual(workspaceFilter({ query: {} }), workflow);
  assert.deepEqual(workspaceFilter({ query: { workspace: 'admin' } }), workflow);
  for (const source of ['residential_portal', 'agent_fulfillment', 'commercial_portal']) assert.ok(PORTAL_SOURCES.includes(source));
  assert.ok(ISOLATED_INTAKE_SOURCES.includes('agent_portal'));
  assert.ok(!PORTAL_SOURCES.includes('agent_portal'));
  assert.ok(REQUEST_INBOX_SOURCES.includes('website'));
});
test('every lifecycle list scopes canonical orders at the server before looking up children', () => {
  for (const file of ['incomingQuotes', 'outgoingQuotes', 'scheduling', 'closeout']) assert.match(read(`backend/routes/${file}.js`), /workspaceFilter\(_req\)/);
  const overview = read('backend/routes/workflowCenter.js');
  assert.match(overview, /baseWorkflowCondition = \{ \.\.\.workspace/);
  assert.match(overview, /\$match: \{ \.\.\.workspace/);
  assert.match(overview, /loadRecentActivity\(activityLimit, workspaceOrderIds\)/);
  assert.match(overview, /where\(childFilter\).distinct\('orderId'\)/);
  assert.match(overview, /router.get\('\/requests', allowedRoles/);
});
test('Service Requests renders an acceptance inbox while Workflow Center renders the operational board', () => {
  const html = read('pages/admin-dashboard.html'); const hub = read('assets/js/workflow-hub.js'); const api = read('assets/js/api-service.js');
  assert.match(html, /id="serviceRequestsNav"/);
  assert.match(html, /#service-requests\/overview/);
  assert.match(hub, /serviceRequestInbox/);
  assert.match(hub, /Accept Request/);
  assert.match(hub, /BOARD_COLUMNS/);
  assert.match(hub, /Closeout & Invoice/);
  assert.match(hub, /window\.ServiceRequestsActive \? 'serviceRequestsNav' : 'workflowCenterNav'/);
  assert.doesNotMatch(hub, /agent-requests/);
  assert.match(hub, /stopImmediatePropagation/);
  for (const section of ['incoming-quotes', 'outgoing-quotes', 'customer-approvals', 'scheduling', 'closeout']) assert.ok(hub.includes(section));
  assert.match(api, /query.has\('workspace'\)/);
  assert.match(api, /query.set\('workspace', params.workspace/);
  assert.match(api, /acceptServiceRequest/);
  assert.match(api, /Cannot POST\\s\+\\\/api\\\/workflow-center\\\/requests/);
  assert.match(api, /return this\.startIncomingQuotes\(orderId\)/);
  assert.match(api, /moveWorkflowOrder/);
  assert.match(html, /id="orderWorkflowStageSelect"/);
  assert.match(read('backend/routes/workflowCenter.js'), /router\.post\('\/requests\/:orderId\/accept'/);
  assert.match(read('backend/routes/workflowCenter.js'), /router\.post\('\/orders\/:orderId\/move'/);
});

test('service-request acceptance and journeys stay inside their requested workspace', () => {
  const route = read('backend/routes/workflowCenter.js');
  assert.match(route, /session\.withTransaction/);
  assert.match(route, /Order\.findOneAndUpdate\([\s\S]*?_id: req\.params\.orderId, \.\.\.inbox, workflowStatus: 'request_received'/);
  assert.match(route, /workflowStatus: 'quote_collection', status: 'in-progress'/);
  assert.match(route, /already accepted or is no longer available/);
  assert.doesNotMatch(route, /Order\.findOne\(\{ _id: req\.params\.orderId, workflowStatus: 'request_received' \}\)/);
  assert.match(route, /Order\.findOne\(\{ _id: req\.params\.orderId, \.\.\.workspaceFilter\(req\) \}\)/);
});

test('portal notification links, feedback counters and late responses remain isolated', () => {
  for (const file of ['residential', 'commercial']) {
    const route = read(`backend/routes/${file}.js`);
    assert.doesNotMatch(route, /actionUrl:\s*'#workflow-center'/);
    assert.match(route, /#service-requests\/overview/);
  }
  assert.match(read('backend/routes/agent.js'), /actionUrl: '#agent-requests'/);
  assert.match(read('backend/routes/workflowCenter.js'), /Order.find\(\{ \.\.\.workspace, workflowStatus: 'awaiting_customer_closeout'/);
  const hub = read('assets/js/workflow-hub.js');
  assert.match(hub, /requestId !== state.overviewRequestId/);
  assert.match(hub, /getWorkflowOverview\(\{ workspace,/);
  assert.match(hub, /badge && workspace === 'workflow-center'/);
});
