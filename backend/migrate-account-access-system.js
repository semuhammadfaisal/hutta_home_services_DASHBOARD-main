const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const User = require('./models/User');
const AccountAction = require('./models/AccountAction');
const EmailOutbox = require('./models/EmailOutbox');
const MfaChallenge = require('./models/MfaChallenge');

async function run({ apply = process.argv.includes('--apply') } = {}) {
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const [activeMissingState, pendingMissingState, legacyResetTokens] = await Promise.all([
      User.countDocuments({ isActive: true, credentialState: { $exists: false } }),
      User.countDocuments({ isActive: false, credentialState: { $exists: false } }),
      User.countDocuments({ $or: [{ resetPasswordToken: { $exists: true } }, { resetPasswordExpiry: { $exists: true } }] })
    ]);
    const report = { mode: apply ? 'apply' : 'dry-run', activeMissingState, pendingMissingState, legacyResetTokens };
    if (apply) {
      const migratedAt = new Date();
      await User.updateMany({ isActive: true, credentialState: { $exists: false } }, { $set: { credentialState: 'active', emailVerifiedAt: migratedAt } });
      await User.updateMany({ isActive: false, credentialState: { $exists: false } }, { $set: { credentialState: 'pending_review' } });
      await User.updateMany({ $or: [{ resetPasswordToken: { $exists: true } }, { resetPasswordExpiry: { $exists: true } }] }, { $unset: { resetPasswordToken: 1, resetPasswordExpiry: 1 } });

      // Create only indexes owned by this migration. Calling createIndexes() on
      // shared models can collide with older, equivalently keyed named indexes.
      await Promise.all([
        User.collection.createIndex({ credentialState: 1 }, { name: 'credentialState_1' }),
        AccountAction.collection.createIndex({ tokenHash: 1 }, { name: 'tokenHash_1', unique: true }),
        AccountAction.collection.createIndex({ purpose: 1 }, { name: 'purpose_1' }),
        AccountAction.collection.createIndex({ email: 1 }, { name: 'email_1' }),
        AccountAction.collection.createIndex({ userId: 1 }, { name: 'userId_1' }),
        AccountAction.collection.createIndex({ customerId: 1 }, { name: 'customerId_1' }),
        AccountAction.collection.createIndex({ status: 1 }, { name: 'status_1' }),
        AccountAction.collection.createIndex({ expiresAt: 1 }, { name: 'expiresAt_1', expireAfterSeconds: 0 }),
        AccountAction.collection.createIndex({ email: 1, purpose: 1, status: 1, createdAt: -1 }, { name: 'email_1_purpose_1_status_1_createdAt_-1' }),
        AccountAction.collection.createIndex({ userId: 1, purpose: 1, status: 1 }, { name: 'userId_1_purpose_1_status_1' }),
        MfaChallenge.collection.createIndex({ tokenHash: 1 }, { name: 'tokenHash_1', unique: true }),
        MfaChallenge.collection.createIndex({ userId: 1 }, { name: 'userId_1' }),
        MfaChallenge.collection.createIndex({ expiresAt: 1 }, { name: 'expiresAt_1', expireAfterSeconds: 0 }),
        EmailOutbox.collection.createIndex({ accountActionId: 1 }, { name: 'accountActionId_1' })
      ]);
    }
    console.log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { run };
