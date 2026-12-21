const mongoose = require('mongoose');

const accountActionSchema = new mongoose.Schema({
  purpose: { type: String, enum: ['activation', 'password_reset'], required: true, index: true },
  tokenHash: { type: String, required: true, unique: true, select: false },
  email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254, index: true },
  requestedPortal: { type: String, enum: ['crm', 'residential', 'real_estate_agent', 'commercial', 'vendor'], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', index: true },
  requestData: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  status: { type: String, enum: ['pending', 'consumed', 'expired', 'cancelled'], default: 'pending', index: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  consumedAt: Date,
  cancelledAt: Date,
  requestIpHash: { type: String, select: false },
  userAgent: { type: String, maxlength: 500, select: false }
}, { timestamps: true });

accountActionSchema.index({ email: 1, purpose: 1, status: 1, createdAt: -1 });
accountActionSchema.index({ userId: 1, purpose: 1, status: 1 });

module.exports = mongoose.model('AccountAction', accountActionSchema);
