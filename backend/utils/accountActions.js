const AccountAction = require('../models/AccountAction');
const Customer = require('../models/Customer');
const EmailOutbox = require('../models/EmailOutbox');
const Property = require('../models/Property');
const PropertyMembership = require('../models/PropertyMembership');
const User = require('../models/User');
const Vendor = require('../models/Vendor');
const VendorPortalMembership = require('../models/VendorPortalMembership');
const { encryptToken, generateToken, hashIp, hashToken, passwordError } = require('./accountSecurity');

const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

function normalizedEmail(value) { return String(value || '').trim().toLowerCase(); }
function portalForRole(role) { return ['admin', 'manager', 'account_rep'].includes(role) ? 'crm' : role; }

async function exactCustomerMatches(email) {
  return Customer.find({
    status: 'active',
    $or: [{ email }, { 'emails.address': email }]
  }).collation({ locale: 'en', strength: 2 }).select('_id name email portalOwnerUserId').limit(3).lean();
}

async function cancelPriorActions({ email, purpose, userId }) {
  const filter = { purpose, status: 'pending', ...(userId ? { userId } : { email }) };
  const actions = await AccountAction.find(filter).select('_id').lean();
  if (!actions.length) return;
  const ids = actions.map(item => item._id);
  await Promise.all([
    AccountAction.updateMany({ _id: { $in: ids }, status: 'pending' }, { $set: { status: 'cancelled', cancelledAt: new Date() } }),
    EmailOutbox.updateMany({ accountActionId: { $in: ids }, status: { $in: ['pending', 'retry_scheduled'] } }, { $set: { status: 'cancelled', lastErrorCategory: 'superseded' } })
  ]);
}

async function createAction({ purpose, email, requestedPortal, userId, customerId, requestData, req }) {
  const normalized = normalizedEmail(email);
  await cancelPriorActions({ email: normalized, purpose, userId });
  const rawToken = generateToken();
  const expiresAt = new Date(Date.now() + (purpose === 'password_reset' ? RESET_TTL_MS : ACTIVATION_TTL_MS));
  const action = await AccountAction.create({
    purpose, tokenHash: hashToken(rawToken), email: normalized, requestedPortal, userId, customerId,
    requestData: requestData || {}, expiresAt, requestIpHash: hashIp(req?.ip), userAgent: String(req?.get?.('user-agent') || '').slice(0, 500)
  });
  await EmailOutbox.create({
    type: purpose === 'password_reset' ? 'password_reset' : 'account_activation',
    dedupeKey: `account:${purpose}:${action._id}:1`, recipients: [normalized], accountActionId: action._id,
    payload: { encryptedActionToken: encryptToken(rawToken), requestedPortal, expiresAt, name: requestData?.name || '' }
  });
  return action;
}

async function requestSignupAction({ name, email, requestedPortal, requestData, req }) {
  const normalized = normalizedEmail(email);
  const existing = await User.findOne({ email: normalized }).select('_id role requestedRole requestedPortal isActive credentialState firstName').lean();
  if (existing) {
    if (existing.credentialState === 'disabled' || (!existing.isActive && !['invited', 'pending_review'].includes(existing.credentialState))) return { accepted: true };
    if (existing.isActive) await createAction({ purpose: 'password_reset', email: normalized, requestedPortal: portalForRole(existing.role), userId: existing._id, requestData: { name: existing.firstName }, req });
    else await createAction({ purpose: 'activation', email: normalized, requestedPortal: existing.requestedPortal || portalForRole(existing.requestedRole || existing.role), userId: existing._id, requestData: { name: existing.firstName }, req });
    return { accepted: true };
  }

  let customerId;
  let claimState = 'new_request';
  if (requestedPortal === 'residential') {
    const matches = await exactCustomerMatches(normalized);
    if (matches.length === 1 && !matches[0].portalOwnerUserId) {
      customerId = matches[0]._id;
      claimState = 'verified_profile_claim';
    } else if (matches.length > 1 || matches[0]?.portalOwnerUserId) claimState = 'staff_review_required';
  }
  await createAction({ purpose: 'activation', email: normalized, requestedPortal, customerId, requestData: { ...(requestData || {}), name, claimState }, req });
  return { accepted: true };
}

async function requestRecoveryAction({ email, req }) {
  const normalized = normalizedEmail(email);
  const user = await User.findOne({ email: normalized }).select('_id role requestedRole requestedPortal isActive credentialState firstName').lean();
  if (user?.isActive && user.credentialState !== 'disabled') {
    await createAction({ purpose: 'password_reset', email: normalized, requestedPortal: portalForRole(user.role), userId: user._id, requestData: { name: user.firstName }, req });
    return;
  }
  if (user) {
    if (!['invited', 'pending_review'].includes(user.credentialState)) return;
    const requestedPortal = user.requestedPortal || portalForRole(user.requestedRole || user.role);
    if (!requestedPortal || requestedPortal === 'pending') return;
    await createAction({ purpose: 'activation', email: normalized, requestedPortal, userId: user._id, requestData: { name: user.firstName, claimState: 'pending_request' }, req });
    return;
  }
  const matches = await exactCustomerMatches(normalized);
  if (matches.length === 1 && !matches[0].portalOwnerUserId) {
    await createAction({ purpose: 'activation', email: normalized, requestedPortal: 'residential', customerId: matches[0]._id, requestData: { name: matches[0].name, claimState: 'verified_profile_claim' }, req });
  }
}

