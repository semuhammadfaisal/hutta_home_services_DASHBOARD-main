const express = require('express');
const mongoose = require('mongoose');
const AgentClientInvitation = require('../models/AgentClientInvitation');
const AgentReferralAttribution = require('../models/AgentReferralAttribution');
const Customer = require('../models/Customer');
const Notification = require('../models/Notification');
const PortalActivity = require('../models/PortalActivity');
const Property = require('../models/Property');
const PropertyMembership = require('../models/PropertyMembership');
const RealEstateAgentProfile = require('../models/RealEstateAgentProfile');
const RealEstateTransaction = require('../models/RealEstateTransaction');
const { calculateAccessExpiry, hashInvitationToken, membershipPermissions, propertyFingerprint } = require('../utils/agentAccess');
const { serializeClientInvitation, serializeTransaction } = require('../utils/agentSerializers');
const { validateProperty } = require('../utils/residentialProperties');
const { publishPortalEvent } = require('../utils/portalIntegration');

const router = express.Router();
const CONSENT_VERSION = 'agent-property-access-v1';
const CONSENT_TEXT = 'I confirm this property information and authorize the named real estate agent to request service, view status and authorized documents, and message through SMPLfix for this transaction until access expires. I retain estimate approval, payment authority, and ownership of my account.';
const clean = (value, max) => String(value || '').trim().slice(0, max);
const ownerPermissions = () => ({ view: true, requestService: true, approveEstimates: true, manageBilling: true, manageProperty: true });

function tokenFrom(req) { return String(req.get('x-invitation-token') || req.body?.token || ''); }
function validToken(value) { return /^[A-Za-z0-9_-]{32,100}$/.test(value); }
function emailMatches(customer, email) { return [customer?.email, ...(customer?.emails || []).map(item => item.address)].filter(Boolean).some(value => String(value).trim().toLowerCase() === email); }
function effectivePermissions(invited, approved) {
  return {
    viewStatus: invited?.viewStatus === true && approved?.viewStatus === true,
    requestService: invited?.requestService === true && approved?.requestService === true,
    uploadInspection: invited?.uploadInspection === true && approved?.uploadInspection === true,
    viewDocuments: invited?.viewDocuments === true && approved?.viewDocuments === true,
    message: invited?.message === true && approved?.message === true
  };
}

async function publishAcceptanceSideEffects({ invitation, transaction, customer, property, homeownerUserId, now }) {
  const jobs = [
    AgentReferralAttribution.updateOne({ transactionId: transaction._id }, { $setOnInsert: { agentUserId: invitation.agentUserId, customerId: customer._id, propertyId: property._id, source: 'agent_invitation', status: 'attributed', attributedAt: now } }, { upsert: true }),
    PortalActivity.create([{ userId: homeownerUserId, customerId: customer._id, propertyId: property._id, type: 'agent_relationship_approved', title: 'Agent access approved', summary: `${invitation.transactionLabel} is connected until ${invitation.accessEndsAt.toISOString()}.` }, { userId: invitation.agentUserId, customerId: customer._id, propertyId: property._id, type: 'client_invitation_accepted', title: 'Homeowner accepted invitation', summary: `${invitation.transactionLabel} was added to your portfolio.` }]),
    Notification.insertMany([{ userId: homeownerUserId, title: 'Agent access approved', message: `${invitation.transactionLabel} is connected. You retain estimate approval and payment authority.`, type: 'success', metadata: { transactionId: transaction._id, propertyId: property._id } }, { userId: invitation.agentUserId, title: 'Homeowner accepted your invitation', message: `${invitation.transactionLabel} is now active in your portfolio.`, type: 'success', metadata: { transactionId: transaction._id, propertyId: property._id } }])
  ];
  const settled = await Promise.allSettled(jobs); const failed = settled.filter(item => item.status === 'rejected');
  if (failed.length) console.error('Agent invitation acceptance side effect failed:', failed.map(item => `${item.reason?.name || 'Error'}:${item.reason?.message || 'unknown'}`).join(' | '));
}

