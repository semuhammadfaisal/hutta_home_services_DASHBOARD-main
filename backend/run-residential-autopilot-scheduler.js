const Customer = require('./models/Customer');
const Property = require('./models/Property');
const PropertyMembership = require('./models/PropertyMembership');
const ResidentialPropertyProfile = require('./models/ResidentialPropertyProfile');
const { createAutopilotRequest, reconcileCompletedService } = require('./utils/residentialAutopilot');

async function run({ now = new Date() } = {}) {
  const profiles = await ResidentialPropertyProfile.find({ 'autopilot.enabled': true, 'autopilot.services.enabled': true });
  const summary = { scanned: profiles.length, created: 0, duplicates: 0, reconciled: 0, skipped: 0 };
  for (const profile of profiles) {
    const [property, customer, membership] = await Promise.all([
      Property.findOne({ _id: profile.propertyId, status: 'active' }).lean(),
      Customer.findById(profile.customerId).lean(),
      PropertyMembership.findOne({ propertyId: profile.propertyId, customerId: profile.customerId, status: 'active', 'permissions.requestService': true, startsAt: { $lte: now }, $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gt: now } }] }).sort({ createdAt: 1 }).lean()
    ]);
    if (!property || !customer || !membership?.userId) { summary.skipped += 1; continue; }
    let changed = false;
    for (const service of profile.autopilot.services.filter(item => item.enabled)) {
      if (await reconcileCompletedService(profile, service)) { changed = true; summary.reconciled += 1; }
      if (!service.nextDueAt || (service.pausedUntil && new Date(service.pausedUntil) > now)) continue;
      const triggerAt = new Date(service.nextDueAt);
      triggerAt.setUTCDate(triggerAt.getUTCDate() - Number(service.leadDays || 30));
      if (triggerAt > now) continue;
      const result = await createAutopilotRequest({ profile, property, customer, actorUserId: membership.userId, service, trigger: 'scheduled' });
      summary[result.duplicate ? 'duplicates' : 'created'] += 1;
      changed = false;
    }
    if (changed) await profile.save();
  }
  return summary;
}

if (require.main === module) run().then(summary => { console.log('Residential Autopilot scheduler:', summary); process.exit(0); }).catch(error => { console.error(error); process.exit(1); });

module.exports = { run };
