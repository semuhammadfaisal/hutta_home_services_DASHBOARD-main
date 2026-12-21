const test = require('node:test');
const assert = require('node:assert/strict');
const AccountAction = require('../models/AccountAction');
const User = require('../models/User');

test('commercial password setup saves an active account and issues a portal session', async t => {
  t.mock.method(require('../utils/authSessions'), 'createSession', async () => ({
    csrfToken: 'test', lastActivityAt: new Date(), absoluteExpiresAt: new Date(Date.now() + 60000)
  }));
  const router = require('../routes/auth');
  const complete = router.stack.find(layer => layer.route?.path === '/activation/complete').route.stack[0].handle;
  const action = { email: 'new@example.com', requestedPortal: 'commercial', requestData: { name: 'New Customer' }, save: async () => {} };
  t.mock.method(AccountAction, 'findOneAndUpdate', async (_filter, update) => Object.assign(action, update.$set));
  t.mock.method(User, 'exists', async () => false);
  t.mock.method(User, 'findOne', async () => null);
  let saved;
  t.mock.method(User.prototype, 'save', async function () {
    await this.validate();
    saved = { active: this.isActive, role: this.role, state: this.credentialState };
    return this;
  });
  const req = { body: { token: 'sample', password: 'sample passphrase' } };
  const res = { status(code) { this.code = code; return this; }, set() { return this; }, json(body) { this.body = body; } };
  await complete(req, res);
  assert.deepEqual(saved, { active: true, role: 'commercial', state: 'active' });
  assert.equal(action.status, 'consumed');
  assert.equal(res.code, 201);
  assert.equal(res.body.destination, '/pages/commercial-portal.html');
  assert.equal(res.body.csrfToken, 'test');
});
