const mongoose = require('mongoose');

const eventSchema = new mongoose.Schema({
  action: { type: String, required: true, maxlength: 80 },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reason: { type: String, trim: true, maxlength: 1000 },
  occurredAt: { type: Date, default: Date.now }
}, { _id: false });

const schema = new mongoose.Schema({
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'RealEstateTransaction', required: true, index: true },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', index: true },
  availabilitySlotId: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorAvailabilitySlot', required: true, index: true },
  agentUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
  propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true },
  status: { type: String, enum: ['requested', 'confirmed', 'declined', 'cancelled', 'expired'], default: 'requested', index: true },
  expiresAt: { type: Date, required: true, index: true },
  history: { type: [eventSchema], default: [] }
}, { timestamps: true });

schema.index({ availabilitySlotId: 1, status: 1 });
schema.index({ transactionId: 1, createdAt: -1 });
schema.index({ agentUserId: 1, status: 1, expiresAt: 1 });

module.exports = mongoose.model('AgentAvailabilityRequest', schema);
