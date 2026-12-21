const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 254 },
  password: { type: String, required() { return this.credentialState === 'active'; }, minlength: 12 },
  firstName: { type: String, required: true, trim: true, maxlength: 80 },
  lastName: { type: String, required: true, trim: true, maxlength: 80 },
  role: { type: String, enum: ['admin', 'manager', 'account_rep', 'residential', 'real_estate_agent', 'commercial', 'vendor', 'pending'], default: 'pending' },
  requestedRole: { type: String, enum: ['admin', 'manager', 'account_rep', 'residential', 'real_estate_agent', 'commercial'] },
  requestedPortal: { type: String, enum: ['crm', 'residential', 'real_estate_agent', 'commercial'] },
  phone: { type: String, trim: true, maxlength: 40 },
  department: { type: String, trim: true, maxlength: 100 },
  avatar: String,
  isActive: { type: Boolean, default: true },
  credentialState: { type: String, enum: ['invited', 'pending_review', 'active', 'disabled'], default: 'active', index: true },
  emailVerifiedAt: Date,
  passwordSetAt: Date,
  mfa: {
    enabled: { type: Boolean, default: false },
    secretEncrypted: { type: String, select: false },
    recoveryCodeHashes: { type: [String], select: false, default: undefined },
    enrolledAt: Date,
    resetAt: Date
  },
  commercialApprovalEmail: {
    status: { type: String, enum: ['accepted', 'failed'] },
    attemptedAt: Date,
    messageId: String
  },
  agentApprovalEmail: {
    status: { type: String, enum: ['accepted', 'failed'] },
    attemptedAt: Date,
    messageId: String
  }
}, { timestamps: true });

userSchema.index({ role: 1 });
userSchema.index({ createdAt: -1 });

userSchema.pre('save', async function(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = async function(password) {
  return Boolean(this.password) && bcrypt.compare(password, this.password);
};

module.exports = mongoose.model('User', userSchema);
