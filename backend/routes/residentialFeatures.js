const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { GridFSBucket, ObjectId } = require('mongodb');
const Notification = require('../models/Notification');
const Customer = require('../models/Customer');
const EmailOutbox = require('../models/EmailOutbox');
const Order = require('../models/Order');
const PortalActivity = require('../models/PortalActivity');
const PortalSyncEvent = require('../models/PortalSyncEvent');
const Property = require('../models/Property');
const PropertyMembership = require('../models/PropertyMembership');
const ResidentialAccountProfile = require('../models/ResidentialAccountProfile');
const ResidentialMessage = require('../models/ResidentialMessage');
const ResidentialPropertyProfile = require('../models/ResidentialPropertyProfile');
const ResidentialUtilityReading = require('../models/ResidentialUtilityReading');
const RealEstateTransaction = require('../models/RealEstateTransaction');
const User = require('../models/User');
const { redactContact } = require('../utils/agentSerializers');
const { invalidateDashboardStatsCache } = require('../utils/dashboardStatsCache');
const { buildNote, syncLegacyNotes } = require('../utils/notes');
const { parseResidentialAccount, serializeResidentialAccount, syncCustomerFromResidentialAccount } = require('../utils/residentialAccount');
const { activeAutopilotOrder, addMonths, createAutopilotRequest } = require('../utils/residentialAutopilot');
const { markPortalEventDelivered, openEventStream, publishPortalEvent, serializePortalEvent } = require('../utils/portalIntegration');

const router = express.Router();
const AUTOPILOT_CONSENT = 'I authorize SMPLfix to automatically approve enabled maintenance services up to the selected per-service threshold. I can disable or change this authorization at any time.';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const FILE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4']);
const writes = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, keyGenerator: req => String(req.user.userId) });
const upload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: MAX_FILE_BYTES }, fileFilter: (_req, file, done) => done(FILE_TYPES.has(file.mimetype) ? null : new Error('Only PDF, JPG, PNG, WebP, and MP4 files are allowed'), FILE_TYPES.has(file.mimetype)) }).single('document');

