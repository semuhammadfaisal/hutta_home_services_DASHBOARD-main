const mongoose = require('mongoose');
const SecurityAuditEvent = require('../models/SecurityAuditEvent');

const clean = (value, max = 500) => String(value || '').trim().slice(0, max);

function requestIp(req) {
  return clean(req.get?.('x-forwarded-for')?.split(',')[0] || req.ip || req.socket?.remoteAddress, 80);
}

async function recordPortalAudit(req, action, details = {}) {
  if (mongoose.connection.readyState !== 1) return null;
  const metadata = details.metadata && typeof details.metadata === 'object' ? details.metadata : {};
  return SecurityAuditEvent.create({
    action: clean(action, 120),
    userId: req.user?.userId,
    userEmail: clean(req.user?.email, 254),
    entityType: clean(details.entityType, 80),
    entityId: clean(details.entityId, 160),
    ipAddress: requestIp(req),
    userAgent: clean(req.get?.('user-agent'), 500),
    metadata
  }).catch(() => null);
}

module.exports = { recordPortalAudit };