router.get('/access', async (req, res, next) => {
  try {
    const ownerMemberships = await PropertyMembership.find({
      userId: req.user.userId,
      relationship: 'owner',
      status: 'active',
      'permissions.manageProperty': true
    }).select('customerId propertyId').lean();
    if (!ownerMemberships.length) return res.json({ data: [] });
    const allowed = new Set(ownerMemberships.map(item => `${item.customerId}:${item.propertyId}`));
    const transactions = await RealEstateTransaction.find({
      customerId: { $in: ownerMemberships.map(item => item.customerId) },
      propertyId: { $in: ownerMemberships.map(item => item.propertyId) },
      status: { $in: ['active', 'revoked', 'closed'] }
    }).sort({ updatedAt: -1 }).limit(100).lean();
    const scoped = transactions.filter(item => allowed.has(`${item.customerId}:${item.propertyId}`));
    const [agents, properties] = await Promise.all([
      RealEstateAgentProfile.find({ userId: { $in: scoped.map(item => item.agentUserId) } }).select('userId displayName brokerageName').lean(),
      Property.find({ _id: { $in: scoped.map(item => item.propertyId) } }).select('label addressLine1 addressLine2 city state postalCode propertyType status').lean()
    ]);
    const agentMap = new Map(agents.map(item => [String(item.userId), item]));
    const propertyMap = new Map(properties.map(item => [String(item._id), item]));
    res.set('Cache-Control', 'private, no-store').json({ data: scoped.map(item => ({
      transaction: serializeTransaction(item, { property: propertyMap.get(String(item.propertyId)) }),
      agent: {
        displayName: agentMap.get(String(item.agentUserId))?.displayName || 'Real estate agent',
        brokerageName: agentMap.get(String(item.agentUserId))?.brokerageName || ''
      },
      accessExtensionRequest: (() => { const request = (item.accessExtensionRequests || []).find(entry => entry.status === 'pending'); return request ? { id: String(request._id), requestedEndsAt: request.requestedEndsAt, reason: request.reason, requestedAt: request.requestedAt } : null; })(),
      capabilities: { canRevoke: item.status === 'active', canDecideExtension: item.status === 'active' && (item.accessExtensionRequests || []).some(entry => entry.status === 'pending'), agentCanApproveEstimates: false, agentCanManageBilling: false }
    })) });
  } catch (error) { next(error); }
});

router.get('/preview', async (req, res, next) => {
  try {
    const token = tokenFrom(req); if (!validToken(token)) return res.status(400).json({ message: 'A valid invitation token is required' });
    const hash = hashInvitationToken(token); const email = String(req.user.email || '').toLowerCase(); const now = new Date();
    let invitation = await AgentClientInvitation.findOne({ tokenHash: hash, homeownerEmail: email }).lean();
    if (!invitation) return res.status(404).json({ message: 'Invitation not found for this account' });
    if (invitation.status === 'pending' && invitation.expiresAt <= now) {
      invitation = await AgentClientInvitation.findOneAndUpdate({ _id: invitation._id, status: 'pending' }, { $set: { status: 'expired' }, $push: { history: { action: 'expired', actorId: req.user.userId } } }, { new: true }).lean();
    }
    const agent = await RealEstateAgentProfile.findOne({ userId: invitation.agentUserId }).select('displayName brokerageName').lean();
    if (invitation.status !== 'pending') return res.status(410).json({ message: `This invitation is ${invitation.status}.`, status: invitation.status });
    await AgentClientInvitation.updateOne({ _id: invitation._id, status: 'pending', 'history.action': { $ne: 'viewed' } }, { $push: { history: { action: 'viewed', actorId: req.user.userId } } });
    res.set('Cache-Control', 'private, no-store').json({ invitation: serializeClientInvitation(invitation, { includeEmail: false }), agent: { displayName: agent?.displayName || 'Your real estate agent', brokerageName: agent?.brokerageName }, consent: { version: CONSENT_VERSION, text: CONSENT_TEXT }, accountEmail: email });
  } catch (error) { next(error); }
});