const validId = value => mongoose.Types.ObjectId.isValid(String(value || ''));
const text = (value, max) => String(value || '').trim().slice(0, max);
function validFileSignature(file) {
  const buffer = file?.buffer || Buffer.alloc(0);
  if (file?.mimetype === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (file?.mimetype === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (file?.mimetype === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (file?.mimetype === 'image/webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  if (file?.mimetype === 'video/mp4') return buffer.subarray(4, 8).toString() === 'ftyp';
  return false;
}
const activeMembership = userId => ({ userId, status: 'active', 'permissions.view': true, startsAt: { $lte: new Date() }, $or: [{ endsAt: { $exists: false } }, { endsAt: null }, { endsAt: { $gt: new Date() } }] });

async function scopedProperty(req, res, permission = 'view') {
  if (!validId(req.params.propertyId)) { res.status(400).json({ message: 'Invalid property id' }); return null; }
  const membership = await PropertyMembership.findOne({ ...activeMembership(req.user.userId), propertyId: req.params.propertyId }).lean();
  if (!membership || membership.permissions?.[permission] !== true) { res.status(404).json({ message: 'Property not found' }); return null; }
  const property = await Property.findOne({ _id: membership.propertyId, ownerCustomerId: membership.customerId, status: 'active' }).lean();
  if (!property) { res.status(404).json({ message: 'Property not found' }); return null; }
  return { membership, property };
}

async function scopedOrder(req, res, permission = 'view') {
  if (!validId(req.params.orderId)) { res.status(400).json({ message: 'Invalid order id' }); return null; }
  const order = await Order.findById(req.params.orderId).select('_id propertyId customer orderId requestReference service').lean();
  if (!order?.propertyId) { res.status(404).json({ message: 'Order not found' }); return null; }
  req.params.propertyId = String(order.propertyId);
  const found = await scopedProperty(req, res, permission);
  return found ? { ...found, order } : null;
}

async function profileFor(found) {
  return ResidentialPropertyProfile.findOneAndUpdate(
    { propertyId: found.property._id },
    { $setOnInsert: { customerId: found.membership.customerId } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
}

async function accountFor(req, session = null) {
  const membershipQuery = PropertyMembership.findOne(activeMembership(req.user.userId)).select('customerId').lean();
  if (session) membershipQuery.session(session);
  const membership = await membershipQuery;
  if (!membership) return null;
  const referralCode = `SMPL-${crypto.createHash('sha256').update(String(req.user.userId)).digest('hex').slice(0, 8).toUpperCase()}`;
  return ResidentialAccountProfile.findOneAndUpdate(
    { userId: req.user.userId },
    { $setOnInsert: { customerId: membership.customerId, referralCode } },
    { new: true, upsert: true, setDefaultsOnInsert: true, session }
  );
}

function autopilotServiceStatus(service, order, planEnabled) {
  if (!service.enabled || !planEnabled) return { key: 'paused', label: 'Paused', action: 'Enable this service when you are ready.' };
  if (service.pausedUntil && new Date(service.pausedUntil) > new Date()) return { key: 'paused_until', label: 'Paused temporarily', action: `Resumes ${new Date(service.pausedUntil).toISOString()}` };
  const workflow = String(order?.workflowStatus || '');
  if (workflow === 'quote_sent') return { key: 'estimate_ready', label: 'Estimate ready', action: 'Review and approve your estimate.' };
  if (['customer_approved', 'schedule_pending_vendor', 'schedule_changes_requested'].includes(workflow)) return { key: 'scheduling', label: 'Scheduling', action: 'SMPLfix is coordinating your visit.' };
  if (workflow === 'scheduled') return { key: 'scheduled', label: 'Scheduled', action: 'Your service visit is confirmed.' };
  if (order) return { key: 'request_open', label: 'Request in progress', action: 'SMPLfix is reviewing and coordinating this service.' };
  if (service.nextDueAt && new Date(service.nextDueAt) <= new Date()) return { key: 'due', label: 'Due now', action: 'Create this service request now.' };
  return { key: 'upcoming', label: 'Upcoming', action: 'No action needed.' };
}

function safeAutopilot(profile, openOrders = []) {
  const item = profile.toObject ? profile.toObject() : profile;
  const propertyId = String(item.propertyId);
  return {
    enabled: item.autopilot?.enabled === true,
    requestNote: text(item.autopilot?.requestNote, 2000),
    autoApprovalEnabled: item.autopilot?.autoApprovalEnabled === true,
    autoApprovalThreshold: Number(item.autopilot?.autoApprovalThreshold || 0),
    consentVersion: item.autopilot?.consentVersion,
    consentedAt: item.autopilot?.consentedAt,
    consentedName: item.autopilot?.consentedName,
    services: (item.autopilot?.services || []).map(service => {
      const order = openOrders.find(candidate => String(candidate.requestReference || '').startsWith(`AUTOPILOT:${propertyId}:${service.key}:`));
      return {
        key: service.key, label: service.label, enabled: service.enabled === true, frequencyMonths: service.frequencyMonths, nextDueAt: service.nextDueAt,
        leadDays: service.leadDays || 30, preferredMonth: service.preferredMonth, preferredWeekdays: service.preferredWeekdays || [], preferredTimeWindow: service.preferredTimeWindow || 'anytime',
        instructions: text(service.instructions, 1000), autoApprovalLimit: service.autoApprovalLimit, pausedUntil: service.pausedUntil,
        lastRequestedAt: service.lastRequestedAt, lastCompletedAt: service.lastCompletedAt, lastCompletedCost: service.lastCompletedCost,
        status: autopilotServiceStatus(service, order, item.autopilot?.enabled === true),
        request: order ? { id: String(order._id), reference: order.requestReference, orderReference: order.orderId, workflowStatus: order.workflowStatus, status: order.status, createdAt: order.createdAt, scheduledAt: order.scheduledStart || order.scheduleDate } : null
      };
    }),
    auditHistory: (item.history || []).filter(event => event.action.includes('autopilot')).slice(-20).reverse().map(event => ({ action: event.action, summary: event.summary, occurredAt: event.occurredAt }))
  };
}

function safePassport(profile, propertyId) {
  const item = profile.toObject ? profile.toObject() : profile;
  return {
    entries: (item.passportEntries || []).map(entry => ({ id: entry.entryId, category: entry.category, title: entry.title, value: entry.value, notes: entry.notes, createdAt: entry.createdAt })),
    documents: (item.passportDocuments || []).map(document => ({ id: document.documentId, category: document.category, title: document.title, name: document.name, type: document.type, size: document.size, uploadedAt: document.uploadedAt, downloadUrl: `/api/residential/features/properties/${propertyId}/passport/documents/${encodeURIComponent(document.documentId)}` }))
  };
}

function safeHomeRecords(profile) {
  const item = profile.toObject ? profile.toObject() : profile;
  return {
    systems: (item.homeSystems || []).map(system => ({ id: system.systemId, type: system.type, name: system.name, location: system.location, manufacturer: system.manufacturer, model: system.model, serialNumber: system.serialNumber, installedAt: system.installedAt, expectedLifeYears: system.expectedLifeYears, notes: system.notes, createdAt: system.createdAt })),
    warranties: (item.warranties || []).map(warranty => ({ id: warranty.warrantyId, systemId: warranty.systemId, title: warranty.title, provider: warranty.provider, coverage: warranty.coverage, startsAt: warranty.startsAt, expiresAt: warranty.expiresAt, notes: warranty.notes, createdAt: warranty.createdAt })),
    access: {
      preferredEntrance: text(item.accessProfile?.preferredEntrance, 300), gateInstructions: text(item.accessProfile?.gateInstructions, 500),
      lockboxInstructions: text(item.accessProfile?.lockboxInstructions, 500), parkingInstructions: text(item.accessProfile?.parkingInstructions, 500),
      alarmInstructions: text(item.accessProfile?.alarmInstructions, 500), petInformation: text(item.accessProfile?.petInformation, 500),
      occupancyStatus: item.accessProfile?.occupancyStatus || '', someoneUsuallyHome: item.accessProfile?.someoneUsuallyHome === true,
      accessibilityNotes: text(item.accessProfile?.accessibilityNotes, 1000), emergencyContactName: text(item.accessProfile?.emergencyContactName, 160),
      emergencyContactPhone: text(item.accessProfile?.emergencyContactPhone, 60), waterShutoffLocation: text(item.accessProfile?.waterShutoffLocation, 500),
      electricalPanelLocation: text(item.accessProfile?.electricalPanelLocation, 500), gasShutoffLocation: text(item.accessProfile?.gasShutoffLocation, 500),
      updatedAt: item.accessProfile?.updatedAt
    }
  };
}

function safeNotification(item) {
  const customerCopy = value => String(value || '')
    .replace(/Emergency request received/g, 'Emergency request submitted')
    .replace(/Service request received/g, 'Service request submitted')
    .replace(/was received for/g, 'was submitted for');
  return { id: String(item._id), title: customerCopy(item.title), message: customerCopy(item.message), type: item.type, priority: item.priority, isRead: item.isRead, actionUrl: /^#[a-z-]+$/.test(item.actionUrl || '') ? item.actionUrl : undefined, createdAt: item.createdAt };
}

async function activity(req, found, type, title, summary, orderId) {
  return PortalActivity.create({ userId: req.user.userId, customerId: found.membership.customerId, propertyId: found.property._id, orderId, type, title, summary });
}

function arizonaRecommendations(month = new Date().getUTCMonth() + 1) {
  const cards = [
    { id: 'pre-summer-hvac', months: [3, 4, 5], serviceKey: 'hvac', title: 'Pre-summer AC tune-up', summary: 'Prepare cooling equipment before Arizona peak heat.', urgency: 'seasonal' },
    { id: 'monsoon-roof', months: [6, 7, 8], serviceKey: 'roof', title: 'Monsoon roof & drainage check', summary: 'Inspect roof penetrations, scuppers, and drainage before heavy storms.', urgency: 'seasonal' },
    { id: 'fall-irrigation', months: [9, 10, 11], serviceKey: 'irrigation', title: 'Fall irrigation adjustment', summary: 'Reduce watering and check emitters as temperatures ease.', urgency: 'seasonal' },
    { id: 'winter-water-heater', months: [12, 1, 2], serviceKey: 'water_heater', title: 'Water heater flush', summary: 'Address Arizona mineral buildup and verify safe operation.', urgency: 'seasonal' }
  ];
  return cards.filter(card => card.months.includes(month)).map(({ months, ...card }) => card);
}

router.get('/properties/:propertyId/autopilot', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; const profile = await profileFor(found); const openOrders = await Order.find({ propertyId: found.property._id, requestReference: /^AUTOPILOT:/, status: { $nin: ['completed', 'cancelled'] } }).sort({ createdAt: -1 }).lean(); res.json({ autopilot: safeAutopilot(profile, openOrders), consentText: AUTOPILOT_CONSENT, refreshedAt: new Date() }); } catch (error) { next(error); } });
router.put('/properties/:propertyId/autopilot', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    if (found.membership.permissions?.approveEstimates !== true) return res.status(403).json({ message: 'Estimate approval permission is required' });
    const enabled = req.body?.enabled === true;
    const autoApprovalEnabled = req.body?.autoApprovalEnabled === true;
    const threshold = Number(req.body?.autoApprovalThreshold || 0);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 10000) return res.status(400).json({ message: 'Auto-approval threshold must be between $0 and $10,000' });
    const profile = await profileFor(found);
    const requested = new Map((req.body?.services || []).map(service => [text(service.key, 60), service]));
    const invalidServiceLimit = [...requested.values()].find(service => service.autoApprovalLimit !== '' && service.autoApprovalLimit != null && (!Number.isFinite(Number(service.autoApprovalLimit)) || Number(service.autoApprovalLimit) < 0 || Number(service.autoApprovalLimit) > 10000));
    if (invalidServiceLimit) return res.status(400).json({ message: 'Each service approval limit must be between $0 and $10,000' });
    const serviceLimitChanged = profile.autopilot.services.some(service => { const update = requested.get(service.key); if (!update) return false; const next = update.autoApprovalLimit === '' || update.autoApprovalLimit == null ? null : Number(update.autoApprovalLimit); const current = service.autoApprovalLimit == null ? null : Number(service.autoApprovalLimit); return next !== current; });
    const consentChanged = autoApprovalEnabled && (!profile.autopilot.autoApprovalEnabled || !profile.autopilot.consentedName || Number(profile.autopilot.autoApprovalThreshold || 0) !== threshold || serviceLimitChanged);
    if (consentChanged && (req.body?.consentAccepted !== true || text(req.body?.typedName, 160).length < 2)) return res.status(400).json({ message: 'Explicit consent and typed name are required for auto-approval' });
    profile.autopilot.enabled = enabled;
    profile.autopilot.requestNote = text(req.body?.requestNote, 2000);
    profile.autopilot.autoApprovalEnabled = autoApprovalEnabled;
    profile.autopilot.autoApprovalThreshold = autoApprovalEnabled ? threshold : 0;
    profile.autopilot.services.forEach(service => { const update = requested.get(service.key); if (update) { const wasEnabled = service.enabled === true; service.enabled = update.enabled === true; if (Number(update.frequencyMonths) >= 1 && Number(update.frequencyMonths) <= 60) service.frequencyMonths = Number(update.frequencyMonths); if (Number(update.leadDays) >= 1 && Number(update.leadDays) <= 90) service.leadDays = Number(update.leadDays); service.preferredMonth = Number(update.preferredMonth) >= 1 && Number(update.preferredMonth) <= 12 ? Number(update.preferredMonth) : undefined; service.preferredWeekdays = Array.isArray(update.preferredWeekdays) ? update.preferredWeekdays.filter(day => ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].includes(day)).slice(0, 7) : []; service.preferredTimeWindow = ['', 'morning', 'afternoon', 'evening', 'anytime'].includes(update.preferredTimeWindow) ? update.preferredTimeWindow : 'anytime'; service.instructions = text(update.instructions, 1000); const serviceLimit = update.autoApprovalLimit === '' || update.autoApprovalLimit == null ? undefined : Number(update.autoApprovalLimit); service.autoApprovalLimit = Number.isFinite(serviceLimit) && serviceLimit >= 0 && serviceLimit <= 10000 ? serviceLimit : undefined; if (!service.enabled) service.nextDueAt = undefined; else if (!wasEnabled || !service.nextDueAt) { const nextDueAt = new Date(); nextDueAt.setUTCMonth(nextDueAt.getUTCMonth() + service.frequencyMonths); service.nextDueAt = nextDueAt; } } });
    if (consentChanged) { profile.autopilot.consentedAt = new Date(); profile.autopilot.consentedBy = req.user.userId; profile.autopilot.consentedName = text(req.body?.typedName, 160); }
    profile.history.push({ action: consentChanged ? 'autopilot_consent_recorded' : 'autopilot_settings_updated', actorId: req.user.userId, summary: consentChanged ? `Auto-approval limits authorized by ${text(req.body.typedName, 160)}` : 'Autopilot service requests updated', consentText: consentChanged ? AUTOPILOT_CONSENT : undefined });
    await profile.save();
    await activity(req, found, 'autopilot_updated', 'Autopilot service requests updated', autoApprovalEnabled ? 'Auto-approval limits and recurring service requests were updated.' : 'Recurring service requests were updated.');
    res.json({ autopilot: safeAutopilot(profile), consentText: AUTOPILOT_CONSENT });
  } catch (error) { next(error); }
});

router.post('/properties/:propertyId/autopilot/services/:serviceKey/request-now', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'requestService'); if (!found) return;
    const profile = await profileFor(found); const service = profile.autopilot.services.find(item => item.key === text(req.params.serviceKey, 60));
    if (!profile.autopilot.enabled || !service?.enabled) return res.status(409).json({ message: 'Enable this Autopilot service before requesting it' });
    const customer = await Customer.findById(found.membership.customerId).lean();
    const result = await createAutopilotRequest({ profile, property: found.property, customer, actorUserId: req.user.userId, service, trigger: 'manual' });
    res.status(result.duplicate ? 200 : 201).json({ order: { id: String(result.order._id), orderReference: result.order.orderId, requestReference: result.order.requestReference, workflowStatus: result.order.workflowStatus }, duplicate: result.duplicate });
  } catch (error) { next(error); }
});

