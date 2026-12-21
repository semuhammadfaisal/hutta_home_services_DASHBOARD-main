const crypto = require('crypto');

const COMMON_PASSWORDS = new Set([
  '123456789012', 'password1234', 'password123!', 'qwerty123456', 'letmein123456',
  'welcome12345', 'admin1234567', 'iloveyou1234', 'smplfix12345'
]);

function passwordError(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return 'Password must be between 12 and 128 characters';
  if (Buffer.byteLength(password, 'utf8') > 72) return 'Password must fit within 72 bytes. Try a shorter passphrase.';
  if (COMMON_PASSWORDS.has(password.toLowerCase()) || /^(.)\1{11,}$/.test(password)) return 'Choose a less common password or passphrase';
  return '';
}

function generateToken() { return crypto.randomBytes(32).toString('base64url'); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token || '')).digest('hex'); }
function hashIp(ip) { return crypto.createHash('sha256').update(String(ip || '')).digest('hex'); }

function encryptionKey() {
  const secret = String(process.env.ACCOUNT_ACTION_SECRET || process.env.QUOTE_TOKEN_ENCRYPTION_SECRET || process.env.TAX_ID_ENCRYPTION_KEY || process.env.HUTTAS_WEBHOOK_SECRET || '');
  if (secret.length < 32) {
    if (process.env.NODE_ENV === 'production') throw new Error('ACCOUNT_ACTION_SECRET must contain at least 32 characters');
    return crypto.createHash('sha256').update('smplfix-development-account-action-secret').digest();
  }
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
}

function decryptToken(value) {
  const [iv, tag, ciphertext] = String(value || '').split('.');
  if (!iv || !tag || !ciphertext) throw new Error('Invalid encrypted account token');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}

module.exports = { decryptToken, encryptToken, generateToken, hashIp, hashToken, passwordError };
