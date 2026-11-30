const mongoose = require('mongoose');

const deliverySchema = new mongoose.Schema({
  portal: { type: String, enum: ['crm', 'agent', 'residential', 'vendor'], required: true },
  deliveredAt: Date,
  attempts: { type: Number, default: 0 },
  lastAttemptAt: Date
}, { _id: false });

const schema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true, index: true },
  dedupeKey: { type: String, unique: true, sparse: true },
  eventType: { type: String, required: true, maxlength: 100, index: true },
  sourcePortal: { type: String, enum: ['crm', 'agent', 'residential', 'vendor', 'system'], required: true },
  targetPortals: [{ type: String, enum: ['crm', 'agent', 'residential', 'vendor'] }],
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'RealEstateTransaction', index: true },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', index: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', index: true },
  propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', index: true },
  actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  safePayload: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  delivery: { type: [deliverySchema], default: [] },
  occurredAt: { type: Date, default: Date.now, index: true }
}, { timestamps: true });

schema.index({ targetPortals: 1, occurredAt: -1 });
schema.index({ transactionId: 1, occurredAt: -1 });
schema.index({ orderId: 1, occurredAt: -1 });
schema.index({ 'delivery.portal': 1, 'delivery.deliveredAt': 1, occurredAt: -1 });

module.exports = mongoose.model('PortalSyncEvent', schema);