router.post('/properties/:propertyId/autopilot/services/:serviceKey/skip', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    const profile = await profileFor(found); const service = profile.autopilot.services.find(item => item.key === text(req.params.serviceKey, 60));
    if (!service?.enabled) return res.status(404).json({ message: 'Autopilot service not found' });
    if (await activeAutopilotOrder(found.property._id, service.key)) return res.status(409).json({ message: 'This service already has an active request and cannot be skipped' });
    service.nextDueAt = addMonths(service.nextDueAt || new Date(), service.frequencyMonths);
    profile.history.push({ action: 'autopilot_cycle_skipped', actorId: req.user.userId, summary: `${service.label} skipped until ${service.nextDueAt.toISOString().slice(0, 10)}` });
    await profile.save(); await activity(req, found, 'autopilot_cycle_skipped', 'Autopilot service skipped', `${service.label} moved to ${service.nextDueAt.toISOString().slice(0, 10)}.`);
    res.json({ autopilot: safeAutopilot(profile) });
  } catch (error) { next(error); }
});

router.get('/properties/:propertyId/maintenance', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; const profile = await profileFor(found); res.json({ timezone: 'America/Phoenix', items: profile.autopilot.services.filter(service => service.enabled).map(service => ({ id: service.key, title: service.label, dueAt: service.nextDueAt, frequencyMonths: service.frequencyMonths, status: service.nextDueAt && service.nextDueAt < new Date() ? 'due' : 'upcoming' })) }); } catch (error) { next(error); } });
router.get('/properties/:propertyId/seasonal-recommendations', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; res.json({ region: 'Arizona', recommendations: arizonaRecommendations() }); } catch (error) { next(error); } });