router.post('/accept', async (req, res, next) => {
  const token = tokenFrom(req);
  if (!validToken(token)) return res.status(400).json({ message: 'A valid invitation token is required' });
  if (req.body?.propertyConfirmed !== true || req.body?.consentAccepted !== true || clean(req.body?.typedName, 160).length < 2) return res.status(400).json({ message: 'Property confirmation, explicit consent, and typed name are required' });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const now = new Date(); const email = String(req.user.email || '').toLowerCase(); const tokenHash = hashInvitationToken(token);
      const invitation = await AgentClientInvitation.findOneAndUpdate({ tokenHash, homeownerEmail: email, status: 'pending', expiresAt: { $gt: now } }, { $set: { status: 'processing' } }, { new: true, session });
      if (!invitation) {
        const accepted = await AgentClientInvitation.findOne({ tokenHash, homeownerEmail: email, status: 'accepted', acceptedByUserId: req.user.userId }).session(session);
        const acceptedTransaction = accepted?.transactionId ? await RealEstateTransaction.findOne({ _id: accepted.transactionId, status: 'active' }).session(session) : null;
        if (accepted && acceptedTransaction) { result = { invitation: accepted, transaction: acceptedTransaction, alreadyAccepted: true }; return; }
        throw Object.assign(new Error('This invitation is expired, revoked, already accepted, or belongs to another account'), { status: 410 });
      }
      if (invitation.existingPropertyId && req.body?.propertyCorrections) throw Object.assign(new Error('An existing property cannot be changed during invitation acceptance'), { status: 400 });
      let proposedProperty = invitation.proposedProperty?.toObject?.() || invitation.proposedProperty || {};
      if (!invitation.existingPropertyId && req.body?.propertyCorrections) {
        const corrections = req.body.propertyCorrections;
        if (!corrections || typeof corrections !== 'object' || Array.isArray(corrections)) throw Object.assign(new Error('Property corrections must be an object'), { status: 400 });
        const allowed = ['label', 'addressLine1', 'addressLine2', 'city', 'state', 'postalCode', 'propertyType'];
        const supplied = Object.fromEntries(allowed.filter(field => Object.prototype.hasOwnProperty.call(corrections, field)).map(field => [field, corrections[field]]));
        const validated = validateProperty({ ...proposedProperty, ...supplied, confirmAuthority: true });
        if (validated.errors.length) throw Object.assign(new Error(validated.errors.join('. ')), { status: 400 });
        proposedProperty = Object.fromEntries(allowed.map(field => [field, validated.data[field]]));
        invitation.proposedProperty = proposedProperty;
        invitation.propertyFingerprint = propertyFingerprint(proposedProperty);
        invitation.history.push({ action: 'property_corrected', actorId: req.user.userId, reason: 'Homeowner corrected proposed property details before consent' });
      }
      const permissions = effectivePermissions(invitation.permissions, req.body?.permissions);
      if (!permissions.viewStatus) throw Object.assign(new Error('Status access must be approved to connect the transaction'), { status: 400 });

      let customer;
      if (invitation.existingCustomerId) {
        customer = await Customer.findById(invitation.existingCustomerId).session(session);
        if (!customer || !emailMatches(customer, email)) throw Object.assign(new Error('Property ownership could not be confirmed'), { status: 409 });
      } else {
        const customers = await Customer.find({ $or: [{ email }, { 'emails.address': email }] }).collation({ locale: 'en', strength: 2 }).session(session);
        if (customers.length > 1) throw Object.assign(new Error('Multiple customer records require staff review before access can be granted'), { status: 409 });
        customer = customers[0] || (await Customer.create([{ name: clean(req.user.firstName + ' ' + req.user.lastName, 160) || invitation.homeownerName || email, email, customerType: 'residential', status: 'active' }], { session }))[0];
      }

      let property;
      if (invitation.existingPropertyId) {
        property = await Property.findOne({ _id: invitation.existingPropertyId, ownerCustomerId: customer._id, status: 'active' }).session(session);
        if (!property) throw Object.assign(new Error('The selected property ownership conflicts with this account'), { status: 409 });
      } else {
        const validated = validateProperty({ ...proposedProperty, confirmAuthority: true });
        if (validated.errors.length) throw Object.assign(new Error(validated.errors.join('. ')), { status: 400 });
        const proposedFingerprint = propertyFingerprint(proposedProperty);
        const matchingProperties = await Property.find({
          status: 'active',
          $or: [{ residentialAddressKey: validated.addressKey }, { city: proposedProperty.city, state: proposedProperty.state }]
        }).collation({ locale: 'en', strength: 2 }).session(session);
        property = matchingProperties.find(item => propertyFingerprint(item) === proposedFingerprint);
        if (property && String(property.ownerCustomerId) !== String(customer._id)) throw Object.assign(new Error('This property is owned by another customer record and requires staff review'), { status: 409 });
        if (!property) property = (await Property.create([{ ownerCustomerId: customer._id, ...proposedProperty, residentialAddressKey: validated.addressKey, source: 'manual' }], { session }))[0];
      }

      const existingOwner = await PropertyMembership.findOne({ propertyId: property._id, relationship: 'owner', status: 'active' }).session(session);
      if (existingOwner && (String(existingOwner.userId) !== String(req.user.userId) || String(existingOwner.customerId) !== String(customer._id))) throw Object.assign(new Error('This property is owned by another portal account and requires staff review'), { status: 409 });
      await PropertyMembership.findOneAndUpdate({ userId: req.user.userId, propertyId: property._id }, { $set: { customerId: customer._id, relationship: 'owner', permissions: ownerPermissions(), status: 'active', startsAt: now, endsAt: null, revokedAt: null }, $setOnInsert: { createdBy: req.user.userId } }, { upsert: true, new: true, session, setDefaultsOnInsert: true });

      const existingAgentAccess = await PropertyMembership.exists({ userId: invitation.agentUserId, propertyId: property._id, relationship: 'agent', status: 'active', endsAt: { $gt: now } }).session(session);
      if (existingAgentAccess) throw Object.assign(new Error('This agent is already linked to the property'), { status: 409 });
      const transaction = (await RealEstateTransaction.create([{ agentUserId: invitation.agentUserId, customerId: customer._id, propertyId: property._id, label: invitation.transactionLabel, closeDate: invitation.closeDate, accessRule: invitation.accessRule, graceDays: invitation.graceDays, accessEndsAt: invitation.accessEndsAt, status: 'active', permissions, acceptedAt: now, createdBy: invitation.agentUserId, accessHistory: [{ action: 'created', actorId: invitation.agentUserId, newEndsAt: invitation.accessEndsAt }, { action: 'invited', actorId: invitation.agentUserId, newEndsAt: invitation.accessEndsAt }, { action: 'accepted', actorId: req.user.userId, newEndsAt: invitation.accessEndsAt }] }], { session }))[0];
      await PropertyMembership.findOneAndUpdate({ userId: invitation.agentUserId, propertyId: property._id }, { $set: { customerId: customer._id, relationship: 'agent', permissions: membershipPermissions(permissions), status: 'active', startsAt: now, endsAt: invitation.accessEndsAt, revokedAt: null, sourceTransactionId: transaction._id, accessApprovedBy: req.user.userId }, $setOnInsert: { createdBy: invitation.agentUserId } }, { upsert: true, new: true, session, setDefaultsOnInsert: true });

      invitation.status = 'accepted'; invitation.acceptedAt = now; invitation.acceptedByUserId = req.user.userId; invitation.acceptedCustomerId = customer._id; invitation.acceptedPropertyId = property._id; invitation.transactionId = transaction._id; invitation.consent = { version: CONSENT_VERSION, text: CONSENT_TEXT, typedName: clean(req.body.typedName, 160), propertyConfirmed: true, permissions, acceptedAt: now, ipAddress: clean(req.ip, 80) }; invitation.history.push({ action: 'accepted', actorId: req.user.userId }); await invitation.save({ session });
      result = { invitation, transaction, customer, property, acceptedAt: now, alreadyAccepted: false };
    });
    if (!result.alreadyAccepted) {
      try { await publishAcceptanceSideEffects({ invitation: result.invitation, transaction: result.transaction, customer: result.customer, property: result.property, homeownerUserId: req.user.userId, now: result.acceptedAt }); }
      catch (sideEffectError) { console.error('Agent invitation acceptance side effects could not start:', sideEffectError?.name || 'Error', sideEffectError?.message || ''); }
    }
    let invitationPayload; let transactionPayload;
    try { invitationPayload = serializeClientInvitation(result.invitation, { includeEmail: false }); transactionPayload = serializeTransaction(result.transaction); }
    catch (serializationError) {
      console.error('Agent invitation success response serialization failed:', serializationError?.name || 'Error', serializationError?.message || '');
      invitationPayload = { id: String(result.invitation._id), status: 'accepted', transactionId: String(result.transaction._id) };
      transactionPayload = { id: String(result.transaction._id), status: result.transaction.status || 'active' };
    }
    await publishPortalEvent({ eventType: 'homeowner_agent_access_accepted', sourcePortal: 'residential', targetPortals: ['crm', 'agent'], transactionId: result.transaction._id, customerId: result.transaction.customerId, propertyId: result.transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `agent-access-accepted:${result.transaction._id}`, payload: { status: result.transaction.status, accessEndsAt: result.transaction.accessEndsAt, permissions: result.transaction.permissions, approvalAuthority: 'homeowner', paymentAuthority: 'homeowner' } });
    res.status(result.alreadyAccepted ? 200 : 201).json({ invitation: invitationPayload, transaction: transactionPayload, alreadyAccepted: result.alreadyAccepted, capabilities: { homeownerOwnsAccount: true, agentCanApproveEstimates: false, agentCanManageBilling: false } });
  } catch (error) { next(error); } finally { await session.endSession(); }
});

