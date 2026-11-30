const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { GridFSBucket, ObjectId } = require('mongodb');
const AgentInvitation = require('../models/AgentInvitation');
const AgentClientInvitation = require('../models/AgentClientInvitation');
const AgentReferralAttribution = require('../models/AgentReferralAttribution');
const AgentReferralLedger = require('../models/AgentReferralLedger');
const AgentAvailabilityRequest = require('../models/AgentAvailabilityRequest');
const AgentNotificationPreference = require('../models/AgentNotificationPreference');
const InspectionParseDraft = require('../models/InspectionParseDraft');
const Counter = require('../models/Counter');
const Customer = require('../models/Customer');
const CustomerInvoice = require('../models/CustomerInvoice');
const JobCompletion = require('../models/JobCompletion');
const Notification = require('../models/Notification');
const Order = require('../models/Order');
const OutgoingQuote = require('../models/OutgoingQuote');
const JobSchedule = require('../models/JobSchedule');
const PortalActivity = require('../models/PortalActivity');
const PortalSyncEvent = require('../models/PortalSyncEvent');
const Property = require('../models/Property');
const PropertyMembership = require('../models/PropertyMembership');
const RealEstateAgentProfile = require('../models/RealEstateAgentProfile');
const RealEstateTransaction = require('../models/RealEstateTransaction');
const ResidentialMessage = require('../models/ResidentialMessage');
const ResidentialPropertyProfile = require('../models/ResidentialPropertyProfile');
const User = require('../models/User');
const { calculateAccessExpiry, createInvitationToken, hashInvitationToken, membershipPermissions, propertyFingerprint, agentPermissions } = require('../utils/agentAccess');
const { redactContact, serializeAgentProfile, serializeClient, serializeClientInvitation, serializeMessage, serializeOrder, serializeProperty, serializeReferral, serializeTransaction } = require('../utils/agentSerializers');
const { sendAgentClientInvitationEmail } = require('../utils/emailService');
const { ensureAgentProfile } = require('../utils/agentProfileProvisioning');
const { buildPublicUrl } = require('../utils/publicAppUrl');
const { markPortalEventDelivered, publishPortalEvent, serializePortalEvent } = require('../utils/portalIntegration');
const { SERVICE_CATEGORIES } = require('../utils/residentialRequests');
const { deadlineRisk, median, validateAgentRequest } = require('../utils/agentRequests');
const { createOutgoingQuotePdf } = require('../utils/quotePdf');
const { createCustomerInvoicePdf } = require('../utils/invoicePdf');
const { createAgentTransactionPackagePdf } = require('../utils/agentTransactionPackage');
const VendorAvailabilitySlot = require('../models/VendorAvailabilitySlot');
const Vendor = require('../models/Vendor');
const { activeCompliance } = require('../utils/vendorLeadDistribution');
const { createAgentArchive } = require('../utils/agentArchive');
const { clientDocumentAllowed } = require('../utils/agentDocumentPolicy');
const { cancelledOrder, completedOrder, daysFromPhoenixToday, readinessFor, riskRank } = require('../utils/agentOverview');
const { publicContractorSnapshot, vendorContractorSnapshot } = require('../utils/vendorContractor');
const { notifyHomeownersOfAgentUpload } = require('../utils/agentNotifications');
const { publishPortalNotification } = require('../utils/agentNotifications');
const { homeownerOnboarding, publicOnboarding } = require('../utils/agentOnboarding');
const { parseInspectionDocument } = require('../utils/inspectionParser');
const { increment, observe } = require('../utils/agentPortalMetrics');
const { agentPilotAllows } = require('../utils/featureFlags');
const { recordPortalAudit } = require('../utils/portalAudit');

const router = express.Router();
router.use((req, res, next) => {
  const requestId = req.get('x-request-id') || crypto.randomUUID(); const started = Date.now();
  res.set('X-Request-ID', requestId);
  res.on('finish', () => { const route = req.route?.path || req.path; observe('agent_api_request', Date.now() - started, { method: req.method, route, status: res.statusCode }); if (res.statusCode >= 500) increment('agent_api_errors', { route: req.path, status: res.statusCode }); if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && res.statusCode < 500) recordPortalAudit(req, 'agent_portal_mutation', { entityType: 'AgentPortalRoute', entityId: route, metadata: { method: req.method, status: res.statusCode, requestId } }); });
  next();
});
router.use(async (req, res, next) => {
  try {
    if (!agentPilotAllows(req.user)) return res.status(403).json({ message: 'This account is not included in the current agent portal pilot' });
    const profile = await ensureAgentProfile(req.user.userId);
    if (!profile || profile.status !== 'active') return res.status(403).json({ message: 'An active, non-suspended agent profile is required' });
    next();
  } catch (error) { next(error); }
});
const FILE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const writes = rateLimit({ windowMs: 15 * 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false, keyGenerator: req => String(req.user.userId), message: { message: 'Too many agent portal updates. Please wait and try again.' } });
const upload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 10 * 1024 * 1024 }, fileFilter: (_req, file, done) => { const allowed = FILE_TYPES.has(String(file.mimetype || '').toLowerCase()); done(allowed ? null : new Error('Only PDF, JPG, PNG, and WebP files are allowed'), allowed); } }).single('document');
const requestUpload = multer({ storage: multer.memoryStorage(), limits: { files: 5, fileSize: 10 * 1024 * 1024 }, fileFilter: (_req, file, done) => { const allowed = FILE_TYPES.has(String(file.mimetype || '').toLowerCase()); done(allowed ? null : new Error('Only PDF, JPG, PNG, and WebP files are allowed'), allowed); } }).fields([{ name: 'inspectionReport', maxCount: 1 }, { name: 'supportingFiles', maxCount: 4 }]);
const validId = value => mongoose.Types.ObjectId.isValid(String(value || ''));
const clean = (value, max) => String(value || '').trim().slice(0, max);
const nowFilter = (userId, now = new Date()) => ({ agentUserId: userId, status: 'active', accessEndsAt: { $gt: now } });

function validFileSignature(file) {
  const buffer = file?.buffer || Buffer.alloc(0); const mime = String(file?.mimetype || '').toLowerCase();
  if (mime === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (mime === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  return false;
}

function uploadDocument(req, res, next) {
  upload(req, res, error => error ? res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ message: error.message }) : next());
}
function uploadRequestDocuments(req, res, next) {
  requestUpload(req, res, error => error ? res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ message: error.message }) : next());
}
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
const cursorQuery = value => validId(value) ? { _id: { $lt: value } } : {};
const pageSize = value => Math.min(100, Math.max(10, Number(value) || 50));

function invitationUrl(token) {
  return buildPublicUrl('/pages/agent-invitation.html', `invitation=${encodeURIComponent(token)}`);
}

async function deliverClientInvitation(invitation, profile, rawToken) {
  try {
    await sendAgentClientInvitationEmail({ recipients: [invitation.homeownerEmail], homeownerName: invitation.homeownerName, agentName: profile.displayName, brokerageName: profile.brokerageName, transactionLabel: invitation.transactionLabel, closeDate: invitation.closeDate, token: rawToken, expiresAt: invitation.expiresAt });
    invitation.deliveryStatus = 'sent'; invitation.sentAt = new Date(); invitation.deliveryError = undefined; invitation.history.push({ action: 'sent', actorId: invitation.agentUserId });
  } catch (error) {
    invitation.deliveryStatus = 'failed'; invitation.deliveryError = clean(error?.message, 1000); invitation.history.push({ action: 'delivery_failed', actorId: invitation.agentUserId, reason: 'Email delivery failed' });
  }
  await invitation.save();
}

async function activeMembership(transaction, userId, now = new Date(), session = null) {
  const query = PropertyMembership.findOne({ userId, propertyId: transaction.propertyId, customerId: transaction.customerId, relationship: 'agent', sourceTransactionId: transaction._id, status: 'active', 'permissions.view': true, startsAt: { $lte: now }, endsAt: { $gt: now } });
  if (session) query.session(session);
  return query.lean();
}

async function visibleTransactions(userId) {
  await expireAgentTransactions(userId);
  const transactions = await RealEstateTransaction.find(nowFilter(userId)).sort({ closeDate: 1 }).lean();
  if (!transactions.length) return [];
  const memberships = await PropertyMembership.find({
    userId, relationship: 'agent', sourceTransactionId: { $in: transactions.map(item => item._id) },
    status: 'active', 'permissions.view': true, startsAt: { $lte: new Date() }, endsAt: { $gt: new Date() }
  }).select('sourceTransactionId').lean();
  const allowed = new Set(memberships.map(item => String(item.sourceTransactionId)));
  return transactions.filter(item => allowed.has(String(item._id)));
}

const orderTransactionId = order => order?.transactionId || order?.residentialRequest?.transactionId;
const orderQueryForTransactions = transactions => {
  const ids = transactions.map(item => item._id);
  return { $or: [{ transactionId: { $in: ids } }, { 'residentialRequest.transactionId': { $in: ids } }] };
};
const orderQueryForTransaction = transaction => ({ $or: [{ transactionId: transaction._id }, { 'residentialRequest.transactionId': transaction._id }] });

function closingPlanFor(transaction, orders, onboarding = null) {
  const saved = new Map((transaction.closingChecklist || []).map(item => [item.key, item]));
  const repairs = transaction.repairItems || [];
  const activeOrders = orders.filter(item => !cancelledOrder(item));
  const derived = [
    ['property_connected', 'Homeowner and property connected', true, Boolean(transaction.acceptedAt)],
    ['inspection_reviewed', 'Inspection report reviewed', true, !transaction.documents?.length || repairs.length > 0],
    ['repairs_resolved', 'Inspection repair items resolved', true, repairs.every(item => ['resolved', 'waived'].includes(item.status))],
    ['service_work_complete', 'Service work completed', true, activeOrders.every(completedOrder)],
    ['documents_ready', 'Closing documents assembled', true, activeOrders.length > 0 && activeOrders.every(completedOrder)],
    ['homeowner_ready', 'Homeowner onboarding complete', true, onboarding ? onboarding.complete === true : Boolean(transaction.acceptedAt)],
    ['closing_date_confirmed', 'Closing date confirmed', true, Boolean(transaction.closeDate)]
  ].map(([key, label, required, complete]) => {
    const override = saved.get(key);
    // A saved decision is intentional and must win over the derived signal so
    // agents can reopen an automatically completed item for further review.
    const status = override?.status || (complete ? 'complete' : 'pending');
    return { key, label, required, status, note: override?.note || '', dueAt: override?.dueAt, completedAt: override?.completedAt || (status === 'complete' ? transaction.updatedAt : null) };
  });
  for (const item of transaction.closingChecklist || []) if (!derived.some(row => row.key === item.key)) derived.push({ key: item.key, label: item.label, required: item.required !== false, status: item.status, note: item.note || '', dueAt: item.dueAt, completedAt: item.completedAt });
  const required = derived.filter(item => item.required);
  const complete = required.filter(item => ['complete', 'waived'].includes(item.status));
  const days = daysFromPhoenixToday(transaction.closeDate);
  const reasons = [];
  const unresolved = repairs.filter(item => !['resolved', 'waived'].includes(item.status));
  if (days <= 7 && complete.length < required.length) reasons.push(`${required.length - complete.length} closing checklist item(s) remain`);
  if (unresolved.length) reasons.push(`${unresolved.length} inspection repair item(s) remain`);
  const now = new Date(); const overdueRepairs = unresolved.filter(item => item.dueAt && new Date(item.dueAt) < now);
  const overdueChecklist = derived.filter(item => item.status === 'pending' && item.dueAt && new Date(item.dueAt) < now);
  if (overdueRepairs.length) reasons.push(`${overdueRepairs.length} repair deadline(s) overdue`);
  if (overdueChecklist.length) reasons.push(`${overdueChecklist.length} checklist deadline(s) overdue`);
  const riskyOrder = orders.filter(item => ['critical', 'high'].includes(item.deadlineRisk?.level)).sort((a, b) => riskRank(a.deadlineRisk?.level) - riskRank(b.deadlineRisk?.level))[0];
  if (riskyOrder?.deadlineRisk?.reason) reasons.push(riskyOrder.deadlineRisk.reason);
  const urgentRepair = unresolved.some(item => ['high', 'critical'].includes(item.priority));
  const level = reasons.length && (days <= 2 || overdueRepairs.length || overdueChecklist.length) ? 'critical' : reasons.length && (days <= 7 || urgentRepair) ? 'high' : reasons.length ? 'watch' : 'on_track';
  return { checklist: derived, repairItems: repairs.map(item => ({ id: String(item._id), sourceDocumentId: item.sourceDocumentId, category: item.category, summary: item.summary, priority: item.priority || 'medium', status: item.status, orderId: item.orderId ? String(item.orderId) : null, dueAt: item.dueAt, resolutionNote: item.resolutionNote })), readiness: { completed: complete.length, total: required.length, percent: required.length ? Math.round((complete.length / required.length) * 100) : 100, label: complete.length === required.length ? 'Ready to close' : `${required.length - complete.length} closing item(s) remaining` }, risk: { level, reasons } };
}

async function recordTransactionRisk(transaction, risk) {
  const last = (transaction.riskHistory || []).at(-1);
  if (last?.level === risk.level && JSON.stringify(last.reasons || []) === JSON.stringify(risk.reasons || [])) return last;
  const event = { level: risk.level, reasons: risk.reasons || [], detectedAt: new Date() };
  await RealEstateTransaction.updateOne({ _id: transaction._id }, { $push: { riskHistory: { $each: [event], $slice: -50 } } });
  return event;
}

async function expireAgentTransactions(userId, now = new Date()) {
  const expired = await RealEstateTransaction.find({ agentUserId: userId, status: 'active', accessEndsAt: { $lte: now } }).select('_id customerId propertyId label accessEndsAt').lean();
  for (const item of expired) {
    const updated = await RealEstateTransaction.findOneAndUpdate({ _id: item._id, status: 'active', accessEndsAt: { $lte: now } }, { $set: { status: 'closed' }, $push: { accessHistory: { action: 'expired', actorId: userId, previousEndsAt: item.accessEndsAt, newEndsAt: item.accessEndsAt, reason: 'Transaction access expired automatically' } } }, { new: true }).lean();
    if (!updated) continue;
    await Promise.all([
      PropertyMembership.updateOne({ userId, sourceTransactionId: item._id, relationship: 'agent', status: 'active' }, { $set: { status: 'revoked', endsAt: item.accessEndsAt, revokedAt: now } }),
      PortalActivity.create({ userId, customerId: item.customerId, propertyId: item.propertyId, type: 'agent_access_expired', title: 'Transaction access archived', summary: item.label }),
      Notification.create({ userId, title: 'Transaction moved to history', message: `Access to ${item.label} expired at the transaction boundary. Protected records are no longer available.`, type: 'info', priority: 'medium', actionUrl: '#transactions', metadata: { transactionId: item._id } })
    ]);
  }
  return expired.length;
}

async function scopedTransaction(req, res, permission = 'viewStatus') {
  if (!validId(req.params.transactionId)) { res.status(400).json({ message: 'Invalid transaction id' }); return null; }
  const transaction = await RealEstateTransaction.findOne({ _id: req.params.transactionId, ...nowFilter(req.user.userId) }).lean();
  const membership = transaction ? await activeMembership(transaction, req.user.userId) : null;
  if (!transaction || transaction.permissions?.[permission] !== true || !membership || (permission === 'requestService' && membership.permissions?.requestService !== true)) { res.status(404).json({ message: 'Transaction not found' }); return null; }
  return transaction;
}