router.get('/properties/:propertyId/passport', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; res.json(safePassport(await profileFor(found), found.property._id)); } catch (error) { next(error); } });
router.post('/properties/:propertyId/passport/entries', writes, async (req, res, next) => { try { const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return; const title = text(req.body?.title, 160); const value = text(req.body?.value, 1000); if (!title || !value) return res.status(400).json({ message: 'Title and value are required' }); const profile = await profileFor(found); profile.passportEntries.push({ category: text(req.body?.category, 30) || 'other', title, value, notes: text(req.body?.notes, 2000), createdBy: req.user.userId }); profile.history.push({ action: 'passport_entry_added', actorId: req.user.userId, summary: title }); await profile.save(); await activity(req, found, 'passport_updated', 'Property Passport updated', title); res.status(201).json(safePassport(profile, found.property._id)); } catch (error) { next(error); } });
router.post('/properties/:propertyId/passport/documents', writes, (req, res, next) => upload(req, res, error => error ? res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ message: error.message }) : next()), async (req, res, next) => {
  let storedId;
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    if (!req.file) return res.status(400).json({ message: 'A document is required' });
    if (!validFileSignature(req.file)) return res.status(400).json({ message: 'Document content does not match its file type' });
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' });
    const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
    const name = text(req.file.originalname, 180).replace(/[^a-zA-Z0-9._-]+/g, '_');
    storedId = await new Promise((resolve, reject) => { const stream = bucket.openUploadStream(`${Date.now()}-${crypto.randomBytes(5).toString('hex')}-${name}`, { metadata: { source: 'residential_passport', propertyId: String(found.property._id), uploadedBy: String(req.user.userId) } }); stream.once('error', reject); stream.once('finish', () => resolve(stream.id)); stream.end(req.file.buffer); });
    const profile = await profileFor(found);
    const category = text(req.body?.category, 30) || 'other';
    profile.passportDocuments.push({ category, title: text(req.body?.title, 160) || name, name, type: req.file.mimetype, size: req.file.size, fileId: storedId, uploadedBy: req.user.userId });
    profile.history.push({ action: 'passport_document_uploaded', actorId: req.user.userId, summary: name });
    await profile.save();
    if (category === 'proof_of_ownership') await Property.updateOne({ _id: found.property._id, 'ownershipVerification.status': { $ne: 'verified' } }, { $set: { 'ownershipVerification.status': 'pending_review' } });
    await activity(req, found, 'passport_document_uploaded', 'Property document added', name);
    res.status(201).json(safePassport(profile, found.property._id));
  } catch (error) { if (storedId && mongoose.connection.db) await new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).delete(storedId).catch(() => {}); next(error); }
});
router.get('/properties/:propertyId/passport/documents/:documentId', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; const profile = await ResidentialPropertyProfile.findOne({ propertyId: found.property._id }).lean(); const document = profile?.passportDocuments?.find(item => item.documentId === req.params.documentId); if (!document?.fileId || !ObjectId.isValid(String(document.fileId))) return res.status(404).json({ message: 'Document not found' }); if (!mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' }); res.set({ 'Content-Type': document.type, 'Content-Disposition': `inline; filename="${text(document.name, 180).replace(/[\r\n"\\]/g, '_')}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }); new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).openDownloadStream(new ObjectId(String(document.fileId))).on('error', next).pipe(res); } catch (error) { next(error); } });

router.get('/properties/:propertyId/home-records', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; res.json(safeHomeRecords(await profileFor(found))); } catch (error) { next(error); } });
router.post('/properties/:propertyId/home-records/systems', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    const type = text(req.body?.type, 60); const name = text(req.body?.name, 160);
    if (!type || !name) return res.status(400).json({ message: 'System type and name are required' });
    const installedAt = req.body?.installedAt ? new Date(req.body.installedAt) : undefined;
    const expectedLifeYears = req.body?.expectedLifeYears === '' || req.body?.expectedLifeYears == null ? undefined : Number(req.body.expectedLifeYears);
    if ((installedAt && Number.isNaN(installedAt.getTime())) || (expectedLifeYears !== undefined && (!Number.isFinite(expectedLifeYears) || expectedLifeYears < 1 || expectedLifeYears > 100))) return res.status(400).json({ message: 'Enter a valid installation date and expected life' });
    const profile = await profileFor(found);
    profile.homeSystems.push({ type, name, location: text(req.body?.location, 160), manufacturer: text(req.body?.manufacturer, 160), model: text(req.body?.model, 160), serialNumber: text(req.body?.serialNumber, 200), installedAt, expectedLifeYears, notes: text(req.body?.notes, 2000), createdBy: req.user.userId });
    profile.history.push({ action: 'home_system_added', actorId: req.user.userId, summary: `${type}: ${name}` });
    await profile.save(); await activity(req, found, 'home_system_added', 'Home system added', name);
    res.status(201).json(safeHomeRecords(profile));
  } catch (error) { next(error); }
});
router.delete('/properties/:propertyId/home-records/systems/:systemId', writes, async (req, res, next) => { try { const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return; const profile = await profileFor(found); const before = profile.homeSystems.length; profile.homeSystems = profile.homeSystems.filter(item => item.systemId !== req.params.systemId); if (profile.homeSystems.length === before) return res.status(404).json({ message: 'Home system not found' }); profile.warranties = profile.warranties.filter(item => item.systemId !== req.params.systemId); profile.history.push({ action: 'home_system_removed', actorId: req.user.userId, summary: 'Home system removed' }); await profile.save(); res.json(safeHomeRecords(profile)); } catch (error) { next(error); } });
router.post('/properties/:propertyId/home-records/warranties', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    const title = text(req.body?.title, 160); if (!title) return res.status(400).json({ message: 'Warranty title is required' });
    const startsAt = req.body?.startsAt ? new Date(req.body.startsAt) : undefined; const expiresAt = req.body?.expiresAt ? new Date(req.body.expiresAt) : undefined;
    if ((startsAt && Number.isNaN(startsAt.getTime())) || (expiresAt && Number.isNaN(expiresAt.getTime())) || (startsAt && expiresAt && startsAt > expiresAt)) return res.status(400).json({ message: 'Enter a valid warranty period' });
    const profile = await profileFor(found); const systemId = text(req.body?.systemId, 80);
    if (systemId && !profile.homeSystems.some(item => item.systemId === systemId)) return res.status(400).json({ message: 'Select a valid home system' });
    profile.warranties.push({ systemId, title, provider: text(req.body?.provider, 160), coverage: text(req.body?.coverage, 1000), startsAt, expiresAt, notes: text(req.body?.notes, 2000), createdBy: req.user.userId });
    profile.history.push({ action: 'warranty_added', actorId: req.user.userId, summary: title }); await profile.save(); await activity(req, found, 'warranty_added', 'Property warranty added', title);
    res.status(201).json(safeHomeRecords(profile));
  } catch (error) { next(error); }
});
router.delete('/properties/:propertyId/home-records/warranties/:warrantyId', writes, async (req, res, next) => { try { const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return; const profile = await profileFor(found); const before = profile.warranties.length; profile.warranties = profile.warranties.filter(item => item.warrantyId !== req.params.warrantyId); if (profile.warranties.length === before) return res.status(404).json({ message: 'Warranty not found' }); profile.history.push({ action: 'warranty_removed', actorId: req.user.userId, summary: 'Warranty removed' }); await profile.save(); res.json(safeHomeRecords(profile)); } catch (error) { next(error); } });
router.put('/properties/:propertyId/home-records/access', writes, async (req, res, next) => {
  try {
    const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return;
    const occupancyStatus = text(req.body?.occupancyStatus, 30); if (!['', 'owner_occupied', 'tenant_occupied', 'vacant', 'seasonal'].includes(occupancyStatus)) return res.status(400).json({ message: 'Select a valid occupancy status' });
    const profile = await profileFor(found);
    profile.accessProfile = { preferredEntrance: text(req.body?.preferredEntrance, 300), gateInstructions: text(req.body?.gateInstructions, 500), lockboxInstructions: text(req.body?.lockboxInstructions, 500), parkingInstructions: text(req.body?.parkingInstructions, 500), alarmInstructions: text(req.body?.alarmInstructions, 500), petInformation: text(req.body?.petInformation, 500), occupancyStatus, someoneUsuallyHome: req.body?.someoneUsuallyHome === true, accessibilityNotes: text(req.body?.accessibilityNotes, 1000), emergencyContactName: text(req.body?.emergencyContactName, 160), emergencyContactPhone: text(req.body?.emergencyContactPhone, 60), waterShutoffLocation: text(req.body?.waterShutoffLocation, 500), electricalPanelLocation: text(req.body?.electricalPanelLocation, 500), gasShutoffLocation: text(req.body?.gasShutoffLocation, 500), updatedAt: new Date(), updatedBy: req.user.userId };
    profile.history.push({ action: 'property_access_updated', actorId: req.user.userId, summary: 'Arrival and emergency information updated' }); await profile.save(); await activity(req, found, 'property_access_updated', 'Property access information updated', 'Arrival and emergency information was updated.');
    res.json(safeHomeRecords(profile));
  } catch (error) { next(error); }
});

