const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AccountAction = require('../models/AccountAction');
const EmailOutbox = require('../models/EmailOutbox');
const User = require('../models/User');
const { decryptToken, encryptToken, hashToken, passwordError } = require('../utils/accountSecurity');
const { totp, verifyTotp } = require('../utils/staffMfa');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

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

test('staff login is gated by TOTP MFA before an authenticated session is created', () => {
  const auth = read('backend/routes/auth.js');
  const login = auth.split("router.post('/login'")[1].split("router.post('/mfa/verify'")[0];
  assert.ok(login.indexOf('createChallenge(user)') < login.indexOf('createSession(user, res)'));
  assert.match(auth, /consumeChallenge/);
  const secret = 'JBSWY3DPEHPK3PXP'; const code = totp(secret, 1_700_000_000_000);
  assert.equal(verifyTotp(secret, code, 1_700_000_000_000), true);
  assert.equal(verifyTotp(secret, '000000', 1_700_000_000_000), false);
});

test('public recovery remains enumeration-safe and queued delivery has retry support', () => {
  const auth = read('backend/routes/auth.js'); const worker = read('backend/utils/intakeEmailWorker.js');
  const forgot = auth.split("router.post('/forgot-password'")[1].split("router.post('/reset-password'")[0];
  assert.match(forgot, /If the address is eligible/);
  assert.doesNotMatch(forgot, /User not found|Email not registered/);
  assert.match(worker, /account_action_inactive/);
  assert.match(worker, /retry_scheduled/);
});