router.post('/transactions/:transactionId/revoke', async (req, res, next) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.transactionId || ''))) return res.status(400).json({ message: 'Invalid transaction id' });
    const reason = clean(req.body?.reason, 1000); if (reason.length < 5) return res.status(400).json({ message: 'A revocation reason is required' });
    const transaction = await RealEstateTransaction.findOne({ _id: req.params.transactionId, status: 'active' });
    if (!transaction) return res.status(404).json({ message: 'Agent access not found' });
    const owner = await PropertyMembership.findOne({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, relationship: 'owner', status: 'active', 'permissions.manageProperty': true }).lean();
    if (!owner) return res.status(404).json({ message: 'Agent access not found' });
    const now = new Date(); const previousEndsAt = transaction.accessEndsAt;
    transaction.status = 'revoked'; transaction.revokedAt = now; transaction.accessEndsAt = now; transaction.accessHistory.push({ action: 'revoked', actorId: req.user.userId, previousEndsAt, newEndsAt: now, reason }); await transaction.save();
    await Promise.all([
      PropertyMembership.updateOne({ userId: transaction.agentUserId, propertyId: transaction.propertyId, sourceTransactionId: transaction._id, relationship: 'agent' }, { $set: { status: 'revoked', revokedAt: now, endsAt: now } }),
      AgentClientInvitation.updateOne({ transactionId: transaction._id, status: 'accepted' }, { $set: { status: 'revoked', revokedAt: now, revokedBy: req.user.userId, revocationReason: reason }, $push: { history: { action: 'revoked', actorId: req.user.userId, reason } } }),
      PortalActivity.create({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_access_revoked', title: 'Agent access revoked', summary: transaction.label }),
      PortalActivity.create({ userId: transaction.agentUserId, customerId: transaction.customerId, propertyId: transaction.propertyId, type: 'agent_access_revoked', title: 'Homeowner revoked transaction access', summary: transaction.label }),
      Notification.create({ userId: transaction.agentUserId, title: 'Transaction access revoked', message: `The homeowner revoked your access to ${transaction.label}.`, type: 'warning', metadata: { transactionId: transaction._id } })
    ]);
    await publishPortalEvent({ eventType: 'homeowner_agent_access_revoked', sourcePortal: 'residential', targetPortals: ['crm', 'agent'], transactionId: transaction._id, customerId: transaction.customerId, propertyId: transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `agent-access-revoked:${transaction._id}:${now.toISOString()}`, payload: { status: 'revoked', revokedAt: now, approvalAuthority: 'homeowner', paymentAuthority: 'homeowner' } });
    res.json({ transaction: { id: String(transaction._id), status: 'revoked', revokedAt: now }, capabilities: { agentCanApproveEstimates: false, agentCanManageBilling: false } });
  } catch (error) { next(error); }
});