router.get('/properties/:propertyId/utilities', async (req, res, next) => { try { const found = await scopedProperty(req, res); if (!found) return; const readings = await ResidentialUtilityReading.find({ propertyId: found.property._id, customerId: found.membership.customerId }).sort({ periodEnd: -1 }).limit(100).lean(); res.json({ data: readings.map(item => ({ id: String(item._id), utilityType: item.utilityType, periodStart: item.periodStart, periodEnd: item.periodEnd, usage: item.usage, unit: item.unit, cost: item.cost, notes: item.notes })) }); } catch (error) { next(error); } });
router.post('/properties/:propertyId/utilities', writes, async (req, res, next) => { try { const found = await scopedProperty(req, res, 'manageProperty'); if (!found) return; const start = new Date(req.body?.periodStart); const end = new Date(req.body?.periodEnd); const usage = Number(req.body?.usage); const cost = req.body?.cost === '' || req.body?.cost == null ? undefined : Number(req.body.cost); const allowedUnits = { electricity: 'kWh', water: 'gallons', gas: 'therms' }; const utilityType = text(req.body?.utilityType, 20); if (!allowedUnits[utilityType] || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end || !Number.isFinite(usage) || usage < 0 || usage > 100000000 || (cost !== undefined && (!Number.isFinite(cost) || cost < 0 || cost > 1000000))) return res.status(400).json({ message: 'Enter a valid utility type, period, usage, and bill amount' }); const reading = await ResidentialUtilityReading.create({ propertyId: found.property._id, customerId: found.membership.customerId, enteredBy: req.user.userId, utilityType, periodStart: start, periodEnd: end, usage, unit: allowedUnits[utilityType], cost, notes: text(req.body?.notes, 500) }); await activity(req, found, 'utility_reading_added', 'Utility reading added', `${utilityType}: ${usage} ${allowedUnits[utilityType]}`); res.status(201).json({ reading: { id: String(reading._id), utilityType, periodStart: start, periodEnd: end, usage, unit: allowedUnits[utilityType], cost: reading.cost, notes: reading.notes } }); } catch (error) { next(error); } });

