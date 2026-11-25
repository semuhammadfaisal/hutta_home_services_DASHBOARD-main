const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  agentUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  attributionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AgentReferralAttribution', required: true, index: true },
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'RealEstateTransaction', required: true, index: true },
  units: { type: Number, min: 0, max: 100000, required: true },
  label: { type: String, trim: true, maxlength: 120, required: true },
  status: { type: String, enum: ['pending', 'approved', 'issued', 'voided'], default: 'pending', index: true },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  approvedAt: Date,
  issuedAt: Date,
  reason: { type: String, trim: true, maxlength: 1000 },
  dedupeKey: { type: String, required: true, unique: true }
}, { timestamps: true });

schema.index({ agentUserId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('AgentReferralLedger', schema);
