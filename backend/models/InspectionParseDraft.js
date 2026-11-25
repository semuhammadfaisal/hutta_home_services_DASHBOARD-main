const mongoose = require('mongoose');

const itemSchema = new mongoose.Schema({
  category: { type: String, trim: true, maxlength: 120 },
  summary: { type: String, trim: true, maxlength: 1000 },
  confidence: { type: Number, min: 0, max: 1 }
}, { _id: false });

const schema = new mongoose.Schema({
  transactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'RealEstateTransaction', required: true, index: true },
  documentId: { type: String, required: true, maxlength: 120 },
  agentUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  provider: { type: String, required: true, maxlength: 80, default: 'manual' },
  providerVersion: { type: String, maxlength: 80 },
  status: { type: String, enum: ['not_configured', 'draft', 'reviewed', 'failed'], default: 'not_configured', index: true },
  items: { type: [itemSchema], default: [] },
  rawMetadata: { type: mongoose.Schema.Types.Mixed, select: false },
  reviewedAt: Date,
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

schema.index({ transactionId: 1, documentId: 1 }, { unique: true });

module.exports = mongoose.model('InspectionParseDraft', schema);
