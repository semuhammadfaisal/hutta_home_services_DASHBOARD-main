const crypto = require('crypto');
const MfaChallenge = require('../models/MfaChallenge');
const { decryptToken, encryptToken, generateToken, hashToken } = require('./accountSecurity');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buffer) {
  let bits = ''; for (const byte of buffer) bits += byte.toString(2).padStart(8, '0');
  let result = ''; for (let i = 0; i < bits.length; i += 5) result += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return result;
}
function base32Decode(value) {
  let bits = ''; for (const char of String(value).replace(/=+$/g, '').toUpperCase()) { const index = ALPHABET.indexOf(char); if (index < 0) throw new Error('Invalid MFA secret'); bits += index.toString(2).padStart(5, '0'); }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(bytes);
}
function totp(secret, now = Date.now()) {
  const counter = Math.floor(now / 30000); const input = Buffer.alloc(8); input.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(input).digest(); const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
function verifyTotp(secret, code, now = Date.now()) {
  const normalized = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(normalized)) return false;
  return [-30000, 0, 30000].some(delta => { const expected = Buffer.from(totp(secret, now + delta)); const actual = Buffer.from(normalized); return expected.length === actual.length && crypto.timingSafeEqual(expected, actual); });
}
async function createChallenge(user) {
  await MfaChallenge.deleteMany({ userId: user._id });
  const raw = generateToken(); const setupRequired = !user.mfa?.enabled; const secret = setupRequired ? base32Encode(crypto.randomBytes(20)) : '';
  await MfaChallenge.create({ tokenHash: hashToken(raw), userId: user._id, purpose: setupRequired ? 'enrollment' : 'login', pendingSecretEncrypted: secret ? encryptToken(secret) : undefined, expiresAt: new Date(Date.now() + 10 * 60 * 1000) });
  return { challengeToken: raw, setupRequired, secret, otpauthUri: secret ? `otpauth://totp/SMPLfix:${encodeURIComponent(user.email)}?secret=${secret}&issuer=SMPLfix&digits=6&period=30` : undefined };
}
async function consumeChallenge(token, code, recoveryCode) {
  const challenge = await MfaChallenge.findOne({ tokenHash: hashToken(token), consumedAt: { $exists: false }, expiresAt: { $gt: new Date() } }).select('+tokenHash +pendingSecretEncrypted');
  if (!challenge || challenge.attempts >= 5) throw Object.assign(new Error('MFA challenge is invalid or expired'), { statusCode: 410 });
  const User = require('../models/User'); const user = await User.findById(challenge.userId).select('+mfa.secretEncrypted +mfa.recoveryCodeHashes');
  if (!user?.isActive) throw Object.assign(new Error('MFA challenge is invalid or expired'), { statusCode: 410 });
  let valid = false; let enrolled = false; let recoveryCodes = [];
  if (challenge.purpose === 'enrollment') {
    const secret = decryptToken(challenge.pendingSecretEncrypted); valid = verifyTotp(secret, code);
    if (valid) { recoveryCodes = Array.from({ length: 8 }, () => crypto.randomBytes(6).toString('hex')); user.mfa = { enabled: true, secretEncrypted: encryptToken(secret), recoveryCodeHashes: recoveryCodes.map(hashToken), enrolledAt: new Date() }; enrolled = true; }
  } else if (recoveryCode) {
    const digest = hashToken(String(recoveryCode).trim().toLowerCase()); const index = (user.mfa?.recoveryCodeHashes || []).findIndex(item => item === digest); valid = index >= 0; if (valid) user.mfa.recoveryCodeHashes.splice(index, 1);
  } else if (user.mfa?.secretEncrypted) valid = verifyTotp(decryptToken(user.mfa.secretEncrypted), code);
  if (!valid) { challenge.attempts += 1; await challenge.save(); throw Object.assign(new Error('The verification code is incorrect'), { statusCode: 400 }); }
  await user.save(); challenge.consumedAt = new Date(); challenge.tokenHash = hashToken(generateToken()); await challenge.save();
  return { user, enrolled, recoveryCodes };
}

module.exports = { createChallenge, consumeChallenge, totp, verifyTotp };