async function scopedOrder(req, res, permission = 'viewStatus') {
  if (!validId(req.params.orderId)) { res.status(400).json({ message: 'Invalid order id' }); return null; }
  const order = await Order.findById(req.params.orderId).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').lean();
  if (!order?.propertyId) { res.status(404).json({ message: 'Order not found' }); return null; }
  const transactionId = orderTransactionId(order);
  const transaction = transactionId ? await RealEstateTransaction.findOne({ _id: transactionId, ...nowFilter(req.user.userId), propertyId: order.propertyId, customerId: order.customerId, [`permissions.${permission}`]: true }).lean() : null;
  if (!transaction || !(await activeMembership(transaction, req.user.userId))) { res.status(404).json({ message: 'Order not found' }); return null; }
  return { order, transaction };
}

async function enrichOrders(orders, transactions = []) {
  if (!orders.length) return [];
  const orderIds = orders.map(item => item._id);
  const [quotes, schedules] = await Promise.all([
    OutgoingQuote.find({ orderId: { $in: orderIds }, status: 'sent' }).select('orderId quoteReference status customerDecisionStatus sentAt validUntil earliestAvailableDate revisionNumber').sort({ revisionNumber: -1 }).lean(),
    JobSchedule.find({ orderId: { $in: orderIds }, status: 'accepted' }).select('orderId status proposedStart proposedEnd timezone revisionNumber').sort({ revisionNumber: -1 }).lean()
  ]);
  const quoteMap = new Map(); const scheduleMap = new Map();
  quotes.forEach(item => { if (!quoteMap.has(String(item.orderId))) quoteMap.set(String(item.orderId), item); });
  schedules.forEach(item => { if (!scheduleMap.has(String(item.orderId))) scheduleMap.set(String(item.orderId), item); });
  const transactionMap = new Map(transactions.map(item => [String(item._id), item]));
  return orders.map(order => {
    const quote = quoteMap.get(String(order._id)); const confirmedSchedule = scheduleMap.get(String(order._id));
    const transaction = transactionMap.get(String(orderTransactionId(order))) || {};
    return serializeOrder(order, { quote, confirmedSchedule, deadlineRisk: deadlineRisk(order, transaction, quote, confirmedSchedule) });
  });
}