// Claim the link before modifying credentials. Concurrent submissions cannot both succeed.
function consumeAction(token, purpose) {
  const now = new Date();
  return AccountAction.findOneAndUpdate(
    { tokenHash: hashToken(token), purpose, status: 'pending', expiresAt: { $gt: now } },
    { $set: { status: 'consumed', consumedAt: now, tokenHash: hashToken(generateToken()) } },
    { new: true }
  );
}

async function findAction(rawToken, purpose) {
  const action = await AccountAction.findOne({ tokenHash: hashToken(rawToken), purpose, status: 'pending', expiresAt: { $gt: new Date() } }).select('+tokenHash');
  if (!action) return null;
  return action;
}

async function provisionResidentialClaim(action, password) {
  const customer = await Customer.findOne({ _id: action.customerId, status: 'active', $or: [{ portalOwnerUserId: { $exists: false } }, { portalOwnerUserId: null }] });
  if (!customer) throw Object.assign(new Error('This profile is no longer available for automatic activation'), { statusCode: 409 });
  const parts = String(action.requestData?.name || customer.name || 'Customer').trim().split(/\s+/);
  const user = await User.create({ email: action.email, password, firstName: parts.shift() || 'Customer', lastName: parts.join(' ') || 'Customer', role: 'residential', isActive: true, credentialState: 'active', emailVerifiedAt: new Date(), passwordSetAt: new Date() });
  const claimed = await Customer.findOneAndUpdate({ _id: customer._id, $or: [{ portalOwnerUserId: { $exists: false } }, { portalOwnerUserId: null }] }, { $set: { portalOwnerUserId: user._id } }, { new: true });
  if (!claimed) { await User.deleteOne({ _id: user._id }); throw Object.assign(new Error('This profile was claimed by another account'), { statusCode: 409 }); }
  try {
    const properties = await Property.find({ ownerCustomerId: customer._id, status: 'active' }).select('_id').lean();
    if (properties.length) await PropertyMembership.bulkWrite(properties.map(property => ({ updateOne: { filter: { userId: user._id, propertyId: property._id }, update: { $set: { customerId: customer._id, relationship: 'owner', permissions: { view: true, requestService: true, approveEstimates: true, manageBilling: true, manageProperty: true }, status: 'active', startsAt: new Date() } }, upsert: true } })));
    return user;
  } catch (error) {
    await Promise.allSettled([
      PropertyMembership.deleteMany({ userId: user._id }),
      Customer.updateOne({ _id: customer._id, portalOwnerUserId: user._id }, { $unset: { portalOwnerUserId: 1 } }),
      User.deleteOne({ _id: user._id })
    ]);
    throw error;
  }
}

async function registerPortalUser({ name, email, requestedPortal, password, requestData }) {
  const error = passwordError(password);
  if (error) throw Object.assign(new Error(error), { statusCode: 400 });
  if (!['residential', 'commercial', 'real_estate_agent', 'vendor'].includes(requestedPortal)) {
    throw Object.assign(new Error('Invalid portal'), { statusCode: 400 });
  }
  if (await User.exists({ email })) {
    throw Object.assign(new Error('This email is already registered. Sign in or use Forgot password.'), { statusCode: 409 });
  }
  // An unverified address must never confer access to an existing customer or business.
  if (requestedPortal === 'vendor') {
    return provisionVendor({ email, requestData: { ...requestData, name } }, password, false);
  }
  const parts = name.split(/\s+/);
  return User.create({
    email, password, firstName: parts.shift(), lastName: parts.join(' ') || 'User',
    role: requestedPortal, requestedRole: requestedPortal, requestedPortal,
    isActive: true, credentialState: 'active', passwordSetAt: new Date()
  });
}

async function provisionVendor(action, password, verified = true) {
  const data = action.requestData || {};
  const vendor = await Vendor.create({
    name: data.companyName, legalBusinessName: data.legalBusinessName || data.companyName, primaryOwnerName: data.name,
    email: action.email, phone: data.phone, businessEntityType: data.entityType, businessAddress: data.businessAddress,
    category: data.tradeClassifications?.[0], tradeClassifications: data.tradeClassifications || [], licensedTrade: data.licensedTrade === true,
    rocLicenseNumber: data.rocLicenseNumber, rocLicenseTypeClassification: data.rocClassification,
    serviceArea: data.serviceArea || {}, onboardingSource: 'self_signup', onboardingStatus: 'pending_review', portalStatus: 'compliance_incomplete', portalStatusUpdatedAt: new Date(), isActive: false,
    onboardingHistory: [{ action: 'submitted', message: 'Vendor created a portal account', createdAt: new Date() }]
  });
  const names = String(data.name || 'Vendor Owner').trim().split(/\s+/);
  let user;
  try {
    user = await User.create({ email: action.email, password, firstName: names.shift() || 'Vendor', lastName: names.join(' ') || 'Owner', phone: data.phone, role: 'vendor', isActive: true, credentialState: 'active', emailVerifiedAt: verified ? new Date() : undefined, passwordSetAt: new Date() });
    await VendorPortalMembership.create({ userId: user._id, vendorId: vendor._id, role: 'owner', permissions: { profile: true, compliance: true, team: true, assignments: true, invoices: true } });
    return user;
  } catch (error) {
    await Promise.allSettled([
      VendorPortalMembership.deleteMany({ vendorId: vendor._id }),
      user?._id ? User.deleteOne({ _id: user._id }) : Promise.resolve(),
      Vendor.deleteOne({ _id: vendor._id })
    ]);
    throw error;
  }
}

