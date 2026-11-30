const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
  provider: { type: String, enum: ['manual', 'generic_json', 'google_calendar', 'microsoft_graph'], default: 'manual' },
  externalCalendarId: { type: String, trim: true, maxlength: 240 },
  credentialKey: { type: String, trim: true, maxlength: 80 },
  status: { type: String, enum: ['active', 'error', 'disabled'], default: 'active', index: true },
  lastSyncedAt: Date,
  lastError: { type: String, trim: true, maxlength: 1000 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

schema.index({ vendorId: 1, provider: 1, externalCalendarId: 1 }, { unique: true });
module.exports = mongoose.model('VendorCalendarConnection', schema);