async function storeRequestFiles(files, transaction, userId) {
  const incoming = [...(files?.inspectionReport || []).map(file => ({ file, kind: 'inspection_report' })), ...(files?.supportingFiles || []).map(file => ({ file, kind: String(file.mimetype).startsWith('image/') ? 'supporting_photo' : 'supporting_document' }))];
  if (!incoming.length) return { documents: [], storedIds: [] };
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) throw Object.assign(new Error('File storage is not ready'), { status: 503 });
  if (incoming.some(item => !validFileSignature(item.file))) throw Object.assign(new Error('A document content signature does not match its file type'), { status: 400 });
  const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }); const documents = []; const storedIds = [];
  try {
    for (const item of incoming) {
      const name = clean(item.file.originalname, 180).replace(/[^a-zA-Z0-9._-]+/g, '_') || item.kind;
      const filename = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}-${name}`;
      const fileId = await new Promise((resolve, reject) => { const stream = bucket.openUploadStream(filename, { metadata: { source: 'agent_service_request', documentType: item.kind, transactionId: String(transaction._id), propertyId: String(transaction.propertyId), uploadedBy: String(userId), originalRetained: true } }); stream.once('error', reject); stream.once('finish', () => resolve(stream.id)); stream.end(item.file.buffer); });
      storedIds.push(fileId); documents.push({ documentId: crypto.randomUUID(), name, url: `/uploads/${encodeURIComponent(filename)}`, type: item.file.mimetype, size: item.file.size, storageProvider: 'gridfs', fileId, uploadedBy: String(userId), portalDocumentType: item.kind });
    }
    return { documents, storedIds };
  } catch (error) { await Promise.all(storedIds.map(fileId => bucket.delete(fileId).catch(() => {}))); throw error; }
}

function safePackageDocument(document, category, downloadUrl) {
  if (!document || document.status === 'archived') return null;
  const safe = { id: document.documentId, name: redactContact(document.title || document.name || 'Document'), category, type: document.type, size: document.size, version: document.version || 1, uploadedAt: document.uploadedAt, downloadUrl };
  Object.defineProperty(safe, '_fileId', { value: document.fileId, enumerable: false });
  return safe;
}

async function buildTransactionPackage(transaction) {
  const orders = await Order.find(orderQueryForTransaction(transaction)).select('_id orderId requestReference service description workflowStatus status documents createdAt completedAt scheduledStart scheduledEnd scheduleDate customerInvoiceId currentOutgoingQuoteId approvedOutgoingQuoteId vendor transactionId residentialRequest.transactionId').populate('vendor', 'name companyName legalBusinessName rocLicenseNumber rocNumber rocLicenseTypeClassification rocClassification').sort({ createdAt: 1 }).lean();
  const orderIds = orders.map(item => item._id);
  const [property, completions, quotes, invoices, passport] = await Promise.all([
    Property.findById(transaction.propertyId).select('label addressLine1 addressLine2 city state postalCode documents').lean(),
    JobCompletion.find({ orderId: { $in: orderIds }, status: 'completed' }).select('orderId completionReference completionNotes completedAt beforePhotos afterPhotos jobSnapshot').lean(),
    OutgoingQuote.find({ orderId: { $in: orderIds }, status: 'sent' }).select('orderId quoteReference revisionNumber status customerDecisionStatus customerSnapshot jobSnapshot scopeOfWork estimatedDuration earliestAvailableDate siteAccessRequired accessNotes exclusionsConditions customerTotal termsAndConditions legalDisclosure validUntil sentAt vendorSnapshot').sort({ revisionNumber: -1 }).lean(),
    CustomerInvoice.find({ orderId: { $in: orderIds } }).select('_id orderId invoiceNumber amount issuedAt dueDate terms companySnapshot customerSnapshot jobSnapshot quoteSnapshot contractorSnapshot snapshotHash').lean(),
    ResidentialPropertyProfile.findOne({ propertyId: transaction.propertyId, customerId: transaction.customerId }).select('passportDocuments').lean()
  ]);
  const orderMap = new Map(orders.map(item => [String(item._id), item]));
  const packageReference = `TXN-${String(transaction._id).slice(-8).toUpperCase()}`;
  const safeQuotes = quotes.map(quote => ({ id: String(quote._id), quoteReference: quote.quoteReference, orderId: String(quote.orderId), service: quote.jobSnapshot?.service || orderMap.get(String(quote.orderId))?.service, status: quote.status, decisionStatus: quote.customerDecisionStatus, clientTotal: quote.customerTotal, sentAt: quote.sentAt, validUntil: quote.validUntil, pdfUrl: `/api/agent/transactions/${transaction._id}/estimates/${quote._id}/pdf` }));
  const safeInvoices = invoices.map(invoice => { const order = orderMap.get(String(invoice.orderId)); const contractor = invoice.contractorSnapshot?.name ? invoice.contractorSnapshot : publicContractorSnapshot(vendorContractorSnapshot(order?.vendor)); return { id: String(invoice._id), invoiceNumber: invoice.invoiceNumber, orderId: String(invoice.orderId), service: invoice.jobSnapshot?.service || order?.service, clientTotal: invoice.amount, issuedAt: invoice.issuedAt, dueDate: invoice.dueDate, contractor, pdfUrl: `/api/agent/transactions/${transaction._id}/invoices/${invoice._id}/pdf` }; });
  const safeCompletions = completions.map(completion => {
    const order = orderMap.get(String(completion.orderId));
    const photos = phase => (completion[`${phase}Photos`] || []).filter(item => item.status !== 'archived').map(item => safePackageDocument(item, `${phase}_photo`, `/api/agent/transactions/${transaction._id}/completion-photos/${phase}/${encodeURIComponent(item.documentId)}`));
    return { id: String(completion._id), orderId: String(completion.orderId), orderReference: order?.orderId, completionReference: completion.completionReference, service: completion.jobSnapshot?.service || order?.service, completedAt: completion.completedAt, serviceNotes: redactContact(completion.completionNotes), beforePhotos: photos('before'), afterPhotos: photos('after') };
  });
  const documents = [];
  (transaction.documents || []).filter(Boolean).forEach(item => documents.push(safePackageDocument(item, item.portalDocumentType || 'transaction_document', `/api/agent/transactions/${transaction._id}/documents/${encodeURIComponent(item.documentId)}`)));
  (property?.documents || []).filter(clientDocumentAllowed).forEach(item => documents.push(safePackageDocument(item, item.complianceDocumentType || 'property_document', `/api/agent/transactions/${transaction._id}/property-documents/${encodeURIComponent(item.documentId)}`)));
  orders.forEach(order => (order.documents || []).filter(clientDocumentAllowed).forEach(item => documents.push(safePackageDocument(item, item.portalDocumentType || item.complianceDocumentType || 'order_document', `/api/agent/orders/${order._id}/documents/${encodeURIComponent(item.documentId)}`))));
  (passport?.passportDocuments || []).filter(clientDocumentAllowed).forEach(item => documents.push(safePackageDocument(item, item.category || 'property_passport', `/api/agent/transactions/${transaction._id}/passport-documents/${encodeURIComponent(item.documentId)}`)));
  const cleanDocuments = documents.filter(Boolean);
  const closingPlan = closingPlanFor(transaction, orders); const appointments = orders.filter(item => item.scheduledStart || item.scheduleDate).map(item => ({ service: item.service, startsAt: item.scheduledStart || item.scheduleDate, endsAt: item.scheduledEnd, status: item.workflowStatus || item.status }));
  return { packageReference, generatedAt: new Date(), transaction: { id: String(transaction._id), label: transaction.label, closeDate: transaction.closeDate, accessEndsAt: transaction.accessEndsAt }, property: { label: property?.label || 'Property', address: [property?.addressLine1, property?.addressLine2, property?.city, property?.state, property?.postalCode].filter(Boolean).join(', ') }, closing: { readiness: closingPlan.readiness, risk: closingPlan.risk, checklist: closingPlan.checklist, repairItems: closingPlan.repairItems, appointments }, estimates: safeQuotes, invoices: safeInvoices, completions: safeCompletions, documents: cleanDocuments, summary: { orders: orders.length, completedJobs: safeCompletions.length, estimates: safeQuotes.length, invoices: safeInvoices.length, documents: cleanDocuments.length + safeCompletions.reduce((sum, item) => sum + item.beforePhotos.length + item.afterPhotos.length, 0) }, pdfUrl: `/api/agent/transactions/${transaction._id}/package.pdf`, capabilities: { canDownload: true, canApproveEstimates: false, canManageBilling: false } };
}

async function buildTransactionWorkspace(transaction) {
  const [customer, property, rawOrders, onboarding, schedulingRequests] = await Promise.all([
    Customer.findById(transaction.customerId).select('_id name status').lean(),
    Property.findById(transaction.propertyId).lean(),
    Order.find(orderQueryForTransaction(transaction)).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').sort({ createdAt: -1 }).lean(),
    homeownerOnboarding(transaction),
    AgentAvailabilityRequest.find({ transactionId: transaction._id, agentUserId: transaction.agentUserId, status: { $in: ['requested', 'confirmed'] } }).populate('availabilitySlotId', 'serviceCategory startsAt endsAt status').sort({ createdAt: -1 }).limit(25).lean()
  ]);
  const orders = await enrichOrders(rawOrders, [transaction]);
  let messages = [];
  if (transaction.permissions?.message === true && rawOrders.length) {
    const rows = await ResidentialMessage.find({ orderId: { $in: rawOrders.map(item => item._id) }, propertyId: transaction.propertyId, customerId: transaction.customerId, status: 'sent' }).sort({ createdAt: 1 }).limit(500).lean();
    messages = rows.map(item => ({ orderId: String(item.orderId), ...serializeMessage(item) }));
  }
  const pkg = transaction.permissions?.viewDocuments === true ? await buildTransactionPackage(transaction) : null;
  const relevant = rawOrders.filter(item => !cancelledOrder(item));
  const packageReady = Boolean(pkg && relevant.length && relevant.every(completedOrder) && pkg.summary.completedJobs >= relevant.length && pkg.summary.invoices >= relevant.length);
  const open = orders.filter(item => !completedOrder(item) && !cancelledOrder(item));
  const highestRisk = open.slice().sort((left, right) => riskRank(left.deadlineRisk?.level) - riskRank(right.deadlineRisk?.level))[0]?.deadlineRisk || null;
  const closingPlan = closingPlanFor(transaction, orders, onboarding);
  const recordedRisk = await recordTransactionRisk(transaction, closingPlan.risk);
  const riskHistory = [...(transaction.riskHistory || [])];
  if (recordedRisk && !riskHistory.some(item => new Date(item.detectedAt).getTime() === new Date(recordedRisk.detectedAt).getTime())) riskHistory.push(recordedRisk);
  const maximumAccessEndsAt = calculateAccessExpiry(transaction.closeDate, 30);
  const pendingExtension = (transaction.accessExtensionRequests || []).find(item => item.status === 'pending');
  const appointments = orders.filter(item => item.scheduledStart).map(item => ({ id: item.id, orderId: item.id, service: item.service, startsAt: item.scheduledStart, endsAt: item.scheduledEnd, status: item.confirmedSchedule?.status || item.status, canRequestReschedule: item.capabilities?.canRequestReschedule === true }));
  const appointmentRequests = schedulingRequests.map(item => ({ id: String(item._id), orderId: item.orderId ? String(item.orderId) : null, status: item.status, service: item.availabilitySlotId?.serviceCategory, startsAt: item.availabilitySlotId?.startsAt, endsAt: item.availabilitySlotId?.endsAt, expiresAt: item.expiresAt, canCancel: item.status === 'requested' }));
  return {
    transaction: serializeTransaction(transaction, { customer, property }),
    readiness: closingPlan.readiness,
    deadlineRisk: closingPlan.risk.level === 'on_track' ? highestRisk : closingPlan.risk,
    closingPlan,
    riskHistory: riskHistory.slice(-10).reverse().map(item => ({ level: item.level, reasons: item.reasons || [], detectedAt: item.detectedAt, acknowledgedAt: item.acknowledgedAt })),
    appointments,
    appointmentRequests,
    workItems: orders,
    messages,
    documents: pkg ? { estimates: pkg.estimates, invoices: pkg.invoices, completions: pkg.completions, files: pkg.documents } : { estimates: [], invoices: [], completions: [], files: [] },
    package: pkg ? { ready: packageReady, summaryReady: true, packageReference: pkg.packageReference, summary: pkg.summary, pdfUrl: pkg.pdfUrl, zipUrl: pkg.pdfUrl.replace(/package\.pdf$/, 'package.zip') } : { ready: false, summaryReady: false },
    onboarding: publicOnboarding(onboarding),
    accessManagement: { status: transaction.status, accessEndsAt: transaction.accessEndsAt, maximumAccessEndsAt, permissions: transaction.permissions || {}, pendingExtensionRequest: pendingExtension ? { id: String(pendingExtension._id), requestedEndsAt: pendingExtension.requestedEndsAt, reason: pendingExtension.reason, requestedAt: pendingExtension.requestedAt } : null, canRequestExtension: !pendingExtension && maximumAccessEndsAt > transaction.accessEndsAt },
    capabilities: { canRequestService: transaction.permissions?.requestService === true, canMessage: transaction.permissions?.message === true, canViewDocuments: transaction.permissions?.viewDocuments === true, canUploadInspection: transaction.permissions?.uploadInspection === true, canApproveEstimates: false, canManageBilling: false }
  };
}

async function streamAgentDocument(document, res, next) {
  try {
    if (!document || document.status === 'archived' || !document.fileId || !ObjectId.isValid(String(document.fileId))) return res.status(404).json({ message: 'Document not found' });
    if (!mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' });
    const filename = clean(document.name || document.title || 'document', 180).replace(/[\r\n"\\]/g, '_');
    res.set({ 'Content-Type': document.type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).openDownloadStream(new ObjectId(String(document.fileId))).once('error', next).pipe(res);
  } catch (error) { next(error); }
}

router.post('/invitations/accept', writes, async (req, res, next) => {
  const rawToken = String(req.body?.token || '');
  if (rawToken.length < 32 || rawToken.length > 100) return res.status(400).json({ message: 'A valid invitation token is required' });
  const tokenHash = hashInvitationToken(rawToken);
  const session = await mongoose.startSession();
  try {
    let accepted;
    await session.withTransaction(async () => {
      const now = new Date();
      const invitation = await AgentInvitation.findOneAndUpdate(
        { tokenHash, agentUserId: req.user.userId, agentEmail: String(req.user.email).toLowerCase(), status: 'pending', expiresAt: { $gt: now } },
        { $set: { status: 'processing' } }, { new: true, session, select: '+tokenHash' }
      );
      if (!invitation) throw Object.assign(new Error('This invitation is invalid, expired, revoked, or already used'), { status: 410 });
      const transaction = await RealEstateTransaction.findOne({ _id: invitation.transactionId, agentUserId: req.user.userId, customerId: invitation.customerId, propertyId: invitation.propertyId, status: 'invited', accessEndsAt: { $gt: now } }).session(session);
      if (!transaction) throw Object.assign(new Error('This transaction access is no longer available'), { status: 410 });
      const owner = await PropertyMembership.exists({ propertyId: invitation.propertyId, customerId: invitation.customerId, relationship: 'owner', status: 'active' }).session(session);
      const property = await Property.exists({ _id: invitation.propertyId, ownerCustomerId: invitation.customerId, status: 'active' }).session(session);
      if (!owner || !property) throw Object.assign(new Error('The homeowner account or property is unavailable'), { status: 409 });
      await PropertyMembership.findOneAndUpdate(
        { userId: req.user.userId, propertyId: invitation.propertyId },
        { $set: { customerId: invitation.customerId, relationship: 'agent', permissions: membershipPermissions(transaction.permissions), status: 'active', startsAt: now, endsAt: transaction.accessEndsAt, revokedAt: null, sourceTransactionId: transaction._id, accessApprovedBy: invitation.createdBy }, $setOnInsert: { createdBy: invitation.createdBy } },
        { upsert: true, new: true, session, setDefaultsOnInsert: true }
      );
      transaction.status = 'active'; transaction.acceptedAt = now; transaction.accessHistory.push({ action: 'accepted', actorId: req.user.userId, newEndsAt: transaction.accessEndsAt }); await transaction.save({ session });
      invitation.status = 'accepted'; invitation.acceptedAt = now; invitation.acceptedBy = req.user.userId; invitation.history.push({ action: 'accepted', actorId: req.user.userId }); await invitation.save({ session });
      await AgentReferralAttribution.updateOne({ transactionId: transaction._id }, { $setOnInsert: { agentUserId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, source: 'agent_invitation', status: 'attributed', attributedAt: now } }, { upsert: true, session });
      await PortalActivity.create([{ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_access_accepted', title: 'Real estate agent access accepted', summary: `${transaction.label} access ends ${transaction.accessEndsAt.toISOString()}.` }], { session });
      accepted = transaction;
    });
    res.json({ transaction: serializeTransaction(accepted) });
  } catch (error) {
    if (error.status === 410) {
      const now = new Date();
      const expired = await AgentInvitation.findOneAndUpdate({ tokenHash, agentUserId: req.user.userId, status: 'pending', expiresAt: { $lte: now } }, { $set: { status: 'expired' }, $push: { history: { action: 'expired', actorId: req.user.userId } } }, { new: true });
      if (expired) await RealEstateTransaction.updateOne({ _id: expired.transactionId, status: 'invited' }, { $set: { status: 'closed', accessEndsAt: now }, $push: { accessHistory: { action: 'expired', actorId: req.user.userId, newEndsAt: now } } });
    }
    next(error);
  } finally { await session.endSession(); }
});

router.get('/me', async (req, res, next) => {
  try {
    const profile = await ensureAgentProfile(req.user.userId);
    if (!profile) return res.status(403).json({ message: 'An approved active agent account is required' });
    if (profile.status !== 'active') return res.status(403).json({ message: 'Agent profile is suspended. Please contact SMPLfix support.' });
    res.set('Cache-Control', 'no-store').json({ agent: serializeAgentProfile(profile, req.user) });
  } catch (error) { next(error); }
});

router.patch('/me', writes, async (req, res, next) => {
  const firstName = clean(req.body?.firstName, 80); const lastName = clean(req.body?.lastName, 80);
  const phone = clean(req.body?.phone, 40); const brokerageName = clean(req.body?.brokerageName, 180); const licenseNumber = clean(req.body?.licenseNumber, 80);
  if (!firstName || !lastName || !phone || !brokerageName || !licenseNumber) return res.status(400).json({ message: 'First name, last name, phone, brokerage, and license number are required to complete your agent profile' });
  if (!/^[0-9+().\-\s]{7,40}$/.test(phone)) return res.status(400).json({ message: 'Enter a valid phone number' });
  const session = await mongoose.startSession();
  try {
    let user; let profile;
    await session.withTransaction(async () => {
      user = await User.findOneAndUpdate({ _id: req.user.userId, role: 'real_estate_agent', isActive: true }, { $set: { firstName, lastName, phone } }, { new: true, runValidators: true, session });
      if (!user) throw Object.assign(new Error('Active agent account not found'), { status: 404 });
      profile = await RealEstateAgentProfile.findOneAndUpdate({ userId: user._id, status: 'active' }, { $set: { displayName: `${firstName} ${lastName}`.trim(), brokerageName, licenseNumber } }, { new: true, runValidators: true, session });
      if (!profile) throw Object.assign(new Error('Active agent profile not found'), { status: 404 });
      await PortalActivity.create([{ userId: user._id, type: 'agent_profile_updated', title: 'Agent profile updated', summary: 'Contact, brokerage, and license details were updated.' }], { session });
    });
    await recordPortalAudit(req, 'agent_profile_updated', { entityType: 'RealEstateAgentProfile', entityId: profile._id });
    res.set('Cache-Control', 'no-store').json({ agent: serializeAgentProfile(profile, user) });
  } catch (error) { next(error); } finally { await session.endSession(); }
});

router.patch('/onboarding', writes, async (req, res, next) => {
  try {
    const action = clean(req.body?.action, 30);
    if (!['viewed', 'dismissed', 'restart'].includes(action)) return res.status(400).json({ message: 'A valid onboarding action is required' });
    const now = new Date();
    const update = action === 'restart'
      ? { $set: { 'onboarding.status': 'in_progress', 'onboarding.lastSeenAt': now }, $unset: { 'onboarding.dismissedAt': 1, 'onboarding.completedAt': 1 } }
      : { $set: { 'onboarding.lastSeenAt': now, ...(action === 'dismissed' ? { 'onboarding.dismissedAt': now } : {}) } };
    const profile = await RealEstateAgentProfile.findOneAndUpdate({ userId: req.user.userId, status: 'active' }, update, { new: true, runValidators: true });
    if (!profile) return res.status(404).json({ message: 'Active agent profile not found' });
    await recordPortalAudit(req, `agent_onboarding_${action}`, { entityType: 'RealEstateAgentProfile', entityId: profile._id });
    res.set('Cache-Control', 'no-store').json({ onboarding: serializeAgentProfile(profile, req.user).onboarding });
  } catch (error) { next(error); }
});

router.get('/client-invitations', async (req, res, next) => {
  try {
    const now = new Date();
    await AgentClientInvitation.updateMany({ agentUserId: req.user.userId, status: 'pending', expiresAt: { $lte: now } }, { $set: { status: 'expired' }, $push: { history: { action: 'expired', occurredAt: now } } });
    const status = ['pending', 'accepted', 'expired', 'revoked'].includes(req.query.status) ? req.query.status : null;
    const limit = pageSize(req.query.limit); const invitations = await AgentClientInvitation.find({ agentUserId: req.user.userId, ...(status ? { status } : {}), ...cursorQuery(req.query.cursor) }).sort({ _id: -1 }).limit(limit + 1).lean();
    const hasMore = invitations.length > limit; const page = invitations.slice(0, limit); const data = page.map(item => serializeClientInvitation(item));
    res.json({ data, nextCursor: hasMore ? String(page[page.length - 1]._id) : null });
  } catch (error) { next(error); }
});

router.get('/client-invitation-properties', async (req, res, next) => {
  try {
    const memberships = await PropertyMembership.find({ userId: req.user.userId, relationship: 'agent' }).select('propertyId').lean();
    const properties = await Property.find({ _id: { $in: memberships.map(item => item.propertyId) }, status: 'active' }).lean();
    res.json({ data: properties.map(serializeProperty) });
  } catch (error) { next(error); }
});

router.post('/client-invitations', writes, async (req, res, next) => {
  try {
    const homeownerEmail = clean(req.body?.homeownerEmail, 254).toLowerCase();
    if (!validEmail(homeownerEmail)) return res.status(400).json({ message: 'A valid homeowner email is required' });
    const closeDate = clean(req.body?.closeDate, 10); const graceDays = req.body?.accessRule === 'close_plus_days' ? Number(req.body?.graceDays || 0) : 0; const accessEndsAt = calculateAccessExpiry(closeDate, graceDays);
    if (!accessEndsAt || accessEndsAt <= new Date()) return res.status(400).json({ message: 'A future close date is required' });
    const profile = await RealEstateAgentProfile.findOne({ userId: req.user.userId, status: 'active' });
    if (!profile) return res.status(409).json({ message: 'An active agent profile is required' });
    let existingProperty; let existingCustomerId; let proposedProperty;
    if (req.body?.existingPropertyId) {
      if (!validId(req.body.existingPropertyId)) return res.status(400).json({ message: 'The selected property is unavailable' });
      const priorMembership = await PropertyMembership.findOne({ userId: req.user.userId, propertyId: req.body.existingPropertyId, relationship: 'agent' }).lean();
      existingProperty = priorMembership ? await Property.findOne({ _id: req.body.existingPropertyId, ownerCustomerId: priorMembership.customerId, status: 'active' }).lean() : null;
      const customer = existingProperty ? await Customer.findById(existingProperty.ownerCustomerId).select('email emails').lean() : null;
      const customerEmails = [customer?.email, ...(customer?.emails || []).map(item => item.address)].filter(Boolean).map(value => String(value).toLowerCase());
      if (!existingProperty || !customerEmails.includes(homeownerEmail)) return res.status(409).json({ message: 'The selected property cannot be invited with this email' });
      const currentlyLinked = await PropertyMembership.exists({ userId: req.user.userId, propertyId: existingProperty._id, relationship: 'agent', status: 'active', endsAt: { $gt: new Date() } });
      if (currentlyLinked) return res.status(409).json({ message: 'This property is already linked to your active portfolio' });
      existingCustomerId = existingProperty.ownerCustomerId;
      proposedProperty = { label: existingProperty.label, addressLine1: existingProperty.addressLine1, addressLine2: existingProperty.addressLine2, city: existingProperty.city, state: existingProperty.state, postalCode: existingProperty.postalCode, propertyType: existingProperty.propertyType };
    } else {
      proposedProperty = { label: clean(req.body?.property?.label, 120) || 'Transaction property', addressLine1: clean(req.body?.property?.addressLine1, 240), addressLine2: clean(req.body?.property?.addressLine2, 240), city: clean(req.body?.property?.city, 120), state: clean(req.body?.property?.state, 80) || 'AZ', postalCode: clean(req.body?.property?.postalCode, 24), propertyType: clean(req.body?.property?.propertyType, 80) };
      if (!proposedProperty.addressLine1 || !proposedProperty.city || !proposedProperty.state || !proposedProperty.postalCode) return res.status(400).json({ message: 'A complete proposed property address is required' });
    }
    const fingerprint = existingProperty ? `property:${existingProperty._id}` : `address:${propertyFingerprint(proposedProperty)}`;
    await AgentClientInvitation.updateMany({ agentUserId: req.user.userId, homeownerEmail, propertyFingerprint: fingerprint, status: 'pending', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' }, $push: { history: { action: 'expired' } } });
    const duplicate = await AgentClientInvitation.exists({ agentUserId: req.user.userId, homeownerEmail, propertyFingerprint: fingerprint, status: { $in: ['pending', 'processing'] }, expiresAt: { $gt: new Date() } });
    if (duplicate) return res.status(409).json({ message: 'A pending invitation already exists for this homeowner and property' });
    const rawToken = createInvitationToken(); const expiresAt = new Date(Date.now() + Math.min(14, Math.max(1, Number(req.body?.expiresInDays) || 7)) * 86400000); const shouldEmail = req.body?.delivery === 'email';
    const invitation = await AgentClientInvitation.create({ tokenHash: hashInvitationToken(rawToken), agentUserId: req.user.userId, homeownerEmail, homeownerName: clean(req.body?.homeownerName, 160), existingCustomerId, existingPropertyId: existingProperty?._id, proposedProperty, propertyFingerprint: fingerprint, transactionLabel: clean(req.body?.transactionLabel, 180) || proposedProperty?.label || existingProperty?.label || existingProperty?.addressLine1 || 'Property transaction', closeDate: new Date(`${closeDate}T07:00:00.000Z`), accessRule: req.body?.accessRule === 'close_plus_days' ? 'close_plus_days' : 'at_close', graceDays, accessEndsAt, permissions: agentPermissions(req.body?.permissions), status: 'pending', expiresAt, deliveryStatus: shouldEmail ? 'pending' : 'copy_only', createdBy: req.user.userId, history: [{ action: 'created', actorId: req.user.userId }] });
    await PortalActivity.create({ userId: req.user.userId, type: 'client_invitation_created', title: 'Homeowner invitation created', summary: `${invitation.transactionLabel} invitation created for ${homeownerEmail}.` });
    const homeowner = await User.findOne({ email: homeownerEmail, role: 'residential', isActive: true }).select('_id').lean();
    if (homeowner) await Notification.create({ userId: homeowner._id, title: 'Agent invitation ready to review', message: `${profile.displayName} invited you to connect a property transaction. Sign in to review the permission scope.`, type: 'info', actionUrl: '/pages/agent-invitation.html', metadata: { invitationId: invitation._id } });
    if (shouldEmail) await deliverClientInvitation(invitation, profile, rawToken);
    res.status(201).json({ invitation: serializeClientInvitation(invitation), inviteUrl: invitationUrl(rawToken) });
  } catch (error) { next(error); }
});

router.post('/client-invitations/:invitationId/resend', writes, async (req, res, next) => {
  try {
    if (!validId(req.params.invitationId)) return res.status(400).json({ message: 'Invalid invitation id' });
    const profile = await RealEstateAgentProfile.findOne({ userId: req.user.userId, status: 'active' });
    if (!profile) return res.status(409).json({ message: 'An active agent profile is required' });
    const rawToken = createInvitationToken(); const expiresAt = new Date(Date.now() + 7 * 86400000);
    const invitation = await AgentClientInvitation.findOneAndUpdate({ _id: req.params.invitationId, agentUserId: req.user.userId, status: 'pending' }, { $set: { tokenHash: hashInvitationToken(rawToken), expiresAt, deliveryStatus: 'pending' } }, { new: true }).select('+deliveryError');
    if (!invitation) return res.status(404).json({ message: 'Pending invitation not found' });
    await deliverClientInvitation(invitation, profile, rawToken);
    res.json({ invitation: serializeClientInvitation(invitation), inviteUrl: invitationUrl(rawToken) });
  } catch (error) { next(error); }
});

router.post('/client-invitations/:invitationId/revoke', writes, async (req, res, next) => {
  try {
    if (!validId(req.params.invitationId)) return res.status(400).json({ message: 'Invalid invitation id' }); const reason = clean(req.body?.reason, 1000) || 'Revoked by inviting agent'; const now = new Date();
    const invitation = await AgentClientInvitation.findOneAndUpdate({ _id: req.params.invitationId, agentUserId: req.user.userId, status: 'pending' }, { $set: { status: 'revoked', revokedAt: now, revokedBy: req.user.userId, revocationReason: reason }, $push: { history: { action: 'revoked', actorId: req.user.userId, reason } } }, { new: true }).lean();
    if (!invitation) return res.status(404).json({ message: 'Pending invitation not found' });
    await PortalActivity.create({ userId: req.user.userId, type: 'client_invitation_revoked', title: 'Homeowner invitation revoked', summary: invitation.transactionLabel });
    res.json({ invitation: serializeClientInvitation(invitation) });
  } catch (error) { next(error); }
});

router.get('/portfolio', async (req, res, next) => {
  try {
    const valid = await visibleTransactions(req.user.userId);
    if (!valid.length) return res.json({ data: [], summary: { clients: 0, properties: 0, closingWithinSevenDays: 0, atRisk: 0, ready: 0, accessExpiringWithinSevenDays: 0 } });
    const [customers, properties, rawOrders] = await Promise.all([
      Customer.find({ _id: { $in: valid.map(item => item.customerId) } }).select('_id name status').lean(),
      Property.find({ _id: { $in: valid.map(item => item.propertyId) } }).lean(),
      Order.find(orderQueryForTransactions(valid)).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').sort({ createdAt: -1 }).lean()
    ]);
    const orders = await enrichOrders(rawOrders, valid); const now = new Date();
    const customerMap = new Map(customers.map(item => [String(item._id), item])); const propertyMap = new Map(properties.map(item => [String(item._id), item]));
    const transactionMap = new Map(valid.map(item => [String(item._id), item]));
    const rawOrderMap = new Map(rawOrders.map(item => [String(item._id), item])); const ordersByTransaction = new Map(valid.map(item => [String(item._id), []]));
    orders.forEach(order => { const raw = rawOrderMap.get(String(order.id)); const transaction = raw ? transactionMap.get(String(orderTransactionId(raw))) : null; if (transaction) ordersByTransaction.get(String(transaction._id)).push(order); });
    const data = valid.map(item => {
      const transaction = serializeTransaction(item, { customer: customerMap.get(String(item.customerId)), property: propertyMap.get(String(item.propertyId)) });
      const transactionOrders = ordersByTransaction.get(String(item._id)) || []; const activeOrders = transactionOrders.filter(order => !completedOrder(order) && !cancelledOrder(order));
      const riskOrders = activeOrders.filter(order => ['critical', 'high'].includes(order.deadlineRisk?.level)); const closingPlan = closingPlanFor(item, transactionOrders); const readiness = closingPlan.readiness;
      const nextAppointment = activeOrders.filter(order => order.scheduledStart && new Date(order.scheduledStart) > now).sort((a, b) => new Date(a.scheduledStart) - new Date(b.scheduledStart))[0];
      return { ...transaction, portfolio: { readiness, closingRisk: closingPlan.risk, openWorkItems: activeOrders.length, atRiskItems: Math.max(riskOrders.length, ['high', 'critical'].includes(closingPlan.risk.level) ? 1 : 0), completedWorkItems: transactionOrders.filter(completedOrder).length, totalWorkItems: transactionOrders.filter(order => !cancelledOrder(order)).length, accessDaysRemaining: daysFromPhoenixToday(item.accessEndsAt, now), nextAppointment: nextAppointment ? { orderId: nextAppointment.id, service: nextAppointment.service, startsAt: nextAppointment.scheduledStart, endsAt: nextAppointment.scheduledEnd } : null, lastUpdatedAt: item.updatedAt } };
    });
    res.json({ data, summary: { clients: new Set(valid.map(item => String(item.customerId))).size, properties: data.length, closingWithinSevenDays: data.filter(item => item.daysUntilClose >= 0 && item.daysUntilClose <= 7).length, atRisk: data.filter(item => item.portfolio.atRiskItems > 0).length, ready: data.filter(item => item.portfolio.readiness?.percent === 100).length, accessExpiringWithinSevenDays: data.filter(item => item.portfolio.accessDaysRemaining >= 0 && item.portfolio.accessDaysRemaining <= 7).length } });
  } catch (error) { next(error); }
});

router.get('/overview', async (req, res, next) => {
  try {
    const now = new Date();
    const transactions = await visibleTransactions(req.user.userId);
    await AgentClientInvitation.updateMany(
      { agentUserId: req.user.userId, status: 'pending', expiresAt: { $lte: now } },
      { $set: { status: 'expired' }, $push: { history: { action: 'expired', occurredAt: now } } }
    );
    const transactionIds = transactions.map(item => item._id);
    const [profile, pendingInvitations, activity, unreadNotifications, pendingDocumentReviews, pendingSchedulingRequests, hasServiceRequest] = await Promise.all([
      RealEstateAgentProfile.findOne({ userId: req.user.userId }).lean(),
      AgentClientInvitation.find({ agentUserId: req.user.userId, status: 'pending', expiresAt: { $gt: now } }).sort({ expiresAt: 1 }).limit(8).lean(),
      PortalActivity.find({ userId: req.user.userId }).sort({ occurredAt: -1, createdAt: -1 }).limit(8).lean(),
      Notification.countDocuments({ userId: req.user.userId, isRead: { $ne: true } }),
      transactionIds.length ? InspectionParseDraft.find({ agentUserId: req.user.userId, transactionId: { $in: transactionIds }, status: 'draft' }).sort({ createdAt: -1 }).limit(8).lean() : [],
      transactionIds.length ? AgentAvailabilityRequest.find({ agentUserId: req.user.userId, transactionId: { $in: transactionIds }, status: 'requested', expiresAt: { $gt: now } }).sort({ expiresAt: 1 }).limit(8).lean() : [],
      transactionIds.length ? Order.exists(orderQueryForTransactions(transactions)) : false
    ]);
    const serializedProfile = serializeAgentProfile(profile || {}, req.user);
    const setupSteps = [
      { id: 'profile', label: 'Complete your agent profile', complete: serializedProfile.profileCompletion.complete, action: { kind: 'route', route: 'account', label: 'Complete profile' } },
      { id: 'invite', label: 'Invite your first homeowner', complete: pendingInvitations.length > 0 || transactions.length > 0, action: { kind: 'invite', label: 'Invite homeowner' } },
      { id: 'transaction', label: 'Connect your first property', complete: transactions.length > 0, action: { kind: 'route', route: 'portfolio', label: 'View portfolio' } },
      { id: 'request', label: 'Create your first service request', complete: Boolean(hasServiceRequest), action: { kind: 'route', route: transactions.length ? 'requests' : 'portfolio', label: transactions.length ? 'Create request' : 'Connect property first' } }
    ];
    const completedSteps = setupSteps.filter(item => item.complete).map(item => item.id);
    const setupComplete = completedSteps.length === setupSteps.length;
    const onboardingStatus = setupComplete ? 'completed' : completedSteps.length ? 'in_progress' : 'not_started';
    if (profile && (profile.onboarding?.status !== onboardingStatus || completedSteps.some(step => !profile.onboarding?.completedSteps?.includes(step)))) {
      await RealEstateAgentProfile.updateOne({ _id: profile._id }, { $set: { 'onboarding.status': onboardingStatus, 'onboarding.completedSteps': completedSteps, ...(setupComplete && !profile.onboarding?.completedAt ? { 'onboarding.completedAt': now } : {}) } });
    }
    const quickActions = [
      { id: 'invite', label: 'Invite homeowner', description: 'Connect a client and property', kind: 'invite', enabled: true },
      { id: 'request', label: 'New service request', description: 'Coordinate work for a transaction', kind: 'route', route: 'requests', enabled: transactions.length > 0 },
      { id: 'document', label: 'Upload document', description: 'Add an inspection or closing file', kind: 'route', route: 'documents', enabled: transactions.length > 0 },
      { id: 'referral', label: 'Copy referral code', description: 'Share your agent referral code', kind: 'copy_referral', enabled: Boolean(profile?.referralCode) }
    ];
    const baseActionItems = [];
    if (!serializedProfile.profileCompletion.complete) baseActionItems.push({ id: 'setup:profile', type: 'setup', severity: 'watch', title: 'Complete your agent profile', context: 'Add the missing professional details', reason: `${serializedProfile.profileCompletion.missingFields.length} field${serializedProfile.profileCompletion.missingFields.length === 1 ? '' : 's'} remaining`, action: { kind: 'route', route: 'account', label: 'Complete profile' } });
    pendingInvitations.slice(0, 3).forEach(invitation => baseActionItems.push({ id: `invitation:${invitation._id}`, type: 'invitation', severity: 'watch', title: 'Homeowner invitation pending', context: invitation.transactionLabel, reason: `Expires ${invitation.expiresAt.toISOString()}`, deadline: invitation.expiresAt, action: { kind: 'route', route: 'portfolio', label: 'Review invitation' } }));
    pendingDocumentReviews.slice(0, 3).forEach(draft => baseActionItems.push({ id: `document:${draft._id}`, type: 'document_review', severity: 'high', transactionId: String(draft.transactionId), title: 'Review inspection extraction', context: `${draft.items?.length || 0} extracted item${draft.items?.length === 1 ? '' : 's'}`, reason: 'Human review is required before using extracted findings', action: { kind: 'route', route: 'documents', label: 'Review document' } }));
    if (unreadNotifications > 0) baseActionItems.push({ id: 'notifications:unread', type: 'notification', severity: 'watch', title: `${unreadNotifications} unread update${unreadNotifications === 1 ? '' : 's'}`, context: 'Messages and transaction notifications', reason: 'Review recent portal updates', action: { kind: 'route', route: 'notifications', label: 'View updates' } });
    if (!transactions.length) {
      return res.json({
        generatedAt: now.toISOString(), refreshAfterSeconds: 60, serviceCategories: SERVICE_CATEGORIES,
        summary: { activeTransactions: 0, actionsDue: baseActionItems.length, closingWithinSevenDays: 0, openWorkItems: 0, atRiskItems: 0, upcomingVisits: 0, unreadUpdates: unreadNotifications },
        setupProgress: { completed: completedSteps.length, total: setupSteps.length, complete: setupComplete, status: onboardingStatus, dismissedAt: profile?.onboarding?.dismissedAt, steps: setupSteps },
        quickActions, signals: { pendingInvitations: pendingInvitations.length, pendingDocumentReviews: 0, pendingSchedulingRequests: 0 },
        actionItems: baseActionItems, priorities: [], closings: [], appointments: [], deadlines: [], openWorkItems: [],
        activity: activity.map(item => ({ id: String(item._id), type: item.type, title: redactContact(item.title), summary: redactContact(item.summary), occurredAt: item.occurredAt || item.createdAt })),
        unreadNotificationCount: unreadNotifications
      });
    }

    const [customers, properties, rawOrders] = await Promise.all([
      Customer.find({ _id: { $in: transactions.map(item => item.customerId) } }).select('_id name status').lean(),
      Property.find({ _id: { $in: transactions.map(item => item.propertyId) } }).lean(),
      Order.find(orderQueryForTransactions(transactions)).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').sort({ createdAt: -1 }).lean()
    ]);
    const enrichedOrders = await enrichOrders(rawOrders, transactions);
    const customerMap = new Map(customers.map(item => [String(item._id), item]));
    const propertyMap = new Map(properties.map(item => [String(item._id), item]));
    const transactionMap = new Map(transactions.map(item => [String(item._id), item]));
    const rawOrderMap = new Map(rawOrders.map(item => [String(item._id), item]));
    const safeTransactions = transactions.map(item => serializeTransaction(item, { customer: customerMap.get(String(item.customerId)), property: propertyMap.get(String(item.propertyId)) }));
    const safeTransactionMap = new Map(safeTransactions.map(item => [item.id, item]));
    const ordersByTransaction = new Map(transactions.map(item => [String(item._id), []]));
    const transactionByOrder = new Map();
    enrichedOrders.forEach(order => {
      const raw = rawOrderMap.get(String(order.id));
      const transaction = raw ? transactionMap.get(String(orderTransactionId(raw))) : null;
      if (transaction) { transactionByOrder.set(String(order.id), transaction); ordersByTransaction.get(String(transaction._id)).push(order); }
    });

    const openOrders = enrichedOrders.filter(order => !completedOrder(order) && !cancelledOrder(order));
    const atRiskOrders = openOrders.filter(order => ['critical', 'high'].includes(order.deadlineRisk?.level));
    const upcomingOrders = openOrders.filter(order => order.scheduledStart && new Date(order.scheduledStart) > now)
      .sort((left, right) => new Date(left.scheduledStart) - new Date(right.scheduledStart));
    const transactionForOrder = order => transactionByOrder.get(String(order.id));
    const safeForOrder = order => safeTransactionMap.get(String(transactionForOrder(order)?._id));
    const actionForOrder = order => ({ kind: 'message', route: `#requests?order=${encodeURIComponent(order.id)}`, label: 'Open work item' });
    const openWorkItems = openOrders.slice().sort((left, right) => riskRank(left.deadlineRisk?.level) - riskRank(right.deadlineRisk?.level) || new Date(left.deadlineRisk?.deadline || 8640000000000000) - new Date(right.deadlineRisk?.deadline || 8640000000000000)).map(order => {
      const transaction = safeForOrder(order);
      return { ...order, transaction: transaction ? { id: transaction.id, label: transaction.label, closeDate: transaction.closeDate, daysUntilClose: daysFromPhoenixToday(transaction.closeDate, now) } : null, action: actionForOrder(order) };
    });
    const closings = safeTransactions.map(transaction => {
      const orders = ordersByTransaction.get(transaction.id) || [];
      const open = orders.filter(order => !completedOrder(order) && !cancelledOrder(order));
      const closingPlan = closingPlanFor(transactionMap.get(transaction.id), orders); const readiness = closingPlan.readiness;
      const nextAppointment = open.filter(order => order.scheduledStart && new Date(order.scheduledStart) > now).sort((a, b) => new Date(a.scheduledStart) - new Date(b.scheduledStart))[0];
      const highestRisk = ['high', 'critical'].includes(closingPlan.risk.level) ? closingPlan.risk.level : open.slice().sort((a, b) => riskRank(a.deadlineRisk?.level) - riskRank(b.deadlineRisk?.level))[0]?.deadlineRisk?.level || (readiness.total && readiness.percent === 100 ? 'ready' : closingPlan.risk.level);
      return { ...transaction, daysUntilClose: daysFromPhoenixToday(transaction.closeDate, now), readiness, openItemCount: open.length, riskLevel: highestRisk, riskReasons: closingPlan.risk.reasons, nextAppointment: nextAppointment ? { orderId: nextAppointment.id, service: nextAppointment.service, startsAt: nextAppointment.scheduledStart, endsAt: nextAppointment.scheduledEnd } : null, action: { kind: 'transaction', route: `#transactions?transaction=${encodeURIComponent(transaction.id)}`, label: 'Open transaction' } };
    }).sort((a, b) => a.daysUntilClose - b.daysUntilClose);
    const closingWithinSevenDays = closings.filter(item => item.daysUntilClose >= 0 && item.daysUntilClose <= 7);
    const riskPriorities = atRiskOrders.map(order => {
      const transaction = safeForOrder(order);
      return { id: `order:${order.id}`, type: 'work_item', severity: order.deadlineRisk.level, transactionId: transaction?.id || null, orderId: order.id, title: order.service || 'Service request', context: transaction?.label || order.requestReference || 'Transaction', reason: order.deadlineRisk.reason, deadline: order.deadlineRisk.deadline, daysRemaining: daysFromPhoenixToday(order.deadlineRisk.deadline, now), action: actionForOrder(order) };
    });
    const coveredTransactionIds = new Set(riskPriorities.map(item => item.transactionId).filter(Boolean));
    const closingPriorities = closingWithinSevenDays.filter(item => (item.openItemCount > 0 || ['high', 'critical'].includes(item.riskLevel)) && !coveredTransactionIds.has(item.id)).map(item => ({ id: `transaction:${item.id}`, type: 'closing', severity: item.riskLevel === 'critical' || item.daysUntilClose <= 2 ? 'high' : 'watch', transactionId: item.id, orderId: null, title: item.label, context: `${item.client?.displayName || 'Client'} · ${item.property?.label || 'Property'}`, reason: item.riskReasons?.join(' · ') || `${item.openItemCount} open work item${item.openItemCount === 1 ? '' : 's'} before closing`, deadline: item.closeDate, daysRemaining: item.daysUntilClose, action: item.action }));
    const priorities = [...riskPriorities, ...closingPriorities].sort((a, b) => riskRank(a.severity) - riskRank(b.severity) || (a.daysRemaining ?? Number.MAX_SAFE_INTEGER) - (b.daysRemaining ?? Number.MAX_SAFE_INTEGER)).slice(0, 10);
    const appointments = upcomingOrders.slice(0, 10).map(order => { const transaction = safeForOrder(order); return { orderId: order.id, service: order.service, startsAt: order.scheduledStart, endsAt: order.scheduledEnd, transaction: transaction ? { id: transaction.id, label: transaction.label } : null, action: actionForOrder(order) }; });
    const deadlines = closings.filter(item => item.closeDate).slice(0, 8).map(item => ({ id: `closing:${item.id}`, type: 'closing', title: item.label, label: 'Closing date', dueAt: item.closeDate, transactionId: item.id, daysRemaining: item.daysUntilClose, action: item.action }));
    const schedulingItems = pendingSchedulingRequests.slice(0, 3).map(request => ({ id: `schedule:${request._id}`, type: 'scheduling', severity: 'info', transactionId: String(request.transactionId), orderId: request.orderId ? String(request.orderId) : null, title: 'Appointment request awaiting confirmation', context: safeTransactionMap.get(String(request.transactionId))?.label || 'Authorized transaction', reason: `Request expires ${request.expiresAt.toISOString()}`, deadline: request.expiresAt, action: { kind: 'availability_cancel', requestId: String(request._id), label: 'Cancel request' } }));
    const actionItems = [...riskPriorities, ...closingPriorities, ...baseActionItems, ...schedulingItems].sort((a, b) => riskRank(a.severity) - riskRank(b.severity) || new Date(a.deadline || 8640000000000000) - new Date(b.deadline || 8640000000000000)).slice(0, 12);

    res.json({
      generatedAt: now.toISOString(), refreshAfterSeconds: 60, serviceCategories: SERVICE_CATEGORIES,
      summary: { activeTransactions: transactions.length, actionsDue: actionItems.length, closingWithinSevenDays: closingWithinSevenDays.length, openWorkItems: openOrders.length, atRiskItems: atRiskOrders.length, upcomingVisits: upcomingOrders.length, unreadUpdates: unreadNotifications },
      setupProgress: { completed: completedSteps.length, total: setupSteps.length, complete: setupComplete, status: onboardingStatus, dismissedAt: profile?.onboarding?.dismissedAt, steps: setupSteps },
      quickActions, signals: { pendingInvitations: pendingInvitations.length, pendingDocumentReviews: pendingDocumentReviews.length, pendingSchedulingRequests: pendingSchedulingRequests.length },
      actionItems, priorities, closings, appointments, deadlines, openWorkItems: openWorkItems.slice(0, 12),
      activity: activity.map(item => ({ id: String(item._id), type: item.type, title: redactContact(item.title), summary: redactContact(item.summary), propertyId: item.propertyId ? String(item.propertyId) : null, orderId: item.orderId ? String(item.orderId) : null, occurredAt: item.occurredAt || item.createdAt })),
      unreadNotificationCount: unreadNotifications
    });
  } catch (error) { next(error); }
});

