const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AccountAction = require('../models/AccountAction');
const EmailOutbox = require('../models/EmailOutbox');
const User = require('../models/User');
const { decryptToken, encryptToken, hashToken, passwordError } = require('../utils/accountSecurity');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('recovery queues a usable activation for an invited staff member without a requested role', async t => {
  const { requestRecoveryAction } = require('../utils/accountActions');
  const user = new User({ email: 'staff@example.com', role: 'manager', credentialState: 'invited', isActive: false });
  t.mock.method(User, 'findOne', () => ({ select: () => ({ lean: async () => user }) }));
  t.mock.method(AccountAction, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  let action;
  t.mock.method(AccountAction, 'create', async data => {
    action = new AccountAction(data);
    await action.validate();
    return action;
  });
  const queued = t.mock.method(EmailOutbox, 'create', async data => new EmailOutbox(data).validate());
  await requestRecoveryAction({ email: user.email });
  assert.equal(action.requestedPortal, 'crm');
  assert.equal(action.purpose, 'activation');
  const mail = queued.mock.calls[0].arguments[0];
  assert.equal(mail.type, 'account_activation');
  assert.equal(hashToken(decryptToken(mail.payload.encryptedActionToken)), action.tokenHash);
  user.credentialState = 'disabled';
  await requestRecoveryAction({ email: user.email });
  assert.equal(queued.mock.callCount(), 1);
});

test('verified portal users enter immediately without granting unrelated property access', async t => {
  const { completeActivation } = require('../utils/accountActions');
  const membership = t.mock.method(require('../models/PropertyMembership'), 'bulkWrite', async () => {});
  t.mock.method(User, 'exists', async () => false);
  t.mock.method(User, 'findOne', async () => null);
  t.mock.method(User.prototype, 'save', async function () { await this.validate(); return this; });
  let action;
  t.mock.method(AccountAction, 'findOneAndUpdate', async (_filter, update) => Object.assign(action, update.$set));
  for (const [portal, claimState] of [
    ['residential', 'new_request'], ['residential', 'staff_review_required'],
    ['commercial', 'new_request'], ['real_estate_agent', 'new_request']
  ]) {
    action = { email: 'new@example.com', requestedPortal: portal, requestData: { name: 'New Customer', claimState }, save: async () => {} };
    const result = await completeActivation({ token: 'sample', password: 'sample passphrase' });
    assert.equal(result.active, true);
    assert.equal(result.user.isActive, true);
    assert.equal(result.user.role, portal);
    assert.equal(result.user.credentialState, 'active');
    assert.equal(action.status, 'consumed');
  }
  assert.equal(membership.mock.callCount(), 0);
  action = { email: 'new@example.com', requestedPortal: 'crm' };
  await assert.rejects(completeActivation({ token: 'sample', password: 'sample passphrase' }), /Invalid activation portal/);
});

test('portal registration and the user directory have no account approval queue', () => {
  assert.doesNotMatch(read('assets/js/dashboard-script.js'), /approveUserRole|pendingUsersCount/);
  assert.doesNotMatch(read('assets/js/portal-accounts-admin.js'), /pendingApprovals/);
  assert.doesNotMatch(read('assets/js/signup-script.js'), /staff will review/i);
  assert.doesNotMatch(read('pages/activate-account.html'), /pendingCard/);
});

test('account actions store only hashed single-use activation and reset tokens', () => {
  assert.deepEqual(AccountAction.schema.path('purpose').enumValues, ['activation', 'password_reset']);
  assert.equal(AccountAction.schema.path('tokenHash').options.select, false);
  assert.ok(AccountAction.schema.path('expiresAt').options.index.expires === 0);
  for (const type of ['account_activation', 'password_reset', 'account_approved', 'account_security_alert']) assert.ok(EmailOutbox.schema.path('type').enumValues.includes(type));
  const raw = 'private-action-token'; const encrypted = encryptToken(raw);
  assert.notEqual(encrypted, raw); assert.equal(decryptToken(encrypted), raw); assert.notEqual(hashToken(raw), raw);
});

test('new passwords use the shared passphrase policy without invalidating existing hashes', () => {
  assert.match(passwordError('short'), /12/);
  assert.match(passwordError('password1234'), /common/i);
  assert.equal(passwordError('correct horse battery staple'), '');
  assert.equal(User.schema.path('password').options.minlength, 12);
  assert.match(read('assets/js/reset-password.js'), /password\.length < 12/);
  assert.match(read('pages/activate-account.html'), /minlength="12"/);
});

test('existing customer recovery routes to activation and profile claiming provisions ownership', () => {
  const actions = read('backend/utils/accountActions.js');
  assert.match(actions, /exactCustomerMatches/);
  assert.match(actions, /matches\.length === 1 && !matches\[0\]\.portalOwnerUserId/);
  assert.match(actions, /purpose: 'activation'.*requestedPortal: 'residential'/s);
  assert.match(actions, /portalOwnerUserId: user\._id/);
  assert.match(actions, /PropertyMembership\.bulkWrite/);
  assert.match(actions, /claimState === 'verified_profile_claim'/);
});

test('staff login checks password and portal before issuing a session, including previously enrolled staff', async t => {
  const sessions = require('../utils/authSessions');
  const create = t.mock.method(sessions, 'createSession', async () => ({
    csrfToken: 'test', lastActivityAt: new Date(), absoluteExpiresAt: new Date(Date.now() + 60000)
  }));
  const router = require('../routes/auth');
  const login = router.stack.find(layer => layer.route?.path === '/login').route.stack[0].handle;
  const user = { _id: 'staff', role: 'admin', isActive: true, mfa: { enabled: true }, comparePassword: async value => value === 'valid' };
  t.mock.method(User, 'findOne', async () => user);
  const res = { status(code) { this.code = code; return this; }, set() { return this; }, json(body) { this.body = body; } };
  await login({ body: { password: 'wrong' } }, res);
  assert.equal(res.code, 401);
  await login({ body: { password: 'valid', requestedPortal: 'vendor' } }, res);
  assert.equal(res.code, 403);
  assert.equal(create.mock.callCount(), 0);
  for (user.role of ['admin', 'manager', 'account_rep']) {
    await login({ body: { password: 'valid', requestedPortal: 'crm' } }, res);
    assert.equal(res.body.destination, '/pages/admin-dashboard.html');
    assert.equal(res.body.csrfToken, 'test');
  }
  assert.equal(create.mock.callCount(), 3);
});

test('public recovery remains enumeration-safe and queued delivery has retry support', () => {
  const auth = read('backend/routes/auth.js'); const worker = read('backend/utils/intakeEmailWorker.js');
  const forgot = auth.split("router.post('/forgot-password'")[1].split("router.post('/reset-password'")[0];
  assert.match(forgot, /If the address is eligible/);
  assert.doesNotMatch(forgot, /User not found|Email not registered/);
  assert.match(worker, /account_action_inactive/);
  assert.match(worker, /retry_scheduled/);
});
