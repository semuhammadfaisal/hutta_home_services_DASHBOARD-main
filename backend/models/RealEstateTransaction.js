const mongoose = require('mongoose');
const attachmentSchema = require('./attachmentSchema');

const permissionSchema = new mongoose.Schema({
  viewStatus: { type: Boolean, default: true },
  requestService: { type: Boolean, default: true },
  uploadInspection: { type: Boolean, default: true },
  viewDocuments: { type: Boolean, default: true },
  message: { type: Boolean, default: true }
}, { _id: false });

const accessHistorySchema = new mongoose.Schema({
  action: { type: String, enum: ['created', 'invited', 'accepted', 'extended', 'revoked', 'expired', 'onboarding_reminder_sent'], required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  previousEndsAt: Date,
  newEndsAt: Date,
  reason: { type: String, trim: true, maxlength: 1000 },
  occurredAt: { type: Date, default: Date.now }
}, { _id: false });

const repairItemSchema = new mongoose.Schema({
  sourceDocumentId: { type: String, maxlength: 120 },
  category: { type: String, trim: true, maxlength: 120 },
  summary: { type: String, required: true, trim: true, maxlength: 1000 },
  priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
  status: { type: String, enum: ['open', 'requested', 'resolved', 'waived'], default: 'open' },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order' },
  dueAt: Date,
  resolutionNote: { type: String, trim: true, maxlength: 1000 },
  resolvedAt: Date,
  resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

const checklistItemSchema = new mongoose.Schema({
  key: { type: String, required: true, maxlength: 80 },
  label: { type: String, required: true, maxlength: 180 },
  required: { type: Boolean, default: true },
  status: { type: String, enum: ['pending', 'complete', 'waived'], default: 'pending' },
  note: { type: String, trim: true, maxlength: 1000 },
  dueAt: Date,
  completedAt: Date,
  completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { _id: false });

const accessExtensionRequestSchema = new mongoose.Schema({
  status: { type: String, enum: ['pending', 'approved', 'denied', 'cancelled'], default: 'pending' },
  requestedEndsAt: { type: Date, required: true },
  reason: { type: String, required: true, trim: true, maxlength: 1000 },
  requestedAt: { type: Date, default: Date.now },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  decidedAt: Date,
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  decisionNote: { type: String, trim: true, maxlength: 1000 }
}, { timestamps: false });

const riskEventSchema = new mongoose.Schema({
  level: { type: String, enum: ['on_track', 'watch', 'high', 'critical'], required: true },
  reasons: [{ type: String, maxlength: 500 }],
  detectedAt: { type: Date, default: Date.now },
  acknowledgedAt: Date,
  acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { _id: false });

const realEstateTransactionSchema = new mongoose.Schema({
  agentUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  propertyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Property', required: true, index: true },
  label: { type: String, required: true, trim: true, maxlength: 180 },
  closeDate: { type: Date, required: true, index: true },
  accessRule: { type: String, enum: ['at_close', 'close_plus_days'], default: 'at_close' },
  graceDays: { type: Number, min: 0, max: 30, default: 0 },
  accessEndsAt: { type: Date, required: true, index: true },
  status: { type: String, enum: ['invited', 'active', 'closed', 'revoked'], default: 'invited', index: true },
  permissions: { type: permissionSchema, default: () => ({}) },
  documents: { type: [attachmentSchema], default: [] },
  repairItems: { type: [repairItemSchema], default: [] },
  closingChecklist: { type: [checklistItemSchema], default: [] },
  riskHistory: { type: [riskEventSchema], default: [] },
  accessExtensionRequests: { type: [accessExtensionRequestSchema], default: [] },
  acceptedAt: Date,
  revokedAt: Date,
  extendedAt: Date,
  accessHistory: { type: [accessHistorySchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

realEstateTransactionSchema.index({ agentUserId: 1, status: 1, accessEndsAt: 1 });
realEstateTransactionSchema.index({ agentUserId: 1, propertyId: 1, createdAt: -1 });
module.exports = mongoose.model('RealEstateTransaction', realEstateTransactionSchema);