async function completeActivation({ token, password }) {
  const policyError = passwordError(password);
  if (policyError) throw Object.assign(new Error(policyError), { statusCode: 400 });
  const action = await consumeAction(token, 'activation');
  if (!action) throw Object.assign(new Error('This activation link is invalid, expired, or already used'), { statusCode: 410 });
  if (await User.exists({ email: action.email, isActive: true })) throw Object.assign(new Error('An active account already exists. Use password recovery instead.'), { statusCode: 409 });

  let user;
  let active = false;
  const invitedUser = action.userId ? await User.findById(action.userId) : null;
  if (action.userId && (!invitedUser || invitedUser.email !== action.email || !['invited', 'pending_review'].includes(invitedUser.credentialState))) {
    throw Object.assign(new Error('This activation link is no longer valid'), { statusCode: 410 });
  }
  if (invitedUser?.credentialState === 'invited' && invitedUser.role !== 'pending') {
    invitedUser.password = password; invitedUser.passwordSetAt = new Date(); invitedUser.emailVerifiedAt = new Date(); invitedUser.isActive = true; invitedUser.credentialState = 'active'; await invitedUser.save(); user = invitedUser; active = true;
  } else if (action.requestedPortal === 'residential' && action.customerId && action.requestData?.claimState === 'verified_profile_claim') {
    user = await provisionResidentialClaim(action, password); active = true;
  } else if (action.requestedPortal === 'vendor') {
    user = await provisionVendor(action, password); active = true;
  } else {
    const existing = invitedUser || await User.findOne({ email: action.email });
    if (existing && (!invitedUser || existing.role !== 'pending' || existing.credentialState !== 'pending_review' || existing.requestedPortal !== action.requestedPortal)) {
      throw Object.assign(new Error('This activation link is no longer valid'), { statusCode: 410 });
    }
    const name = String(action.requestData?.name || existing?.firstName || 'Account User').trim().split(/\s+/);
    user = existing || new User({ email: action.email, firstName: name.shift() || 'Account', lastName: name.join(' ') || 'User' });
    // Public activation grants a login only. Data access requires separate memberships.
    if (!['residential', 'real_estate_agent', 'commercial'].includes(action.requestedPortal)) {
      throw Object.assign(new Error('Invalid activation portal'), { statusCode: 400 });
    }
    active = true;
    user.password = password;
    user.passwordSetAt = new Date();
    user.emailVerifiedAt = new Date();
    user.role = action.requestedPortal;
    user.requestedRole = action.requestedPortal;
    user.requestedPortal = action.requestedPortal;
    user.isActive = true;
    user.credentialState = 'active';
    await user.save();
  }
  return { user, active, requestedPortal: action.requestedPortal };
}

async function completePasswordReset({ token, password }) {
  const policyError = passwordError(password);
  if (policyError) throw Object.assign(new Error(policyError), { statusCode: 400 });
  const action = await consumeAction(token, 'password_reset');
  if (!action) throw Object.assign(new Error('This reset link is invalid, expired, or already used'), { statusCode: 410 });
  const eligible = {
    _id: action.userId, email: action.email, isActive: true,
    $or: [{ credentialState: 'active' }, { credentialState: { $exists: false } }],
    $and: [{ $or: [{ passwordSetAt: null }, { passwordSetAt: { $lt: action.createdAt } }] }]
  };
  const user = await User.findOne(eligible);
  if (!user) throw Object.assign(new Error('This reset link is invalid, expired, or already used'), { statusCode: 410 });
  // Repeat the eligibility check at write time in case the account changed while hashing.
  user.$where = eligible;
  user.password = password;
  user.passwordSetAt = new Date();
  user.emailVerifiedAt = user.passwordSetAt;
  await user.save();
  // Old links are also rejected by passwordSetAt if outbox cleanup fails.
  await cancelPriorActions({ email: user.email, purpose: 'password_reset', userId: user._id })
    .catch(() => console.warn('Password reset notification cleanup deferred'));
  return user;
}

module.exports = { ACTIVATION_TTL_MS, RESET_TTL_MS, completeActivation, completePasswordReset, findAction, normalizedEmail, requestRecoveryAction, requestSignupAction, registerPortalUser };
