const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');

test('public registration creates an active session without an email claim or admin approval', async t => {
  t.mock.method(require('../utils/featureFlags'), 'agentPortalEnabled', () => true);
  const sessions = t.mock.method(require('../utils/authSessions'), 'createSession', async () => ({
    csrfToken: 'test', lastActivityAt: new Date(), absoluteExpiresAt: new Date(Date.now() + 60000)
  }));
  const router = require('../routes/auth');
  const handle = path => router.stack.find(layer => layer.route?.path === path).route.stack[0].handle;
  t.mock.method(User, 'exists', async ({ email }) => email === 'existing@example.com');
  t.mock.method(User, 'create', async data => {
    const user = new User(data);
    await user.validate();
    return user;
  });
  const Vendor = require('../models/Vendor');
  t.mock.method(Vendor, 'create', async data => new Vendor(data));
  const membership = t.mock.method(require('../models/VendorPortalMembership'), 'create', async () => {});
  const res = { status(code) { this.code = code; return this; }, set() { return this; }, json(body) { this.body = body; } };
  const details = { email: 'new@example.com', name: 'New Customer', password: 'sample passphrase' };
  for (const role of ['residential', 'commercial', 'real_estate_agent', 'vendor']) {
    const req = { body: { ...details, requestedPortal: role, requestedRole: role } };
    if (role === 'vendor') Object.assign(req.body, {
      companyName: 'Example', contactName: 'New Owner', phone: '6025550100', entityType: 'LLC', tradeClassifications: ['Plumbing']
    });
    await handle(role === 'vendor' ? '/vendor-signup' : '/signup')(req, res);
    assert.equal(res.code, 201);
    assert.equal(req.authUser.role, role);
    assert.equal(req.authUser.isActive, true);
    assert.equal(req.authUser.credentialState, 'active');
    assert.equal(req.authUser.emailVerifiedAt, undefined);
    assert.ok(req.authUser.passwordSetAt);
    assert.equal(res.body.destination, '/pages/' + (role === 'real_estate_agent' ? 'agent' : role) + '-portal.html');
  }
  assert.equal(membership.mock.callCount(), 1);
  for (const [overrides, status] of [[{ password: '' }, 400], [{ email: 'existing@example.com' }, 409], [{ requestedPortal: 'admin', requestedRole: 'admin' }, 400]]) {
    await handle('/signup')({ body: { ...details, requestedRole: 'commercial', requestedPortal: 'commercial', ...overrides } }, res);
    assert.equal(res.code, status);
  }
  assert.equal(sessions.mock.callCount(), 4);
});