router.get('/orders/:orderId/messages', async (req, res, next) => { try { const found = await scopedOrder(req, res); if (!found) return; const messages = await ResidentialMessage.find({ orderId: found.order._id, propertyId: found.property._id, status: 'sent' }).sort({ createdAt: 1 }).limit(200).lean(); res.json({ data: messages.map(item => ({ id: String(item._id), sender: item.senderType === 'client' ? 'You' : item.senderType === 'agent' ? 'Real estate agent' : item.senderType === 'vendor' ? 'Service professional' : 'SMPLfix team', body: redactContact(item.body), createdAt: item.createdAt })) }); } catch (error) { next(error); } });
router.get('/events', async (req, res) => {
  openEventStream(res); let closed = false; let lastEventId = '';
  const send = async () => {
    if (closed) return;
    try { const memberships = await PropertyMembership.find({ userId: req.user.userId, relationship: 'owner', status: 'active' }).select('customerId propertyId').lean(); const event = memberships.length ? await PortalSyncEvent.findOne({ targetPortals: 'residential', $or: [{ customerId: { $in: memberships.map(item => item.customerId) } }, { propertyId: { $in: memberships.map(item => item.propertyId) } }] }).sort({ occurredAt: -1 }).lean() : null; if (event && String(event._id) !== lastEventId) { lastEventId = String(event._id); res.write(`event: portal-sync\ndata: ${JSON.stringify(serializePortalEvent(event))}\n\n`); await markPortalEventDelivered(event.eventId, 'residential'); } else res.write(`: keep-alive ${Date.now()}\n\n`); } catch { res.write('event: portal-error\ndata: {}\n\n'); }
  };
  await send(); const timer = setInterval(send, 10000); timer.unref?.(); req.on('close', () => { closed = true; clearInterval(timer); });
});
router.post('/orders/:orderId/messages', writes, async (req, res, next) => {
  const found = await scopedOrder(req, res, 'requestService');
  if (!found) return;
  const body = text(req.body?.body, 3000);
  if (!body) return res.status(400).json({ message: 'Message is required' });
  const safeBody = redactContact(body);
  const session = await mongoose.startSession();
  let message;
  try {
    await session.withTransaction(async () => {
      [message] = await ResidentialMessage.create([{ orderId: found.order._id, propertyId: found.property._id, customerId: found.membership.customerId, senderUserId: req.user.userId, senderType: 'client', body: safeBody }], { session });
      const order = await Order.findOne({ _id: found.order._id, propertyId: found.property._id, customerId: found.membership.customerId }).session(session);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });
      order.notesHistory.push(buildNote(`Customer portal message:\n${safeBody}`, req));
      syncLegacyNotes(order);
      const agents = await RealEstateTransaction.find({ customerId: found.membership.customerId, propertyId: found.property._id, status: 'active', accessEndsAt: { $gt: new Date() }, 'permissions.message': true }).select('agentUserId').session(session).lean();
      const reference = order.requestReference || order.orderId;
      await Promise.all([
        order.save({ session }),
        PortalActivity.create([{ userId: req.user.userId, customerId: found.membership.customerId, propertyId: found.property._id, orderId: order._id, type: 'message_sent', title: 'Message sent through SMPLfix', summary: `Message added to ${reference}.` }], { session }),
        EmailOutbox.create([{ type: 'residential_order_message_alert', dedupeKey: `residential-message:${message._id}`, recipients: ['sales@smplfix.com'], orderId: order._id, payload: { requestReference: reference, orderReference: order.orderId, service: order.service, customerName: order.customer?.name || `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() || 'Customer', message: safeBody, portalMessageId: String(message._id) } }], { session }),
        agents.length ? Notification.insertMany(agents.map(item => ({ userId: item.agentUserId, title: 'New homeowner message', message: `A homeowner replied on ${reference}.`, type: 'order', priority: 'medium', actionUrl: '#requests', metadata: { orderId: order._id, propertyId: found.property._id } })), { session }) : Promise.resolve()
      ]);
    });
    await publishPortalEvent({ eventType: 'order_message_sent', sourcePortal: 'residential', targetPortals: ['crm', 'agent', 'vendor'], transactionId: found.order.transactionId || found.order.residentialRequest?.transactionId, orderId: found.order._id, customerId: found.membership.customerId, propertyId: found.property._id, actorUserId: req.user.userId, dedupeKey: `residential-message:${message._id}`, payload: { messageId: String(message._id), senderType: 'client', requestReference: found.order.requestReference || found.order.orderId } });
    res.status(201).json({ message: { id: String(message._id), sender: 'You', body: message.body, createdAt: message.createdAt }, staffNotificationQueued: true });
  } catch (error) { next(error); }
  finally { await session.endSession(); }
});

router.get('/notifications', async (req, res, next) => { try { const items = await Notification.find({ userId: req.user.userId }).sort({ createdAt: -1 }).limit(100).lean(); res.json({ data: items.map(safeNotification), unreadCount: items.filter(item => !item.isRead).length }); } catch (error) { next(error); } });
router.patch('/notifications/:notificationId/read', writes, async (req, res, next) => { try { if (!validId(req.params.notificationId)) return res.status(400).json({ message: 'Invalid notification id' }); const item = await Notification.findOneAndUpdate({ _id: req.params.notificationId, userId: req.user.userId }, { $set: { isRead: true } }, { new: true }).lean(); if (!item) return res.status(404).json({ message: 'Notification not found' }); res.json({ notification: safeNotification(item) }); } catch (error) { next(error); } });

router.get('/account', async (req, res, next) => {
  try {
    const profile = await accountFor(req);
    if (!profile) return res.status(404).json({ message: 'Residential account not found' });
    const [user, customer] = await Promise.all([
      User.findById(req.user.userId).select('email firstName lastName phone').lean(),
      Customer.findById(profile.customerId).lean()
    ]);
    if (!user || !customer) return res.status(404).json({ message: 'Residential customer record not found' });
    res.json({ account: serializeResidentialAccount({ user, customer, profile }), notificationPreferences: profile.notificationPreferences });
  } catch (error) { next(error); }
});

router.put('/account', writes, async (req, res, next) => {
  const parsed = parseResidentialAccount(req.body);
  if (parsed.errors.length) return res.status(400).json({ message: parsed.errors.join('. ') });
  const session = await mongoose.startSession();
  let response;
  try {
    await session.withTransaction(async () => {
      const profile = await accountFor(req, session);
      if (!profile) throw Object.assign(new Error('Residential account not found'), { status: 404 });
      const [user, customer] = await Promise.all([
        User.findOne({ _id: req.user.userId, role: 'residential', isActive: true }).session(session),
        Customer.findById(profile.customerId).session(session)
      ]);
      if (!user || !customer) throw Object.assign(new Error('Residential customer record not found'), { status: 404 });

      user.firstName = parsed.data.firstName;
      user.lastName = parsed.data.lastName;
      user.phone = parsed.data.phone;
      syncCustomerFromResidentialAccount(customer, parsed.data);
      profile.account.phone = parsed.data.phone;
      profile.account.preferredName = parsed.data.preferredName;
      const prefs = req.body?.notificationPreferences || {};
      for (const key of ['portal', 'email', 'upcomingVisits', 'jobUpdates', 'invoices', 'seasonalRecommendations']) {
        if (typeof prefs[key] === 'boolean') profile.notificationPreferences[key] = prefs[key];
      }

      await Promise.all([
        user.save({ session }),
        customer.save({ session }),
        profile.save({ session }),
        PortalActivity.create([{ userId: user._id, customerId: customer._id, type: 'account_settings_updated', title: 'Account settings updated', summary: 'The customer profile and notification preferences were updated.' }], { session })
      ]);
      response = { account: serializeResidentialAccount({ user, customer, profile }), notificationPreferences: profile.notificationPreferences };
    });
    invalidateDashboardStatsCache();
    res.json(response);
  } catch (error) { next(error); }
  finally { await session.endSession(); }
});
router.get('/referrals', async (req, res, next) => { try { const profile = await accountFor(req); if (!profile) return res.status(404).json({ message: 'Residential account not found' }); const referrals = profile.referrals.map(item => ({ id: item.referralId, displayName: item.displayName, status: item.status, rewardAmount: item.rewardAmount, createdAt: item.createdAt })); res.json({ referralCode: profile.referralCode, referralUrl: `/pages/signup.html?ref=${encodeURIComponent(profile.referralCode)}`, totals: { invited: referrals.length, joined: referrals.filter(item => ['joined', 'rewarded'].includes(item.status)).length, rewards: referrals.reduce((sum, item) => sum + Number(item.rewardAmount || 0), 0) }, history: referrals }); } catch (error) { next(error); } });

router.use((error, _req, res, _next) => { console.error('Residential feature error:', error?.name || 'Error', error?.message || ''); res.status(error.status || (['ValidationError', 'CastError'].includes(error.name) ? 400 : 500)).json({ message: error.message || 'Residential feature request failed' }); });

module.exports = router;
module.exports.AUTOPILOT_CONSENT = AUTOPILOT_CONSENT;
module.exports.arizonaRecommendations = arizonaRecommendations;
