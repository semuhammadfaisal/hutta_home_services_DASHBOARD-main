const crypto = require('crypto');
const AuthSession = require('../models/AuthSession');
const User = require('../models/User');

const COOKIE_NAME = 'hutta.sid';
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;
const SESSION_CACHE_TTL_MS = 30 * 1000;

// High-performance in-memory cache for resolved sessions
// Prevents database query storm when frontend sends parallel requests on page loads
const sessionMemoryCache = new Map();

function getCachedSession(tHash) {
  const cached = sessionMemoryCache.get(tHash);
  if (!cached) return null;
  if (Date.now() > cached.cachedExpiresAt) {
    sessionMemoryCache.delete(tHash);
    return null;
  }
  return cached;
}

function setCachedSession(tHash, session, user) {
  if (sessionMemoryCache.size >= 5000) {
    const iter = sessionMemoryCache.keys();
    for (let i = 0; i < 500; i++) {
      const next = iter.next();
      if (next.done) break;
      sessionMemoryCache.delete(next.value);
    }
  }
  sessionMemoryCache.set(tHash, {
    session,
    user,
    cachedExpiresAt: Date.now() + SESSION_CACHE_TTL_MS
  });
}

function clearSessionCache(tHash) {
  if (tHash) sessionMemoryCache.delete(tHash);
}

function clearUserSessionCache(userId) {
  if (!userId) return;
  const uidStr = String(userId);
  for (const [tHash, entry] of sessionMemoryCache.entries()) {
    if (String(entry.session?.userId) === uidStr || String(entry.user?._id) === uidStr) {
      sessionMemoryCache.delete(tHash);
    }
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(header = '') {
  return header.split(';').reduce((cookies, part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return cookies;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value);
    return cookies;
  }, {});
}

function cookieOptions(maxAge = IDLE_TIMEOUT_MS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge
  };
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { ...cookieOptions(0), maxAge: undefined });
}

function effectiveExpiry(session) {
  const idleExpiry = new Date(session.lastActivityAt).getTime() + IDLE_TIMEOUT_MS;
  return new Date(Math.min(idleExpiry, new Date(session.absoluteExpiresAt).getTime()));
}

function isSessionExpired(session, now = Date.now()) {
  return (
    now - new Date(session.lastActivityAt).getTime() >= IDLE_TIMEOUT_MS ||
    now >= new Date(session.absoluteExpiresAt).getTime()
  );
}

async function createSession(user, res) {
  const now = new Date();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tHash = hashToken(rawToken);
  const absoluteExpiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_MS);
  const expiresAt = new Date(now.getTime() + IDLE_TIMEOUT_MS);
  const session = await AuthSession.create({
    tokenHash: tHash,
    userId: user._id,
    csrfToken: crypto.randomBytes(32).toString('base64url'),
    createdAt: now,
    lastActivityAt: now,
    absoluteExpiresAt,
    expiresAt
  });
  setCachedSession(tHash, session, user);
  res.cookie(COOKIE_NAME, rawToken, cookieOptions(IDLE_TIMEOUT_MS));
  return session;
}

async function resolveSession(req, res, { touch = true } = {}) {
  const rawToken = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!rawToken) return null;

  const tHash = hashToken(rawToken);
  const now = Date.now();

  const cached = getCachedSession(tHash);
  if (cached) {
    if (isSessionExpired(cached.session, now)) {
      clearSessionCache(tHash);
      await AuthSession.deleteOne({ tokenHash: tHash }).catch(() => {});
      clearSessionCookie(res);
      return null;
    }

    if (!cached.user || !cached.user.isActive || !['admin', 'manager', 'account_rep', 'residential', 'real_estate_agent', 'commercial', 'vendor'].includes(cached.user.role)) {
      clearSessionCache(tHash);
      await AuthSession.deleteOne({ tokenHash: tHash }).catch(() => {});
      clearSessionCookie(res);
      return null;
    }

    if (touch && now - new Date(cached.session.lastActivityAt).getTime() >= TOUCH_INTERVAL_MS) {
      cached.session.lastActivityAt = new Date(now);
      cached.session.expiresAt = effectiveExpiry(cached.session);
      await cached.session.save().catch(() => {});
    }

    const remaining = Math.max(0, Math.min(
      IDLE_TIMEOUT_MS,
      new Date(cached.session.absoluteExpiresAt).getTime() - now
    ));
    if (touch) res.cookie(COOKIE_NAME, rawToken, cookieOptions(remaining));

    return { session: cached.session, user: cached.user };
  }

  const session = await AuthSession.findOne({ tokenHash: tHash });
  if (!session) return null;

  if (isSessionExpired(session, now)) {
    clearSessionCache(tHash);
    await session.deleteOne();
    clearSessionCookie(res);
    return null;
  }

  const user = await User.findById(session.userId);
  if (!user || !user.isActive || !['admin', 'manager', 'account_rep', 'residential', 'real_estate_agent', 'commercial', 'vendor'].includes(user.role)) {
    clearSessionCache(tHash);
    await session.deleteOne();
    clearSessionCookie(res);
    return null;
  }

  if (touch && now - new Date(session.lastActivityAt).getTime() >= TOUCH_INTERVAL_MS) {
    session.lastActivityAt = new Date(now);
    session.expiresAt = effectiveExpiry(session);
    await session.save();
  }

  const remaining = Math.max(0, Math.min(
    IDLE_TIMEOUT_MS,
    new Date(session.absoluteExpiresAt).getTime() - now
  ));
  if (touch) res.cookie(COOKIE_NAME, rawToken, cookieOptions(remaining));

  setCachedSession(tHash, session, user);

  return { session, user };
}

async function revokeSession(session) {
  if (session) {
    if (session.tokenHash) clearSessionCache(session.tokenHash);
    await AuthSession.deleteOne({ _id: session._id });
  }
}

async function revokeUserSessions(userId) {
  if (userId) {
    clearUserSessionCache(userId);
    await AuthSession.deleteMany({ userId });
  }
}

module.exports = {
  ABSOLUTE_TIMEOUT_MS,
  COOKIE_NAME,
  IDLE_TIMEOUT_MS,
  clearSessionCache,
  clearSessionCookie,
  clearUserSessionCache,
  createSession,
  effectiveExpiry,
  isSessionExpired,
  resolveSession,
  revokeSession,
  revokeUserSessions
};