router.get('/clients', async (req, res, next) => {
  try {
    const allowed = await visibleTransactions(req.user.userId);
    const customerIds = [...new Set(allowed.map(item => String(item.customerId)))];
    const customers = await Customer.find({ _id: { $in: customerIds } }).select('_id name status').lean();
    res.json({ data: customers.map(serializeClient) });
  } catch (error) { next(error); }
});

router.get('/properties', async (req, res, next) => {
  try {
    const allowed = await visibleTransactions(req.user.userId);
    const properties = await Property.find({ _id: { $in: allowed.map(item => item.propertyId) }, status: 'active' }).lean();
    res.json({ data: properties.map(serializeProperty) });
  } catch (error) { next(error); }
});

router.get('/transactions', async (req, res, next) => { try { const transactions = await visibleTransactions(req.user.userId); res.json({ data: transactions.map(serializeTransaction) }); } catch (error) { next(error); } });
router.get('/transaction-history', async (req, res, next) => {
  try {
    await expireAgentTransactions(req.user.userId);
    const limit = pageSize(req.query.limit); const items = await RealEstateTransaction.find({ agentUserId: req.user.userId, status: { $in: ['closed', 'revoked'] }, ...cursorQuery(req.query.cursor) }).select('_id label closeDate accessEndsAt status revokedAt updatedAt').sort({ _id: -1 }).limit(limit + 1).lean();
    const hasMore = items.length > limit; const page = items.slice(0, limit);
    res.json({ data: page.map(item => ({ id: String(item._id), label: item.label, closeDate: item.closeDate, archivedAt: item.revokedAt || item.accessEndsAt || item.updatedAt, status: item.status, protectedAccessAvailable: false, capabilities: { canOpen: false, canDownloadPackage: false, canMessage: false } })), nextCursor: hasMore ? String(page[page.length - 1]._id) : null });
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res); if (!transaction) return; const [customer, property] = await Promise.all([Customer.findById(transaction.customerId).select('_id name status').lean(), Property.findById(transaction.propertyId).lean()]); res.json({ transaction: serializeTransaction(transaction, { customer, property }) }); } catch (error) { next(error); } });
router.get('/transactions/:transactionId/orders', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res); if (!transaction) return; const orders = await Order.find(orderQueryForTransaction(transaction)).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').sort({ createdAt: -1 }).lean(); res.json({ data: await enrichOrders(orders, [transaction]) }); } catch (error) { next(error); } });
router.get('/transactions/:transactionId/workspace', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res); if (!transaction) return; res.set('Cache-Control', 'private, no-store').json({ workspace: await buildTransactionWorkspace(transaction) }); } catch (error) { next(error); } });
router.patch('/transactions/:transactionId/checklist/:key', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res); if (!transaction) return;
    const body = req.body || {}; const key = clean(req.params.key, 80); const status = clean(body.status, 20); const note = clean(body.note, 1000);
    if (!/^[a-z0-9_:-]{2,80}$/.test(key) || !['pending', 'complete', 'waived'].includes(status)) return res.status(400).json({ message: 'Valid checklist key and status are required' });
    const document = await RealEstateTransaction.findById(transaction._id); const existing = document.closingChecklist.find(item => item.key === key);
    const dueAt = body.dueAt ? new Date(body.dueAt) : undefined; if (body.dueAt && Number.isNaN(dueAt.getTime())) return res.status(400).json({ message: 'Checklist due date is invalid' });
    if (existing) { existing.status = status; existing.note = note; if (body.dueAt !== undefined) existing.dueAt = dueAt; existing.completedAt = status === 'pending' ? undefined : new Date(); existing.completedBy = status === 'pending' ? undefined : req.user.userId; }
    else document.closingChecklist.push({ key, label: clean(req.body?.label, 180) || key.replace(/_/g, ' '), required: req.body?.required !== false, status, note, dueAt, completedAt: status === 'pending' ? undefined : new Date(), completedBy: status === 'pending' ? undefined : req.user.userId });
    await document.save();
    const workspace = await buildTransactionWorkspace(document.toObject()); res.json({ closingPlan: workspace.closingPlan });
  } catch (error) { next(error); }
});
router.post('/transactions/:transactionId/repair-items', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    const summary = clean(req.body?.summary, 1000); const category = clean(req.body?.category, 120); const priority = clean(req.body?.priority, 20) || 'medium';
    if (summary.length < 3 || !['low', 'medium', 'high', 'critical'].includes(priority)) return res.status(400).json({ message: 'A repair finding and valid priority are required' });
    const dueAt = req.body?.dueAt ? new Date(req.body.dueAt) : undefined; if (req.body?.dueAt && Number.isNaN(dueAt.getTime())) return res.status(400).json({ message: 'Repair due date is invalid' });
    const document = await RealEstateTransaction.findById(transaction._id); document.repairItems.push({ category, summary, priority, dueAt, status: 'open' }); await document.save();
    await PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_repair_item_created', title: 'Inspection repair item added', summary: redactContact(summary) });
    const workspace = await buildTransactionWorkspace(document.toObject()); res.status(201).json({ repairItem: workspace.closingPlan.repairItems.at(-1), closingPlan: workspace.closingPlan });
  } catch (error) { next(error); }
});
router.patch('/transactions/:transactionId/repair-items/:repairItemId', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    if (!validId(req.params.repairItemId)) return res.status(400).json({ message: 'Invalid repair item id' });
    const body = req.body || {}; const status = clean(body.status, 20); if (!['open', 'requested', 'resolved', 'waived'].includes(status)) return res.status(400).json({ message: 'Valid repair status is required' });
    const document = await RealEstateTransaction.findById(transaction._id); const item = document.repairItems.id(req.params.repairItemId); if (!item) return res.status(404).json({ message: 'Repair item not found' });
    const priority = clean(req.body?.priority, 20); const dueAt = req.body?.dueAt ? new Date(req.body.dueAt) : item.dueAt;
    if (priority && !['low', 'medium', 'high', 'critical'].includes(priority)) return res.status(400).json({ message: 'Repair priority is invalid' });
    if (req.body?.dueAt && Number.isNaN(dueAt.getTime())) return res.status(400).json({ message: 'Repair due date is invalid' });
    item.status = status; item.summary = clean(req.body?.summary, 1000) || item.summary; item.category = clean(req.body?.category, 120) || item.category; item.priority = priority || item.priority; item.resolutionNote = clean(req.body?.resolutionNote, 1000); item.dueAt = dueAt; item.orderId = validId(req.body?.orderId) ? req.body.orderId : item.orderId; item.resolvedAt = ['resolved', 'waived'].includes(status) ? new Date() : undefined; item.resolvedBy = ['resolved', 'waived'].includes(status) ? req.user.userId : undefined;
    await document.save();
    const workspace = await buildTransactionWorkspace(document.toObject()); res.json({ closingPlan: workspace.closingPlan });
  } catch (error) { next(error); }
});
router.delete('/transactions/:transactionId/repair-items/:repairItemId', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    if (!validId(req.params.repairItemId)) return res.status(400).json({ message: 'Invalid repair item id' });
    const document = await RealEstateTransaction.findById(transaction._id); const item = document.repairItems.id(req.params.repairItemId); if (!item) return res.status(404).json({ message: 'Repair item not found' });
    if (item.orderId || item.status === 'requested') return res.status(409).json({ message: 'A repair item linked to service work cannot be deleted' });
    item.deleteOne(); await document.save(); res.json({ deleted: true, repairItemId: req.params.repairItemId });
  } catch (error) { next(error); }
});
router.post('/transactions/:transactionId/risks/acknowledge', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res); if (!transaction) return;
    const document = await RealEstateTransaction.findById(transaction._id); const risk = [...document.riskHistory].reverse().find(item => !item.acknowledgedAt);
    if (!risk) return res.status(409).json({ message: 'There is no unacknowledged closing risk' });
    risk.acknowledgedAt = new Date(); risk.acknowledgedBy = req.user.userId; await document.save();
    await PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_closing_risk_acknowledged', title: 'Closing risk acknowledged', summary: risk.reasons.join(' · ') });
    res.json({ acknowledgedAt: risk.acknowledgedAt });
  } catch (error) { next(error); }
});
router.post('/transactions/:transactionId/access-extension-requests', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res); if (!transaction) return;
    const requestedEndsAt = new Date(req.body?.requestedEndsAt); const reason = clean(req.body?.reason, 1000); const maximum = calculateAccessExpiry(transaction.closeDate, 30);
    if (Number.isNaN(requestedEndsAt.getTime()) || requestedEndsAt <= new Date(transaction.accessEndsAt) || requestedEndsAt > maximum) return res.status(400).json({ message: 'Choose an access end date after the current end and no later than 30 days after closing' });
    if (reason.length < 10) return res.status(400).json({ message: 'Explain why additional transaction access is needed' });
    const document = await RealEstateTransaction.findById(transaction._id); if (document.accessExtensionRequests.some(item => item.status === 'pending')) return res.status(409).json({ message: 'An access extension request is already pending' });
    document.accessExtensionRequests.push({ requestedEndsAt, reason, requestedBy: req.user.userId }); await document.save(); const request = document.accessExtensionRequests.at(-1);
    const owners = await PropertyMembership.find({ customerId: transaction.customerId, propertyId: transaction.propertyId, relationship: 'owner', status: 'active', 'permissions.manageProperty': true }).select('userId').lean();
    await Promise.all([PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_access_extension_requested', title: 'Access extension requested', summary: reason }), publishPortalEvent({ eventType: 'access_extension_requested', sourcePortal: 'agent', targetPortals: ['crm', 'residential'], transactionId: transaction._id, customerId: transaction.customerId, propertyId: transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `access-extension-requested:${request._id}`, payload: { requestId: String(request._id), requestedEndsAt, status: request.status } }), ...owners.map(owner => Notification.create({ userId: owner.userId, title: 'Agent requested more access time', message: `${transaction.label} access was requested through ${requestedEndsAt.toLocaleDateString('en-US', { timeZone: 'America/Phoenix' })}. Review it in your account.`, type: 'warning', priority: 'medium', actionUrl: '#account', metadata: { transactionId: transaction._id, extensionRequestId: request._id } }))]);
    res.status(201).json({ request: { id: String(request._id), status: request.status, requestedEndsAt, reason } });
  } catch (error) { next(error); }
});
router.post('/transactions/:transactionId/access-extension-requests/:requestId/cancel', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res); if (!transaction) return;
    if (!validId(req.params.requestId)) return res.status(400).json({ message: 'Invalid extension request id' });
    const document = await RealEstateTransaction.findById(transaction._id); const request = document.accessExtensionRequests.id(req.params.requestId); if (!request || request.status !== 'pending') return res.status(404).json({ message: 'Pending extension request not found' });
    request.status = 'cancelled'; request.decidedAt = new Date(); request.decidedBy = req.user.userId; request.decisionNote = clean(req.body?.reason, 1000) || 'Cancelled by agent'; await document.save(); await publishPortalEvent({ eventType: 'access_extension_cancelled', sourcePortal: 'agent', targetPortals: ['crm', 'residential'], transactionId: transaction._id, customerId: transaction.customerId, propertyId: transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `access-extension-cancelled:${request._id}`, payload: { requestId: String(request._id), status: request.status } }); res.json({ request: { id: String(request._id), status: request.status } });
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/onboarding', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res); if (!transaction) return; res.set('Cache-Control', 'private, no-store').json({ onboarding: publicOnboarding(await homeownerOnboarding(transaction)) }); } catch (error) { next(error); } });
router.post('/transactions/:transactionId/onboarding/reminder', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res); if (!transaction) return;
    const onboarding = await homeownerOnboarding(transaction);
    if (!onboarding.reminderAvailable) return res.status(409).json({ message: 'There is no incomplete homeowner action to remind about' });
    const now = new Date(); const dayAgo = new Date(now.getTime() - 86400000); const weekAgo = new Date(now.getTime() - 7 * 86400000);
    const filter = { userId: req.user.userId, type: 'agent_onboarding_reminder', 'metadata.transactionId': transaction._id };
    const [recent, weekly] = await Promise.all([PortalActivity.exists({ ...filter, occurredAt: { $gt: dayAgo } }), PortalActivity.countDocuments({ ...filter, occurredAt: { $gt: weekAgo } })]);
    if (recent) return res.status(429).json({ message: 'A reminder was already sent for this transaction in the last 24 hours' });
    if (weekly >= 3) return res.status(429).json({ message: 'The weekly reminder limit has been reached for this transaction' });
    const missing = onboarding.steps.filter(step => step.actionable && !step.complete).map(step => step.label);
    const eventKey = `onboarding-reminder:${transaction._id}:${now.toISOString()}`;
    await Promise.all(onboarding.owners.map(owner => publishPortalNotification({ userId: owner._id, email: owner.email, title: 'Homeowner action requested', message: `Please sign in to SMPLfix to finish ${missing.join(', ').toLowerCase()} for ${transaction.label}.`, eventKey, transactionId: transaction._id, eventType: 'homeowner_onboarding_reminder', audience: 'homeowner' })));
    await Promise.all([
      PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_onboarding_reminder', title: 'Homeowner onboarding reminder sent', summary: missing.join(', '), occurredAt: now, metadata: { transactionId: transaction._id, missing } }),
      RealEstateTransaction.updateOne({ _id: transaction._id, ...nowFilter(req.user.userId) }, { $push: { accessHistory: { action: 'onboarding_reminder_sent', actorId: req.user.userId, reason: missing.join(', '), occurredAt: now } } })
    ]);
    res.status(201).json({ success: true, sentAt: now, onboarding: publicOnboarding(onboarding) });
  } catch (error) { next(error); }
});

