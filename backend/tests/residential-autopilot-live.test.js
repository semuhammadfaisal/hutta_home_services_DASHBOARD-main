const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Autopilot services store independent scheduling, instructions, budget, and lifecycle state', () => {
  const model = read('backend/models/ResidentialPropertyProfile.js');
  for (const field of ['leadDays', 'preferredWeekdays', 'preferredTimeWindow', 'instructions', 'autoApprovalLimit', 'pausedUntil', 'lastRequestedAt', 'lastRequestOrderId', 'lastCompletedAt', 'lastCompletedCost', 'consentedName']) assert.match(model, new RegExp(field));
  assert.match(model, /autoApprovalLimit[^\n]*max: 10000/);
  assert.match(model, /preferredWeekdays[^\n]*monday/);
});

test('eligible Autopilot estimates are approved only within the consented service limit', () => {
  const quotes = read('backend/routes/outgoingQuotes.js');
  assert.match(quotes, /async function approvedAutopilotService/);
  assert.match(quotes, /'autopilot\.autoApprovalEnabled': true/);
  assert.match(quotes, /Number\(quote\.customerTotal\) > limit/);
  assert.match(quotes, /profile\.autopilot\.consentedName/);
  assert.match(quotes, /action: 'autopilot_approved'/);
  assert.match(quotes, /workflowTarget = 'customer_approved'/);
  assert.match(quotes, /Autopilot estimate approved/);
});

test('customer Autopilot API exposes live status and safe request-now and skip actions', () => {
  const route = read('backend/routes/residentialFeatures.js');
  const api = read('assets/js/api-service.js');
  assert.match(route, /function autopilotServiceStatus/);
  assert.match(route, /request: order \?/);
  assert.match(route, /router\.post\('\/properties\/:propertyId\/autopilot\/services\/:serviceKey\/request-now'/);
  assert.match(route, /scopedProperty\(req, res, 'requestService'\)/);
  assert.match(route, /router\.post\('\/properties\/:propertyId\/autopilot\/services\/:serviceKey\/skip'/);
  assert.match(route, /activeAutopilotOrder/);
  assert.match(api, /requestResidentialAutopilotService/);
  assert.match(api, /skipResidentialAutopilotService/);
});

test('automatic scheduler is idempotent, lead-time aware, completion based, and server managed', () => {
  const scheduler = read('backend/run-residential-autopilot-scheduler.js');
  const engine = read('backend/utils/residentialAutopilot.js');
  const server = read('backend/server.js');
  assert.match(scheduler, /service\.leadDays \|\| 30/);
  assert.match(scheduler, /reconcileCompletedService/);
  assert.match(engine, /activeAutopilotOrder/);
  assert.match(engine, /requestReference/);
  assert.match(engine, /service\.nextDueAt = addMonths\(completedAt/);
  assert.match(engine, /Autopilot request created/);
  assert.match(server, /RESIDENTIAL_AUTOPILOT_SCHEDULER_ENABLED/);
  assert.match(server, /residentialAutopilotWorker\.start\(\)/);
});

test('Autopilot portal provides an attention queue, service controls, and guarded live refresh', () => {
  const html = read('pages/residential-portal.html');
  const client = read('assets/js/residential-features.js');
  const css = read('assets/css/residential-portal.css');
  for (const id of ['autopilotAttentionTitle', 'autopilotAttentionList', 'autopilotLiveStatus']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(client, /renderAutopilotAttention/);
  assert.match(client, /data-autopilot-request-now/);
  assert.match(client, /data-autopilot-skip/);
  assert.match(client, /data-service-lead/);
  assert.match(client, /data-service-limit/);
  assert.match(client, /featureState\.autopilotDirty/);
  assert.match(client, /setInterval\(refreshAutopilotLiveState, 30000\)/);
  assert.match(css, /\.autopilot-attention-panel/);
  assert.match(css, /\.autopilot-service-snapshot/);
  assert.match(css, /\.autopilot-service-fields/);
});

test('Autopilot worker prevents overlapping ticks and can be stopped', async () => {
  const { createResidentialAutopilotWorker } = require('../utils/residentialAutopilotWorker');
  let resolveRun;
  let calls = 0;
  const worker = createResidentialAutopilotWorker({ run: () => { calls += 1; return new Promise(resolve => { resolveRun = resolve; }); } });
  const first = worker.tick();
  await worker.tick();
  assert.equal(calls, 1);
  resolveRun({ created: 1 });
  assert.deepEqual(await first, { created: 1 });
  worker.stop();
});