router.post('/transactions/:transactionId/extension-requests/:requestId/decision', async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.transactionId || '')) || !mongoose.Types.ObjectId.isValid(String(req.params.requestId || ''))) return res.status(400).json({ message: 'Invalid access extension request' });
    const decision = clean(req.body?.decision, 20); const decisionNote = clean(req.body?.decisionNote, 1000); if (!['approve', 'deny'].includes(decision)) return res.status(400).json({ message: 'Choose approve or deny' });
    let result;
    await session.withTransaction(async () => {
      const transaction = await RealEstateTransaction.findOne({ _id: req.params.transactionId, status: 'active', accessEndsAt: { $gt: new Date() } }).session(session);
      if (!transaction) throw Object.assign(new Error('Active agent access not found'), { status: 404 });
      const owner = await PropertyMembership.findOne({ userId: req.user.userId, customerId: transaction.customerId, propertyId: transaction.propertyId, relationship: 'owner', status: 'active', 'permissions.manageProperty': true }).session(session);
      if (!owner) throw Object.assign(new Error('Active agent access not found'), { status: 404 });
      const request = transaction.accessExtensionRequests.id(req.params.requestId); if (!request || request.status !== 'pending') throw Object.assign(new Error('Pending extension request not found'), { status: 404 });
      const maximum = calculateAccessExpiry(transaction.closeDate, 30); if (request.requestedEndsAt > maximum) throw Object.assign(new Error('Requested access exceeds the 30-day post-closing limit'), { status: 409 });
      const now = new Date(); request.status = decision === 'approve' ? 'approved' : 'denied'; request.decidedAt = now; request.decidedBy = req.user.userId; request.decisionNote = decisionNote;
      if (decision === 'approve') { const previousEndsAt = transaction.accessEndsAt; transaction.accessEndsAt = request.requestedEndsAt; transaction.extendedAt = now; transaction.accessRule = 'close_plus_days'; transaction.graceDays = Math.min(30, Math.max(0, Math.ceil((request.requestedEndsAt - calculateAccessExpiry(transaction.closeDate, 0)) / 86400000))); transaction.accessHistory.push({ action: 'extended', actorId: req.user.userId, previousEndsAt, newEndsAt: request.requestedEndsAt, reason: request.reason }); await PropertyMembership.updateOne({ userId: transaction.agentUserId, sourceTransactionId: transaction._id, relationship: 'agent', status: 'active' }, { $set: { endsAt: request.requestedEndsAt } }, { session }); }
      await transaction.save({ session }); result = { transaction, request };
    });
    const approved = result.request.status === 'approved'; await Promise.all([Notification.create({ userId: result.transaction.agentUserId, title: approved ? 'Access extension approved' : 'Access extension declined', message: approved ? `The homeowner extended access to ${result.transaction.label}.` : `The homeowner declined additional access time for ${result.transaction.label}.`, type: approved ? 'success' : 'warning', priority: 'medium', actionUrl: '#transactions', metadata: { transactionId: result.transaction._id } }), PortalActivity.create({ userId: req.user.userId, customerId: result.transaction.customerId, propertyId: result.transaction.propertyId, type: approved ? 'agent_access_extension_approved' : 'agent_access_extension_denied', title: approved ? 'Agent access extended' : 'Agent extension declined', summary: result.transaction.label }), publishPortalEvent({ eventType: approved ? 'access_extension_approved' : 'access_extension_denied', sourcePortal: 'residential', targetPortals: ['crm', 'agent'], transactionId: result.transaction._id, customerId: result.transaction.customerId, propertyId: result.transaction.propertyId, actorUserId: req.user.userId, dedupeKey: `access-extension-decision:${result.request._id}`, payload: { requestId: String(result.request._id), status: result.request.status, accessEndsAt: result.transaction.accessEndsAt, approvalAuthority: 'homeowner', paymentAuthority: 'homeowner' } })]);
    res.json({ request: { id: String(result.request._id), status: result.request.status, decidedAt: result.request.decidedAt }, transaction: serializeTransaction(result.transaction) });
  } catch (error) { next(error); } finally { await session.endSession(); }
});

router.use((error, _req, res, _next) => {
  console.error('Agent client invitation error:', error?.name || 'Error', error?.code || '', error?.message || '');
  if (error?.status) return res.status(error.status).json({ message: error.message });
  if (error?.code === 11000) return res.status(409).json({ message: 'This property or access relationship already exists. Refresh the invitation before trying again.' });
  if (['ValidationError', 'CastError'].includes(error?.name)) return res.status(400).json({ message: 'The invitation data could not be validated. Review the property information and try again.' });
  if (/transaction numbers are only allowed|replica set|transaction support/i.test(String(error?.message || ''))) return res.status(503).json({ message: 'Secure invitation processing is temporarily unavailable. Please try again shortly.' });
  return res.status(500).json({ message: 'Invitation request failed. No access was granted; please try again.' });
});
module.exports = router;
module.exports.CONSENT_TEXT = CONSENT_TEXT;
module.exports.CONSENT_VERSION = CONSENT_VERSION;
module.exports.publishAcceptanceSideEffects = publishAcceptanceSideEffects;