router.get('/orders', async (req, res, next) => {
  try {
    const transactions = await visibleTransactions(req.user.userId);
    if (!transactions.length) return res.json({ data: [] });
    const limit = pageSize(req.query.limit); const query = { $and: [orderQueryForTransactions(transactions), cursorQuery(req.query.cursor)] };
    const orders = await Order.find(query).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').sort({ _id: -1 }).limit(limit + 1).lean();
    const hasMore = orders.length > limit; const page = orders.slice(0, limit);
    res.json({ data: await enrichOrders(page, transactions), nextCursor: hasMore ? String(page[page.length - 1]._id) : null });
  } catch (error) { next(error); }
});

router.get('/activity', async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const items = await PortalActivity.find({ userId: req.user.userId, ...cursorQuery(req.query.cursor) }).sort({ _id: -1 }).limit(limit + 1).lean();
    const hasMore = items.length > limit; const page = items.slice(0, limit);
    res.json({ data: page.map(item => ({ id: String(item._id), type: item.type, title: redactContact(item.title), summary: redactContact(item.summary), propertyId: item.propertyId ? String(item.propertyId) : null, orderId: item.orderId ? String(item.orderId) : null, createdAt: item.createdAt })), nextCursor: hasMore ? String(page[page.length - 1]._id) : null });
  } catch (error) { next(error); }
});

