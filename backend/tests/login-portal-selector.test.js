const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('the shared sign-in form uses the authenticated destination and no portal selector', () => {
  const html = read('pages/login.html');
  const script = read('assets/js/login-script.js');
  assert.doesNotMatch(html, /portalType|portalDescription|securityRoutingNote/);
  assert.match(html, /autocomplete="username"/);
  assert.match(html, /autocomplete="current-password"/);
  assert.doesNotMatch(script, /smplfixPortalPreference|requestedPortal|localStorage/);
  assert.match(script, /response\.destination/);
  assert.match(script, /location\.replace\(destination/);
});

test('a stale return path cannot select a different workspace', () => {
  const { destinationForRole } = require('../middleware/auth');
  for (const [role, destination] of Object.entries({
    residential: 'residential-portal', commercial: 'commercial-portal', real_estate_agent: 'agent-portal',
    vendor: 'vendor-portal', admin: 'admin-dashboard', manager: 'admin-dashboard', account_rep: 'admin-dashboard'
  })) {
    assert.equal(destinationForRole(role, '/pages/vendor-portal.html'), '/pages/' + destination + '.html');
  }
});

test('remember me only changes browser persistence and preserves session expiry', async t => {
  const sessions = require('../utils/authSessions');
  t.mock.method(require('../models/AuthSession'), 'create', async data => data);
  for (const rememberMe of [false, true]) {
    let options;
    const session = await sessions.createSession({ _id: 'test' }, {
      cookie(name, value, config) { options = config; }
    }, { rememberMe });
    assert.equal(options.httpOnly, true);
    assert.equal(options.maxAge, rememberMe ? sessions.IDLE_TIMEOUT_MS : undefined);
    assert.equal(session.absoluteExpiresAt - session.createdAt, sessions.ABSOLUTE_TIMEOUT_MS);
  }
});
