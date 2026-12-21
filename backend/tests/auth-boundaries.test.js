const test = require('node:test');
const assert = require('node:assert/strict');
const authRequest = require('../middleware/authRequest');
const { resolveSession } = require('../utils/authSessions');
const { passwordError } = require('../utils/accountSecurity');
const { completePasswordReset } = require('../utils/accountActions');
const User = require('../models/User');
const AccountAction = require('../models/AccountAction');
const AuthSession = require('../models/AuthSession');

test('public auth writes require JSON and reject untrusted browser origins', () => {
  function check(origin, json, site) {
    const req = { method: 'POST', protocol: 'https', path: '/signup', is: () => json,
      get: key => ({ origin, host: 'site.example', 'sec-fetch-site': site })[key] };
    let result;
    const res = { set() {}, status(code) { result = code; return this; }, json() {} };
    authRequest(req, res, () => { result = 200; });
    return result;
  }
  assert.equal(check('https://site.example', true), 200);
  assert.equal(check('https://other.example', true), 403);
  assert.equal(check(undefined, true, 'cross-site'), 403);
  assert.equal(check('https://site.example', false), 415);
});

test('new passwords respect the bcrypt byte limit including multibyte text', () => {
  assert.equal(passwordError('abc'.repeat(24)), '');
  assert.match(passwordError('abc'.repeat(25)), /72 bytes/);
  assert.match(passwordError('éa'.repeat(25)), /72 bytes/);
});

test('session resolution rechecks disabled accounts, newer credentials and revocation', async t => {
  const now = Date.now();
  let session = { userId: 'test', createdAt: new Date(now), lastActivityAt: new Date(now),
    absoluteExpiresAt: new Date(now + 60000), deleteOne: async () => {} };
  const user = { role: 'commercial', isActive: true, credentialState: 'active' };
  t.mock.method(AuthSession, 'findOne', async () => session);
  t.mock.method(User, 'findById', async () => ({ ...user }));
  const resolve = cookie => resolveSession({ headers: { cookie } }, { clearCookie() {} }, { touch: false });
  assert.equal(await resolve('hutta.sid=%'), null);
  assert.ok(await resolve('hutta.sid=test'));
  user.credentialState = 'disabled';
  assert.equal(await resolve('hutta.sid=test'), null);
  user.credentialState = 'active';
  user.passwordSetAt = new Date(now + 1);
  assert.equal(await resolve('hutta.sid=test'), null);
  session = null;
  assert.equal(await resolve('hutta.sid=test'), null);
});

test('concurrent reset submissions consume the pending action once', async t => {
  const createdAt = new Date();
  let pending = true;
  t.mock.method(AccountAction, 'findOneAndUpdate', async (filter, update) => {
    assert.equal(filter.status, 'pending');
    assert.equal(filter.purpose, 'password_reset');
    assert.ok(filter.expiresAt.$gt instanceof Date);
    assert.equal(update.$set.status, 'consumed');
    if (!pending) return null;
    pending = false;
    return { createdAt, email: 'user@example.invalid', userId: 'id' };
  });
  t.mock.method(AccountAction, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  const user = { _id: 'id', email: 'user@example.invalid', save: t.mock.fn(async () => {}) };
  t.mock.method(User, 'findOne', async filter => {
    assert.equal(filter.isActive, true);
    return user;
  });
  const reset = () => completePasswordReset({ token: 'sample', password: 'a long example passphrase' });
  const results = await Promise.allSettled([reset(), reset()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.statusCode, 410);
  assert.equal(user.save.mock.callCount(), 1);
  assert.equal(user.$where.email, user.email);
  assert.ok(user.emailVerifiedAt);
});