router.get('/events', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  let closed = false; let lastSignature = ''; let lastEventId = '';
  const send = async () => {
    if (closed) return;
    try {
      const transactions = await visibleTransactions(req.user.userId); const orderQuery = transactions.length ? orderQueryForTransactions(transactions) : { _id: null };
      const transactionIds = transactions.map(item => item._id);
      const [unread, notification, order, syncEvent] = await Promise.all([Notification.countDocuments({ userId: req.user.userId, isRead: { $ne: true } }), Notification.findOne({ userId: req.user.userId }).select('updatedAt').sort({ updatedAt: -1 }).lean(), Order.findOne(orderQuery).select('updatedAt').sort({ updatedAt: -1 }).lean(), transactionIds.length ? PortalSyncEvent.findOne({ targetPortals: 'agent', transactionId: { $in: transactionIds } }).sort({ occurredAt: -1 }).lean() : null]);
      const signature = `${unread}:${notification?.updatedAt?.getTime() || 0}:${order?.updatedAt?.getTime() || 0}`;
      if (signature !== lastSignature) { lastSignature = signature; res.write(`event: portal-update\ndata: ${JSON.stringify({ unread, generatedAt: new Date().toISOString() })}\n\n`); }
      if (syncEvent && String(syncEvent._id) !== lastEventId) { lastEventId = String(syncEvent._id); res.write(`event: portal-sync\ndata: ${JSON.stringify(serializePortalEvent(syncEvent))}\n\n`); await markPortalEventDelivered(syncEvent.eventId, 'agent'); }
      if (signature === lastSignature && (!syncEvent || String(syncEvent._id) === lastEventId)) res.write(`: keep-alive ${Date.now()}\n\n`);
    } catch { res.write(`event: portal-error\ndata: {}\n\n`); }
  };
  await send(); const timer = setInterval(send, 15000); timer.unref?.();
  req.on('close', () => { closed = true; clearInterval(timer); });
});

