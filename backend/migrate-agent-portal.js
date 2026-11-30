const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const APPLY = process.argv.includes('--apply');
const Order = require('./models/Order');
const MODELS = [
  require('./models/RealEstateAgentProfile'),
  require('./models/RealEstateTransaction'),
  require('./models/AgentInvitation'),
  require('./models/AgentClientInvitation'),
  require('./models/AgentReferralAttribution'),
  require('./models/AgentReferralLedger'),
  require('./models/AgentNotificationState'),
  require('./models/AgentNotificationPreference'),
  require('./models/AgentAvailabilityRequest'),
  require('./models/VendorAvailabilitySlot'),
  require('./models/VendorCalendarConnection'),
  require('./models/InspectionParseDraft'),
  require('./models/AgentPortalMetric'),
  require('./models/PortalSyncEvent'),
  require('./models/Notification'),
  require('./models/PortalActivity'),
  require('./models/SecurityAuditEvent'),
  Order,
  require('./models/ResidentialMessage')
];

async function run() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });
  const plan = MODELS.map(Model => ({ collection: Model.collection.collectionName, indexes: Model.schema.indexes().map(([keys, options]) => ({ keys, options })) }));
  process.stdout.write(`${JSON.stringify({ apply: APPLY, plan, backfills: ['orders.transactionId from residentialRequest.transactionId'] }, null, 2)}\n`);
  if (!APPLY) process.stdout.write('No changes made. Back up MongoDB and re-run with --apply in an approved environment.\n');
  else {
    await Order.updateMany({ transactionId: { $exists: false }, 'residentialRequest.transactionId': { $exists: true } }, [{ $set: { transactionId: '$residentialRequest.transactionId' } }]);
    for (const Model of MODELS) await Model.createIndexes();
    process.stdout.write('Agent portal indexes created and verified.\n');
  }
  await mongoose.disconnect();
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { MODELS, run };
