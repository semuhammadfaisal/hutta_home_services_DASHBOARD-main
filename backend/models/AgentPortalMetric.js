const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  day: { type: String, required: true },
  kind: { type: String, enum: ['counter', 'timing'], required: true },
  key: { type: String, required: true, maxlength: 500 },
  value: { type: Number, default: 0 },
  count: { type: Number, default: 0 },
  totalMs: { type: Number, default: 0 },
  maxMs: { type: Number, default: 0 }
}, { timestamps: true });

schema.index({ day: 1, kind: 1, key: 1 }, { unique: true });
schema.index({ updatedAt: 1 }, { expireAfterSeconds: 90 * 86400 });
module.exports = mongoose.model('AgentPortalMetric', schema);