router.get('/notifications', async (req, res, next) => {
  try {
    const limit = pageSize(req.query.limit); const query = { userId: req.user.userId, ...cursorQuery(req.query.cursor) };
    if (req.query.unread === 'true') query.isRead = { $ne: true };
    const items = await Notification.find(query).sort({ _id: -1 }).limit(limit + 1).lean();
    const hasMore = items.length > limit; const page = items.slice(0, limit);
    const data = page.map(item => ({ id: String(item._id), title: redactContact(item.title), message: redactContact(item.message), type: item.type, priority: item.priority, isRead: item.isRead === true, actionUrl: /^#transactions(?:\/[^/?#]+)?$/.test(String(item.actionUrl || '')) ? item.actionUrl : null, createdAt: item.createdAt }));
    const unreadCount = await Notification.countDocuments({ userId: req.user.userId, isRead: { $ne: true } });
    res.json({ data, unreadCount, nextCursor: hasMore ? data[data.length - 1]?.id : null });
  } catch (error) { next(error); }
});

router.patch('/notifications/read-all', writes, async (req, res, next) => {
  try { const result = await Notification.updateMany({ userId: req.user.userId, isRead: { $ne: true } }, { $set: { isRead: true } }); res.json({ updatedCount: result.modifiedCount || 0 }); } catch (error) { next(error); }
});

router.get('/notification-preferences', async (req, res, next) => {
  try { const preferences = await AgentNotificationPreference.findOne({ userId: req.user.userId }).lean(); res.json({ preferences: preferences || { portalEnabled: true, emailEnabled: true, categories: { deadlines: true, documents: true, messages: true, scheduling: true, packages: true, access: true }, dashboardWidgets: { actions: true, schedule: true, closings: true, work: true, referrals: true, activity: true } } }); } catch (error) { next(error); }
});

router.patch('/notification-preferences', writes, async (req, res, next) => {
  try {
    const { portalEnabled, emailEnabled } = req.body || {};
    const categories = {}; for (const key of ['deadlines', 'documents', 'messages', 'scheduling', 'packages', 'access']) if (typeof req.body?.categories?.[key] === 'boolean') categories[`categories.${key}`] = req.body.categories[key];
    const widgets = {}; for (const key of ['actions', 'schedule', 'closings', 'work', 'referrals', 'activity']) if (typeof req.body?.dashboardWidgets?.[key] === 'boolean') widgets[`dashboardWidgets.${key}`] = req.body.dashboardWidgets[key];
    const updates = { ...categories, ...widgets }; if (typeof portalEnabled === 'boolean') updates.portalEnabled = portalEnabled; if (typeof emailEnabled === 'boolean') updates.emailEnabled = emailEnabled;
    const preferences = await AgentNotificationPreference.findOneAndUpdate({ userId: req.user.userId }, { $set: updates, $setOnInsert: { userId: req.user.userId } }, { new: true, upsert: true, setDefaultsOnInsert: true }).lean();
    res.json({ preferences });
  } catch (error) { next(error); }
});

router.patch('/notifications/:notificationId/read', writes, async (req, res, next) => {
  try {
    if (!validId(req.params.notificationId)) return res.status(400).json({ message: 'Invalid notification id' });
    const item = await Notification.findOneAndUpdate({ _id: req.params.notificationId, userId: req.user.userId }, { $set: { isRead: true } }, { new: true }).lean();
    if (!item) return res.status(404).json({ message: 'Notification not found' });
    res.json({ notification: { id: String(item._id), title: redactContact(item.title), message: redactContact(item.message), type: item.type, priority: item.priority, isRead: true, actionUrl: /^#transactions(?:\/[^/?#]+)?$/.test(String(item.actionUrl || '')) ? item.actionUrl : null, createdAt: item.createdAt } });
  } catch (error) { next(error); }
});

router.post('/transactions/:transactionId/documents', writes, uploadDocument, async (req, res, next) => {
  let storedId;
  try {
    const transaction = await scopedTransaction(req, res, 'uploadInspection'); if (!transaction) return;
    if (!req.file) return res.status(400).json({ message: 'An inspection report is required' });
    if (!validFileSignature(req.file)) return res.status(400).json({ message: 'Document content does not match its file type' });
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' });
    const name = clean(req.file.originalname, 180).replace(/[^a-zA-Z0-9._-]+/g, '_') || 'inspection-report';
    const filename = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}-${name}`;
    const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
    storedId = await new Promise((resolve, reject) => { const stream = bucket.openUploadStream(filename, { metadata: { source: 'agent_inspection', transactionId: String(transaction._id), propertyId: String(transaction.propertyId), uploadedBy: String(req.user.userId) } }); stream.once('error', reject); stream.once('finish', () => resolve(stream.id)); stream.end(req.file.buffer); });
    const replacementId = clean(req.body?.replaceDocumentId, 120);
    const replaced = replacementId ? (transaction.documents || []).find(item => item.documentId === replacementId && item.status !== 'archived') : null;
    if (replacementId && !replaced) throw Object.assign(new Error('Document selected for replacement was not found'), { status: 404 });
    const document = { documentId: crypto.randomUUID(), name, url: `/uploads/${encodeURIComponent(filename)}`, type: req.file.mimetype, size: req.file.size, storageProvider: 'gridfs', fileId: storedId, uploadedBy: String(req.user.userId), portalDocumentType: 'inspection_report', version: Number(replaced?.version || 0) + 1, replacesDocumentId: replaced?.documentId };
    const updates = { $push: { documents: document } };
    if (replaced) updates.$set = { 'documents.$[replaced].status': 'archived', 'documents.$[replaced].archivedAt': new Date(), 'documents.$[replaced].archivedBy': String(req.user.userId), 'documents.$[replaced].archiveReason': 'Replaced by a newer version', 'documents.$[replaced].replacedByDocumentId': document.documentId };
    const updated = await RealEstateTransaction.findOneAndUpdate({ _id: transaction._id, ...nowFilter(req.user.userId) }, updates, { new: true, arrayFilters: replaced ? [{ 'replaced.documentId': replaced.documentId }] : undefined });
    if (!updated) throw Object.assign(new Error('Transaction access expired before the upload completed'), { status: 409 });
    const parseResult = await parseInspectionDocument({ buffer: req.file.buffer, mimeType: req.file.mimetype, filename: name }).catch(error => ({ provider: process.env.INSPECTION_PARSER_PROVIDER || 'manual', status: 'failed', items: [], message: error.message }));
    await Promise.all([
      PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_inspection_uploaded', title: 'Inspection report uploaded', summary: name }),
      InspectionParseDraft.findOneAndUpdate({ transactionId: transaction._id, documentId: document.documentId }, { $set: { agentUserId: req.user.userId, provider: parseResult.provider, providerVersion: parseResult.providerVersion, status: parseResult.status, items: parseResult.items || [], rawMetadata: { message: parseResult.message } } }, { upsert: true, new: true, setDefaultsOnInsert: true })
    ]);
    await notifyHomeownersOfAgentUpload(transaction, document);
    increment('agent_document_uploads', { status: 'success', type: req.file.mimetype });
    res.status(201).json({ transaction: serializeTransaction(updated), document: { id: document.documentId, name: document.name }, extraction: { status: parseResult.status, items: parseResult.items || [], message: parseResult.message } });
  } catch (error) { if (storedId && mongoose.connection.db) await new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).delete(storedId).catch(() => {}); next(error); }
});

router.get('/transactions/:transactionId/documents/:documentId/extraction', async (req, res, next) => {
  try { const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return; const draft = await InspectionParseDraft.findOne({ transactionId: transaction._id, documentId: req.params.documentId }).lean(); if (!draft) return res.status(404).json({ message: 'Extraction draft not found' }); res.json({ extraction: { id: String(draft._id), status: draft.status, provider: draft.provider, items: draft.items || [], reviewedAt: draft.reviewedAt } }); } catch (error) { next(error); }
});
router.post('/transactions/:transactionId/documents/:documentId/extraction/review', writes, async (req, res, next) => {
  try { const transaction = await scopedTransaction(req, res, 'uploadInspection'); if (!transaction) return; if (!Array.isArray(req.body?.items)) return res.status(400).json({ message: 'Reviewed items are required' }); const items = req.body.items.slice(0, 100).map(item => ({ category: clean(item.category, 120), summary: clean(item.summary, 1000), confidence: Number.isFinite(Number(item.confidence)) ? Math.max(0, Math.min(1, Number(item.confidence))) : undefined })).filter(item => item.summary); const draft = await InspectionParseDraft.findOneAndUpdate({ transactionId: transaction._id, documentId: req.params.documentId, agentUserId: req.user.userId }, { $set: { status: 'reviewed', items, reviewedAt: new Date(), reviewedBy: req.user.userId } }, { new: true }); if (!draft) return res.status(404).json({ message: 'Extraction draft not found' }); const document = await RealEstateTransaction.findById(transaction._id); document.repairItems = document.repairItems.filter(item => item.sourceDocumentId !== req.params.documentId || !['open', 'requested'].includes(item.status)); for (const item of items) document.repairItems.push({ sourceDocumentId: req.params.documentId, category: item.category, summary: item.summary, status: 'open' }); const inspectionStep = document.closingChecklist.find(item => item.key === 'inspection_reviewed'); if (inspectionStep) { inspectionStep.status = 'complete'; inspectionStep.completedAt = new Date(); inspectionStep.completedBy = req.user.userId; } else document.closingChecklist.push({ key: 'inspection_reviewed', label: 'Inspection report reviewed', required: true, status: 'complete', completedAt: new Date(), completedBy: req.user.userId }); await document.save(); res.json({ extraction: { id: String(draft._id), status: draft.status, items: draft.items }, repairItemsCreated: items.length }); } catch (error) { next(error); }
});

router.delete('/transactions/:transactionId/documents/:documentId', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'uploadInspection'); if (!transaction) return;
    const updated = await RealEstateTransaction.findOneAndUpdate({ _id: transaction._id, documents: { $elemMatch: { documentId: req.params.documentId, status: { $ne: 'archived' } } } }, { $set: { 'documents.$[document].status': 'archived', 'documents.$[document].archivedAt': new Date(), 'documents.$[document].archivedBy': String(req.user.userId), 'documents.$[document].archiveReason': clean(req.body?.reason, 500) || 'Archived by agent' } }, { new: true, arrayFilters: [{ 'document.documentId': req.params.documentId, 'document.status': { $ne: 'archived' } }] });
    if (!updated) return res.status(404).json({ message: 'Document not found' });
    await PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_document_archived', title: 'Transaction document archived', summary: req.params.documentId });
    res.json({ transaction: serializeTransaction(updated) });
  } catch (error) { next(error); }
});

router.get('/transactions/:transactionId/documents/:documentId', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    const document = (transaction.documents || []).find(item => item.status !== 'archived' && item.documentId === req.params.documentId);
    if (!document?.fileId || !ObjectId.isValid(String(document.fileId))) return res.status(404).json({ message: 'Document not found' });
    if (!mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' });
    const filename = clean(document.name, 180).replace(/[\r\n"\\]/g, '_');
    res.set({ 'Content-Type': document.type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).openDownloadStream(new ObjectId(String(document.fileId))).on('error', next).pipe(res);
  } catch (error) { next(error); }
});

router.get('/transactions/:transactionId/package', async (req, res, next) => {
  try { const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return; res.set('Cache-Control', 'private, no-store').json({ package: await buildTransactionPackage(transaction) }); } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/package.pdf', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    const pkg = await buildTransactionPackage(transaction); const pdf = await createAgentTransactionPackagePdf(pkg);
    await PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_transaction_package_downloaded', title: 'Transaction package downloaded', summary: pkg.packageReference });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${pkg.packageReference}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(pdf);
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/package.zip', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    const pkg = await buildTransactionPackage(transaction);
    const entries = [{ name: `${pkg.packageReference}-summary.pdf`, buffer: await createAgentTransactionPackagePdf(pkg) }];
    let totalBytes = entries[0].buffer.length;
    const omitted = [];
    const documents = [...pkg.documents, ...pkg.completions.flatMap(item => [...item.beforePhotos, ...item.afterPhotos])].filter(Boolean);
    if (documents.length + pkg.estimates.length + pkg.invoices.length > 245) return res.status(413).json({ message: 'Too many files; download individual documents instead' });
    const append = (name, buffer) => { totalBytes += buffer.length; if (totalBytes > 80 * 1024 * 1024) throw Object.assign(new Error('Package exceeds 80 MB; download files individually'), { status: 413 }); entries.push({ name, buffer }); };
    for (const quote of pkg.estimates) {
      const raw = await OutgoingQuote.findOne({ _id: quote.id, orderId: quote.orderId, status: 'sent' }).select('quoteReference revisionNumber customerSnapshot jobSnapshot scopeOfWork estimatedDuration customerTotal termsAndConditions legalDisclosure validUntil sentAt vendorSnapshot').lean();
      if (raw) append(`${quote.quoteReference}-estimate.pdf`, await createOutgoingQuotePdf({ quoteReference: raw.quoteReference, revisionNumber: raw.revisionNumber, customerSnapshot: { name: raw.customerSnapshot?.name, address: raw.customerSnapshot?.address }, jobSnapshot: { service: raw.jobSnapshot?.service, description: raw.jobSnapshot?.description }, scopeOfWork: raw.scopeOfWork, estimatedDuration: raw.estimatedDuration, customerTotal: raw.customerTotal, termsAndConditions: raw.termsAndConditions, legalDisclosure: raw.legalDisclosure, validUntil: raw.validUntil, sentAt: raw.sentAt, vendorSnapshot: { licensedContractorName: raw.vendorSnapshot?.licensedContractorName, rocNumber: raw.vendorSnapshot?.rocNumber, licenseType: raw.vendorSnapshot?.licenseType } }));
    }
    for (const invoice of pkg.invoices) {
      const raw = await CustomerInvoice.findOne({ _id: invoice.id, orderId: invoice.orderId }).select('invoiceNumber amount issuedAt dueDate terms companySnapshot customerSnapshot jobSnapshot quoteSnapshot contractorSnapshot snapshotHash').lean();
      if (raw) append(`${invoice.invoiceNumber}-invoice.pdf`, await createCustomerInvoicePdf({ ...raw, paymentInstructionsSnapshot: {}, contractor: invoice.contractor || raw.contractorSnapshot || {} }));
    }
    for (const doc of documents) {
      if (!doc._fileId || !ObjectId.isValid(String(doc._fileId))) { omitted.push({ name: doc.name, reason: 'File not available in protected storage' }); continue; }
      const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
      const stored = await bucket.find({ _id: new ObjectId(String(doc._fileId)) }).next();
      if (!stored) { omitted.push({ name: doc.name, reason: 'Stored file missing' }); continue; }
      if (stored.length > 10 * 1024 * 1024 || totalBytes + stored.length > 80 * 1024 * 1024) throw Object.assign(new Error('Package file limits exceeded; download individually'), { status: 413 });
      const chunks = []; for await (const chunk of bucket.openDownloadStream(stored._id)) chunks.push(chunk);
      append(doc.name, Buffer.concat(chunks));
    }
    append('manifest.json', Buffer.from(JSON.stringify({ reference: pkg.packageReference, files: entries.map(item => item.name), omitted }, null, 2)));
    const archive = await createAgentArchive(entries);
    // Access can expire/revoke while the archive is being assembled.
    if (!(await scopedTransaction(req, res, 'viewDocuments'))) return;
    const currentProfile = await ensureAgentProfile(req.user.userId);
    if (currentProfile?.status !== 'active') return res.status(403).json({ message: 'Agent access is no longer active' });
    await PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_transaction_bundle_downloaded', title: 'Transaction bundle downloaded', summary: pkg.packageReference });
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${pkg.packageReference}.zip"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(archive);
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/estimates/:quoteId/pdf', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    if (!validId(req.params.quoteId)) return res.status(400).json({ message: 'Invalid estimate id' });
    const orders = await Order.find(orderQueryForTransaction(transaction)).select('_id').lean();
    const quote = await OutgoingQuote.findOne({ _id: req.params.quoteId, orderId: { $in: orders.map(item => item._id) }, status: 'sent' }).lean(); if (!quote) return res.status(404).json({ message: 'Estimate not found' });
    const pdf = await createOutgoingQuotePdf({ quoteReference: quote.quoteReference, revisionNumber: quote.revisionNumber, customerSnapshot: { name: quote.customerSnapshot?.name, address: quote.customerSnapshot?.address }, jobSnapshot: quote.jobSnapshot, scopeOfWork: quote.scopeOfWork, estimatedDuration: quote.estimatedDuration, earliestAvailableDate: quote.earliestAvailableDate, siteAccessRequired: quote.siteAccessRequired, accessNotes: quote.accessNotes, exclusionsConditions: quote.exclusionsConditions, customerTotal: quote.customerTotal, termsAndConditions: quote.termsAndConditions, legalDisclosure: quote.legalDisclosure, validUntil: quote.validUntil, sentAt: quote.sentAt, vendorSnapshot: { licensedContractorName: quote.vendorSnapshot?.licensedContractorName, licenseType: quote.vendorSnapshot?.licenseType, rocNumber: quote.vendorSnapshot?.rocNumber } });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${clean(quote.quoteReference, 80)}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(pdf);
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/invoices/:invoiceId/pdf', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    if (!validId(req.params.invoiceId)) return res.status(400).json({ message: 'Invalid invoice id' });
    const order = await Order.findOne({ ...orderQueryForTransaction(transaction), customerInvoiceId: req.params.invoiceId }).select('_id vendor').populate('vendor', 'name companyName legalBusinessName rocLicenseNumber rocNumber rocLicenseTypeClassification rocClassification').lean();
    const invoice = order ? await CustomerInvoice.findOne({ _id: req.params.invoiceId, orderId: order._id }).lean() : null; if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
    const contractor = invoice.contractorSnapshot?.name ? invoice.contractorSnapshot : publicContractorSnapshot(vendorContractorSnapshot(order.vendor));
    const pdf = await createCustomerInvoicePdf({ ...invoice, paymentInstructionsSnapshot: {}, contractor });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${clean(invoice.invoiceNumber, 80)}.pdf"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(pdf);
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/completion-photos/:phase/:documentId', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return;
    if (!['before', 'after'].includes(req.params.phase)) return res.status(400).json({ message: 'Invalid photo phase' });
    const orders = await Order.find(orderQueryForTransaction(transaction)).select('_id').lean();
    const completion = await JobCompletion.findOne({ orderId: { $in: orders.map(item => item._id) }, status: 'completed', [`${req.params.phase}Photos.documentId`]: req.params.documentId }).lean();
    return streamAgentDocument((completion?.[`${req.params.phase}Photos`] || []).find(item => item.documentId === req.params.documentId), res, next);
  } catch (error) { next(error); }
});
router.get('/transactions/:transactionId/property-documents/:documentId', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return; const property = await Property.findOne({ _id: transaction.propertyId, ownerCustomerId: transaction.customerId }).select('documents').lean(); return streamAgentDocument((property?.documents || []).find(item => clientDocumentAllowed(item) && item.documentId === req.params.documentId), res, next); } catch (error) { next(error); } });
router.get('/transactions/:transactionId/passport-documents/:documentId', async (req, res, next) => { try { const transaction = await scopedTransaction(req, res, 'viewDocuments'); if (!transaction) return; const profile = await ResidentialPropertyProfile.findOne({ propertyId: transaction.propertyId, customerId: transaction.customerId }).select('passportDocuments').lean(); return streamAgentDocument((profile?.passportDocuments || []).find(item => clientDocumentAllowed(item) && item.documentId === req.params.documentId), res, next); } catch (error) { next(error); } });

router.get('/transactions/:transactionId/request-guidance', async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    const serviceCategory = clean(req.query.serviceCategory, 120);
    if (!SERVICE_CATEGORIES.includes(serviceCategory)) return res.status(400).json({ message: 'Select a valid service category' });
    const since = new Date(Date.now() - (180 * 86400000));
    const historicalQuotes = await OutgoingQuote.find({ status: 'sent', sentAt: { $gte: since }, 'jobSnapshot.service': serviceCategory }).select('orderId sentAt').sort({ sentAt: -1 }).limit(100).lean();
    const historicalOrders = historicalQuotes.length ? await Order.find({ _id: { $in: historicalQuotes.map(item => item.orderId) } }).select('_id createdAt').lean() : [];
    const createdMap = new Map(historicalOrders.map(item => [String(item._id), new Date(item.createdAt)]));
    const turnaroundHours = historicalQuotes.map(item => {
      const created = createdMap.get(String(item.orderId));
      return created && item.sentAt ? (new Date(item.sentAt).getTime() - created.getTime()) / 3600000 : NaN;
    }).filter(value => Number.isFinite(value) && value >= 0 && value <= 720);
    const observedMedian = median(turnaroundHours);
    const property = await Property.findById(transaction.propertyId).select('postalCode').lean();
    const slots = await VendorAvailabilitySlot.find({ serviceCategory, postalCodes: property?.postalCode, status: 'confirmed_available', startsAt: { $gt: new Date() } }).sort({ startsAt: 1 }).limit(100).lean();
    let nextSlot = null;
    for (const slot of slots) {
      const vendor = await Vendor.findById(slot.vendorId).lean();
      if (!activeCompliance(vendor)) continue;
      const conflict = await JobSchedule.exists({ vendorId: slot.vendorId, status: { $in: ['pending_vendor', 'accepted'] }, proposedStart: { $lt: slot.endsAt }, proposedEnd: { $gt: slot.startsAt } });
      if (!conflict) { nextSlot = slot; break; }
    }
    res.json({
      serviceCategory,
      estimateTurnaround: observedMedian == null ? null : { medianHours: Math.round(observedMedian * 10) / 10, sampleSize: turnaroundHours.length, source: 'historical_sent_estimates' },
      nextSchedulingAvailability: nextSlot ? { slotId: String(nextSlot._id), date: nextSlot.startsAt, endsAt: nextSlot.endsAt, source: 'staff_confirmed_vendor_calendar', guaranteed: false } : null,
      generatedAt: new Date()
    });
  } catch (error) { next(error); }
});

router.post('/transactions/:transactionId/availability-requests', writes, async (req, res, next) => {
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    if (!validId(req.body?.slotId)) return res.status(400).json({ message: 'A valid availability slot is required' });
    const slot = await VendorAvailabilitySlot.findOne({ _id: req.body.slotId, status: 'confirmed_available', startsAt: { $gt: new Date() } }).lean();
    if (!slot) return res.status(409).json({ message: 'This availability window is no longer active' });
    const property = await Property.findById(transaction.propertyId).select('postalCode').lean();
    if (!slot.postalCodes.includes(property?.postalCode)) return res.status(409).json({ message: 'This availability window does not serve the property ZIP code' });
    const vendor = await Vendor.findById(slot.vendorId).lean(); if (!activeCompliance(vendor)) return res.status(409).json({ message: 'The vendor is no longer compliant for this window' });
    const conflict = await JobSchedule.exists({ vendorId: slot.vendorId, status: { $in: ['pending_vendor', 'accepted'] }, proposedStart: { $lt: slot.endsAt }, proposedEnd: { $gt: slot.startsAt } }); if (conflict) return res.status(409).json({ message: 'The vendor now has a conflicting schedule' });
    let orderId;
    if (req.body?.orderId) { if (!validId(req.body.orderId)) return res.status(400).json({ message: 'Invalid work item' }); const order = await Order.findOne({ _id: req.body.orderId, ...orderQueryForTransaction(transaction) }).select('_id').lean(); if (!order) return res.status(404).json({ message: 'Work item not found for this transaction' }); orderId = order._id; }
    const existing = await AgentAvailabilityRequest.findOne({ availabilitySlotId: slot._id, agentUserId: req.user.userId, status: 'requested', expiresAt: { $gt: new Date() } }).lean();
    if (existing) return res.status(409).json({ message: 'You already requested this availability window' });
    const expiresAt = new Date(Math.min(new Date(slot.startsAt).getTime(), Date.now() + 24 * 60 * 60 * 1000));
    const item = await AgentAvailabilityRequest.create({ transactionId: transaction._id, orderId, availabilitySlotId: slot._id, agentUserId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, expiresAt, history: [{ action: 'requested', actorId: req.user.userId }] });
    const staff = await User.find({ role: { $in: ['admin', 'manager', 'account_rep'] }, isActive: true }).select('_id').lean();
    await Notification.insertMany(staff.map(user => ({ userId: user._id, title: 'Agent requested a scheduling window', message: `Review the requested ${slot.serviceCategory} availability before it expires.`, type: 'order', priority: 'medium', actionUrl: '#agent-requests', metadata: { transactionId: transaction._id, availabilityRequestId: item._id } })));
    res.status(201).json({ request: { id: String(item._id), status: item.status, expiresAt } });
  } catch (error) { next(error); }
});

router.post('/availability-requests/:requestId/cancel', writes, async (req, res, next) => {
  try {
    if (!validId(req.params.requestId)) return res.status(400).json({ message: 'Invalid availability request id' });
    const item = await AgentAvailabilityRequest.findOne({ _id: req.params.requestId, agentUserId: req.user.userId, status: 'requested' });
    if (!item) return res.status(404).json({ message: 'Active availability request not found' });
    const transaction = await RealEstateTransaction.findOne({ _id: item.transactionId, ...nowFilter(req.user.userId) }).lean(); if (!transaction || !(await activeMembership(transaction, req.user.userId))) return res.status(404).json({ message: 'Active availability request not found' });
    item.status = 'cancelled'; item.history.push({ action: 'cancelled', actorId: req.user.userId, reason: clean(req.body?.reason, 1000) || 'Cancelled by agent' }); await item.save();
    res.json({ request: { id: String(item._id), status: item.status } });
  } catch (error) { next(error); }
});

router.post('/transactions/:transactionId/requests', writes, uploadRequestDocuments, async (req, res, next) => {
  let storedIds = [];
  let session;
  try {
    const transaction = await scopedTransaction(req, res, 'requestService'); if (!transaction) return;
    const key = clean(req.get('Idempotency-Key'), 100); if (!/^[A-Za-z0-9._:-]{16,100}$/.test(key)) return res.status(400).json({ message: 'A valid Idempotency-Key is required' });
    const portalSubmissionKey = `agent:${req.user.userId}:${key}`;
    const duplicate = await Order.findOne({ portalSubmissionKey }).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').lean();
    if (duplicate) return res.json({ duplicate: true, order: (await enrichOrders([duplicate], [transaction]))[0] });
    const validated = validateAgentRequest(req.body, transaction);
    if (validated.errors.length) return res.status(400).json({ message: validated.errors.join('. '), errors: validated.errors });
    const stored = await storeRequestFiles(req.files, transaction, req.user.userId); storedIds = stored.storedIds;
    session = await mongoose.startSession();
    let order; let wasDuplicate = false;
    await session.withTransaction(async () => {
      const currentTransaction = await RealEstateTransaction.findOne({ _id: transaction._id, ...nowFilter(req.user.userId), 'permissions.requestService': true }).session(session).lean();
      const currentMembership = currentTransaction ? await activeMembership(currentTransaction, req.user.userId, new Date(), session) : null;
      if (!currentTransaction || !currentMembership || currentMembership.permissions?.requestService !== true) throw Object.assign(new Error('Transaction access expired or was revoked before submission completed'), { status: 409 });
      const existing = await Order.findOne({ portalSubmissionKey }).session(session);
      if (existing) { order = existing; wasDuplicate = true; return; }
      const [customer, property, counter, owners, staff] = await Promise.all([
        Customer.findById(transaction.customerId).select('name email phone').session(session).lean(),
        Property.findById(transaction.propertyId).session(session).lean(),
        Counter.findOneAndUpdate({ _id: 'agent_request' }, { $inc: { value: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true, session }),
        PropertyMembership.find({ propertyId: transaction.propertyId, customerId: transaction.customerId, relationship: 'owner', status: 'active' }).select('userId').session(session).lean(),
        User.find({ role: { $in: ['admin', 'manager', 'account_rep'] }, status: { $ne: 'inactive' } }).select('_id').session(session).lean()
      ]);
      if (!customer || !property) throw Object.assign(new Error('Transaction records are unavailable'), { status: 409 });
      const now = new Date(); const payload = validated.payload;
      const requestReference = `AREQ-${String(counter.value).padStart(6, '0')}`;
      [order] = await Order.create([{
        orderId: requestReference, requestReference, transactionId: transaction._id, customerId: customer._id, propertyId: property._id,
        customer: { name: customer.name, email: customer.email, phone: customer.phone, address: [property.addressLine1, property.city, property.state, property.postalCode].filter(Boolean).join(', ') },
        service: payload.serviceCategory, description: payload.scopeOfWork, amount: null, vendorCost: 0, processingFee: 0, profit: 0,
        pricingStatus: 'unquoted', source: 'agent_portal', status: 'new', workflowStatus: 'request_received', portalSubmissionKey,
        priority: ['urgent', 'emergency'].includes(payload.urgency) ? 'high' : payload.urgency === 'soon' ? 'medium' : 'low',
        customerIntake: { preferredTiming: payload.preferredTiming, accessInstructions: payload.accessInstructions, completedAt: now },
        residentialRequest: { serviceCategory: payload.serviceCategory, urgency: payload.urgency, preferredTiming: payload.preferredTiming, accessInstructions: payload.accessInstructions, targetCompletionDeadline: payload.targetCompletionDeadline, transactionId: transaction._id, submittedBy: req.user.userId, submittedByRole: 'real_estate_agent', isEmergency: payload.urgency === 'emergency' },
        documents: stored.documents,
        customerRequestHistory: [{ type: 'submitted', requestedBy: req.user.userId, requestedAt: now, preferredTiming: payload.preferredTiming }]
      }], { session });
      await PortalActivity.insertMany([
        { userId: req.user.userId, customerId: customer._id, propertyId: property._id, orderId: order._id, type: 'agent_service_requested', title: 'Service requested', summary: `${payload.serviceCategory} · ${requestReference}`, occurredAt: now, metadata: { submittedByRole: 'real_estate_agent', transactionId: transaction._id, targetCompletionDeadline: payload.targetCompletionDeadline } },
        ...owners.map(owner => ({ userId: owner.userId, customerId: customer._id, propertyId: property._id, orderId: order._id, type: 'agent_service_requested', title: 'Your agent requested service', summary: `${payload.serviceCategory} · ${requestReference}`, occurredAt: now }))
      ], { session });
      await Notification.insertMany([
        ...owners.map(owner => ({ userId: owner.userId, title: 'Your agent requested service', message: `${payload.serviceCategory} was requested for ${property.label || property.addressLine1}. You retain estimate approval and payment control.`, type: 'order', priority: payload.urgency === 'emergency' ? 'high' : 'medium', actionUrl: '#home', metadata: { orderId: order._id, propertyId: property._id, transactionId: transaction._id } })),
        ...staff.map(user => ({ userId: user._id, title: payload.urgency === 'emergency' ? 'Emergency agent request' : 'New agent service request', message: `${customer.name} has a ${payload.serviceCategory} request submitted by an authorized agent.`, type: 'order', priority: ['urgent', 'emergency'].includes(payload.urgency) ? 'high' : 'medium', actionUrl: '#agent-requests', metadata: { orderId: order._id, propertyId: property._id, transactionId: transaction._id } }))
      ], { session });
    });
    if (wasDuplicate && storedIds.length && mongoose.connection.db) { const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }); await Promise.all(storedIds.map(fileId => bucket.delete(fileId).catch(() => {}))); storedIds = []; }
    await publishPortalEvent({ eventType: 'service_request_created', sourcePortal: 'agent', targetPortals: ['crm', 'residential', 'vendor'], transactionId: transaction._id, orderId: order._id, customerId: transaction.customerId, propertyId: transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `agent-request:${order._id}`, payload: { requestReference: order.requestReference, service: order.service, workflowStatus: order.workflowStatus, urgency: order.residentialRequest?.urgency, targetCompletionDeadline: order.residentialRequest?.targetCompletionDeadline, approvalRequired: true, paymentAuthority: 'homeowner' } });
    const enriched = (await enrichOrders([order.toObject ? order.toObject() : order], [transaction]))[0];
    res.status(wasDuplicate ? 200 : 201).json({ duplicate: wasDuplicate, order: enriched });
  } catch (error) {
    if (storedIds.length && mongoose.connection.db) { const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }); await Promise.all(storedIds.map(fileId => bucket.delete(fileId).catch(() => {}))); }
    if (error?.code === 11000) return res.status(409).json({ message: 'This request was already submitted' }); next(error);
  } finally { if (session) await session.endSession(); }
});

router.patch('/orders/:orderId/request', writes, async (req, res, next) => {
  try {
    const found = await scopedOrder(req, res, 'requestService'); if (!found) return;
    if (completedOrder(found.order) || cancelledOrder(found.order)) return res.status(409).json({ message: 'Completed or cancelled work cannot be changed' });
    const action = clean(req.body?.action, 20); const reason = clean(req.body?.reason, 1000); const preferredTiming = clean(req.body?.preferredTiming, 500);
    if (!['cancel', 'reschedule', 'amend'].includes(action)) return res.status(400).json({ message: 'Select cancel, reschedule, or amend' });
    const updates = {}; const history = { requestedBy: req.user.userId, requestedAt: new Date(), reason, preferredTiming };
    if (action === 'cancel') { if (!reason) return res.status(400).json({ message: 'Cancellation reason is required' }); updates.cancellationRequest = { status: 'pending', reason, requestedAt: history.requestedAt, requestedBy: req.user.userId }; history.type = 'cancel_requested'; }
    if (action === 'reschedule') { if (!preferredTiming) return res.status(400).json({ message: 'Preferred timing is required' }); updates.rescheduleRequest = { status: 'pending', preferredTiming, reason, requestedAt: history.requestedAt, requestedBy: req.user.userId }; history.type = 'reschedule_requested'; }
    if (action === 'amend') {
      if (!['request_received', 'quote_collection'].includes(found.order.workflowStatus)) return res.status(409).json({ message: 'This request can no longer be amended; send a message instead' });
      const description = clean(req.body?.description, 5000); const urgency = clean(req.body?.urgency, 20); if (description) updates.description = description; if (['routine', 'soon', 'urgent', 'emergency'].includes(urgency)) updates['residentialRequest.urgency'] = urgency; if (preferredTiming) updates['residentialRequest.preferredTiming'] = preferredTiming; history.type = 'amend_requested';
    }
    const order = await Order.findByIdAndUpdate(found.order._id, { $set: updates, $push: { customerRequestHistory: history } }, { new: true }).populate('vendor', 'name legalBusinessName companyName category rocNumber rocLicenseNumber').lean();
    const staff = await User.find({ role: { $in: ['admin', 'manager', 'account_rep'] }, isActive: true }).select('_id').lean();
    if (staff.length) await Notification.insertMany(staff.map(user => ({ userId: user._id, title: action === 'cancel' ? 'Agent requested cancellation' : action === 'reschedule' ? 'Agent requested rescheduling' : 'Agent amended a service request', message: `${order.requestReference || order.orderId} requires review.`, type: 'order', priority: action === 'cancel' ? 'high' : 'medium', actionUrl: '#agent-requests', metadata: { orderId: order._id, transactionId: found.transaction._id } })));
    res.json({ order: (await enrichOrders([order], [found.transaction]))[0] });
  } catch (error) { next(error); }
});

router.get('/orders/:orderId', async (req, res, next) => { try { const found = await scopedOrder(req, res); if (!found) return; res.json({ order: (await enrichOrders([found.order], [found.transaction]))[0], transaction: serializeTransaction(found.transaction) }); } catch (error) { next(error); } });
router.get('/orders/:orderId/documents/:documentId', async (req, res, next) => { try { const found = await scopedOrder(req, res, 'viewDocuments'); if (!found) return; const document = (found.order.documents || []).find(item => clientDocumentAllowed(item) && item.documentId === req.params.documentId); if (!document?.fileId || !ObjectId.isValid(String(document.fileId))) return res.status(404).json({ message: 'Document not found' }); if (!mongoose.connection.db) return res.status(503).json({ message: 'File storage is not ready' }); const filename = clean(document.name, 180).replace(/[\r\n"\\]/g, '_'); res.set({ 'Content-Type': document.type || 'application/octet-stream', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }); new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' }).openDownloadStream(new ObjectId(String(document.fileId))).on('error', next).pipe(res); } catch (error) { next(error); } });
router.get('/orders/:orderId/messages', async (req, res, next) => { try { const found = await scopedOrder(req, res, 'message'); if (!found) return; const messages = await ResidentialMessage.find({ orderId: found.order._id, propertyId: found.order.propertyId, status: 'sent' }).sort({ createdAt: 1 }).limit(200).lean(); await ResidentialMessage.updateMany({ _id: { $in: messages.map(item => item._id) }, 'readBy.userId': { $ne: req.user.userId } }, { $push: { readBy: { userId: req.user.userId, readAt: new Date() } } }); res.json({ data: messages.map(item => ({ ...serializeMessage(item), isRead: true })) }); } catch (error) { next(error); } });
router.post('/orders/:orderId/messages', writes, async (req, res, next) => { try { const found = await scopedOrder(req, res, 'message'); if (!found) return; const body = clean(req.body?.body, 3000); if (!body) return res.status(400).json({ message: 'Message is required' }); const message = await ResidentialMessage.create({ orderId: found.order._id, propertyId: found.order.propertyId, customerId: found.order.customerId, senderUserId: req.user.userId, senderType: 'agent', body, readBy: [{ userId: req.user.userId, readAt: new Date() }] }); const owners = await PropertyMembership.find({ propertyId: found.order.propertyId, customerId: found.order.customerId, relationship: 'owner', status: 'active' }).select('userId').lean(); await Promise.all([PortalActivity.create({ userId: req.user.userId, customerId: found.order.customerId, propertyId: found.order.propertyId, orderId: found.order._id, type: 'agent_message_sent', title: 'Real estate agent sent a message', summary: `Message added to ${found.order.requestReference || found.order.orderId}.` }), publishPortalEvent({ eventType: 'order_message_sent', sourcePortal: 'agent', targetPortals: ['crm', 'residential'], transactionId: found.transaction._id, orderId: found.order._id, customerId: found.order.customerId, propertyId: found.order.propertyId, actorUserId: req.user.userId, dedupeKey: `agent-message:${message._id}`, payload: { messageId: String(message._id), senderType: 'agent', requestReference: found.order.requestReference || found.order.orderId } }), ...(owners.map(owner => Notification.create({ userId: owner.userId, title: 'Message from your real estate agent', message: `A new message was added to ${found.order.requestReference || found.order.orderId}.`, type: 'order', priority: 'medium', actionUrl: '#messages', metadata: { orderId: found.order._id, propertyId: found.order.propertyId, transactionId: found.transaction._id } })))]); res.status(201).json({ message: { ...serializeMessage(message), isRead: true } }); } catch (error) { next(error); } });

router.get('/referrals', async (req, res, next) => { try {
  await expireAgentTransactions(req.user.userId);
  const [referrals, profile] = await Promise.all([AgentReferralAttribution.find({ agentUserId: req.user.userId }).sort({ attributedAt: -1 }).lean(), RealEstateAgentProfile.findOne({ userId: req.user.userId }).select('referralCode').lean()]);
  const transactions = await RealEstateTransaction.find({ _id: { $in: referrals.map(item => item.transactionId) } }).select('_id label closeDate status').lean(); const transactionMap = new Map(transactions.map(item => [String(item._id), item]));
  const properties = await Property.find({ _id: { $in: referrals.map(item => item.propertyId) } }).select('_id label').lean(); const propertyMap = new Map(properties.map(item => [String(item._id), item]));
  const orders = referrals.length ? await Order.find(orderQueryForTransactions(transactions)).select('transactionId residentialRequest.transactionId customerId propertyId workflowStatus status createdAt completedAt').lean() : [];
  let convertedClients = 0; let convertedJobs = 0; let completedJobs = 0;
  const data = referrals.map(item => { const related = orders.filter(order => String(orderTransactionId(order)) === String(item.transactionId)); const converted = related.length; const completed = related.filter(order => order.completedAt || order.workflowStatus === 'completed').length; if (converted) convertedClients += 1; convertedJobs += converted; completedJobs += completed; return serializeReferral(item, { status: converted ? 'converted' : 'attributed', convertedAt: related[0]?.createdAt, convertedJobCount: converted, completedJobCount: completed, transaction: transactionMap.get(String(item.transactionId)), property: propertyMap.get(String(item.propertyId)) }); });
  const ledger = await AgentReferralLedger.find({ agentUserId: req.user.userId, status: { $in: ['approved', 'issued'] } }).select('transactionId units label status approvedAt issuedAt').sort({ createdAt: -1 }).lean();
  res.json({ data, totals: { leads: referrals.length, convertedClients, convertedJobs, completedJobs, approvedRewardUnits: ledger.reduce((sum, item) => sum + Number(item.units || 0), 0) }, rewards: ledger.map(item => ({ id: String(item._id), transactionId: String(item.transactionId), units: item.units, label: item.label, status: item.status, approvedAt: item.approvedAt, issuedAt: item.issuedAt })), referralCode: profile?.referralCode || null });
} catch (error) { next(error); } });

router.use((error, _req, res, _next) => { console.error('Agent portal error:', error?.name || 'Error', error?.message || ''); if (error?.code === 11000) return res.status(409).json({ message: 'A pending invitation already exists for this homeowner and property' }); res.status(error.status || (['ValidationError', 'CastError'].includes(error.name) ? 400 : 500)).json({ message: error.message || 'Agent portal request failed' }); });
module.exports = router;
