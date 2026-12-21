const mongoose = require('mongoose');

const mfaChallengeSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true, select: false },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  purpose: { type: String, enum: ['login', 'enrollment'], required: true },
  pendingSecretEncrypted: { type: String, select: false },
  attempts: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  consumedAt: Date
}, { timestamps: true });

module.exports = mongoose.model('MfaChallenge', mfaChallengeSchema);
