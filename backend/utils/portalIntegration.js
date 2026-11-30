const crypto = require('crypto');
const PortalSyncEvent = require('../models/PortalSyncEvent');

const PORTALS = new Set(['crm', 'agent', 'residential', 'vendor']);
const FORBIDDEN = /(password|token|secret|card|bank|routing|paymentmethod|providerreference|vendorcost|processingfee|profit|margin|markup|internalnote|taxid|ssn)/i;

function safePayload(value, path = 'payload') {
  if (Array.isArray(value)) return value.slice(0, 100).map((item, index) => safePayload(item, `${path}[${index}]`));
  if (value instanceof Date) return value;
  if (!value || typeof value !== 'object') return typeof value === 'string' ? value.slice(0, 2000) : value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN.test(key)) throw new Error(`Private integration field blocked at ${path}.${key}`);
    if (item !== undefined) output[key] = safePayload(item, `${path}.${key}`);
  }
  return output;
}

async function publishPortalEvent(input) {
  const targets = [...new Set((input.targetPortals || []).filter(portal => PORTALS.has(portal)))];
  const event = {
    eventId: input.eventId || crypto.randomUUID(), dedupeKey: input.dedupeKey,
    eventType: String(input.eventType || '').slice(0, 100), sourcePortal: input.sourcePortal,
    targetPortals: targets, transactionId: input.transactionId, orderId: input.orderId,
    customerId: input.customerId, propertyId: input.propertyId, actorUserId: input.actorUserId,
    safePayload: safePayload(input.payload || {}), delivery: targets.map(portal => ({ portal })), occurredAt: input.occurredAt || new Date()
  };
  if (!event.eventType || !['crm', 'agent', 'residential', 'vendor', 'system'].includes(event.sourcePortal)) throw new Error('A valid portal integration event is required');
  try { return await PortalSyncEvent.create(event); }
  catch (error) { if (error?.code === 11000 && event.dedupeKey) return PortalSyncEvent.findOne({ dedupeKey: event.dedupeKey }); throw error; }
}

function serializePortalEvent(event) {
  return { id: String(event._id), eventId: event.eventId, eventType: event.eventType, sourcePortal: event.sourcePortal, transactionId: event.transactionId ? String(event.transactionId) : null, orderId: event.orderId ? String(event.orderId) : null, propertyId: event.propertyId ? String(event.propertyId) : null, payload: event.safePayload || {}, occurredAt: event.occurredAt };
}

function openEventStream(res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
}

async function markPortalEventDelivered(eventId, portal) {
  if (!eventId || !PORTALS.has(portal)) return;
  const now = new Date();
  await PortalSyncEvent.updateOne({ eventId, 'delivery.portal': portal }, { $set: { 'delivery.$.deliveredAt': now, 'delivery.$.lastAttemptAt': now }, $inc: { 'delivery.$.attempts': 1 } });
}

module.exports = { markPortalEventDelivered, openEventStream, publishPortalEvent, safePayload, serializePortalEvent };
