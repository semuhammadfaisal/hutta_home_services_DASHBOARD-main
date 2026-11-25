const Counter = require('../models/Counter');
const Notification = require('../models/Notification');
const Order = require('../models/Order');
const PortalActivity = require('../models/PortalActivity');
const User = require('../models/User');
const { synchronizeWorkflowOrder } = require('./workflowSync');

const OPEN_STATUSES = { $nin: ['completed', 'cancelled'] };
const clean = (value, max = 1000) => String(value || '').trim().slice(0, max);
const servicePrefix = (propertyId, serviceKey) => `AUTOPILOT:${propertyId}:${serviceKey}:`;
const regexEscape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const propertyAddress = property => [property.addressLine1, property.addressLine2, property.city, property.state, property.postalCode].filter(Boolean).join(', ');

async function nextCounter(name) {
  const counter = await Counter.findOneAndUpdate({ _id: name }, { $inc: { value: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  return counter.value;
}

function addMonths(value, months) {
  const result = new Date(value);
  result.setUTCMonth(result.getUTCMonth() + Number(months || 12));
  return result;
}

async function activeAutopilotOrder(propertyId, serviceKey) {
  return Order.findOne({ propertyId, requestReference: new RegExp(`^${regexEscape(servicePrefix(propertyId, serviceKey))}`), status: OPEN_STATUSES }).sort({ createdAt: -1 });
}

async function notifyAutopilotRequest({ actorUserId, customerId, property, order, service, trigger }) {
  const staff = await User.find({ isActive: true, role: { $in: ['admin', 'manager', 'account_rep'] } }).select('_id').lean();
  const customerMessage = `${service.label} was added to the SMPLfix service queue for ${property.label || property.addressLine1}.`;
  const notifications = [
    { userId: actorUserId, title: 'Autopilot request created', message: customerMessage, type: 'order', priority: 'medium', actionUrl: '#autopilot', dedupeKey: `autopilot-customer:${order._id}`, metadata: { orderId: order._id, propertyId: property._id } },
    ...staff.map(user => ({ userId: user._id, title: 'Autopilot service due', message: `${order.customer.name}: ${service.label} requires coordination.`, type: 'order', priority: 'medium', actionUrl: '#autopilot-plans', dedupeKey: `autopilot-staff:${order._id}:${user._id}`, metadata: { orderId: order._id, propertyId: property._id, trigger } }))
  ];
  await Notification.insertMany(notifications, { ordered: false }).catch(error => { if (error?.code !== 11000) throw error; });
  await PortalActivity.create({ userId: actorUserId, customerId, propertyId: property._id, orderId: order._id, type: 'autopilot_request_created', title: 'Autopilot service request created', summary: `${service.label} · ${order.requestReference}` });
}

async function createAutopilotRequest({ profile, property, customer, actorUserId, service, trigger = 'scheduled' }) {
  const existing = await activeAutopilotOrder(property._id, service.key);
  if (existing) return { order: existing, duplicate: true };
  const now = new Date();
  const orderSequence = await nextCounter('orders');
  const customerOrderCount = await Order.countDocuments({ customerId: customer._id, workOrderNumber: { $exists: true } });
  const cycleKey = trigger === 'scheduled' && service.nextDueAt
    ? new Date(service.nextDueAt).toISOString().slice(0, 10)
    : `manual-${now.toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
  const preferredDays = (service.preferredWeekdays || []).join(', ');
  const preferredTiming = [preferredDays, service.preferredTimeWindow && service.preferredTimeWindow !== 'anytime' ? service.preferredTimeWindow : ''].filter(Boolean).join(' · ');
  const requestReference = `${servicePrefix(property._id, service.key)}${cycleKey}`;
  let order = await Order.findOne({ requestReference });
  if (!order) {
    const orderPayload = {
      orderId: `ORD-${String(orderSequence).padStart(6, '0')}`,
      workOrderNumber: `WO-${String(customerOrderCount + 1).padStart(2, '0')}`,
      customerId: customer._id,
      propertyId: property._id,
      customer: { name: customer.name || 'Residential customer', email: customer.email || '', phone: customer.phone || '', address: propertyAddress(property) },
      service: service.label,
      amount: null,
      pricingStatus: 'unquoted',
      source: 'residential_portal',
      requestReference,
      workflowStatus: 'request_received',
      status: 'new',
      priority: 'medium',
      requiresIntakeReview: false,
      description: [`Recurring ${service.label} created by Residential Autopilot.`, clean(service.instructions), clean(profile.autopilot?.requestNote, 2000)].filter(Boolean).join('\n\n'),
      customerIntake: { preferredTiming, completedAt: now },
      residentialRequest: { serviceCategory: service.label, urgency: 'routine', preferredTiming, submittedBy: actorUserId },
      customerRequestHistory: [{ type: 'submitted', requestedBy: actorUserId, requestedAt: now, preferredTiming }],
      orderType: 'recurring',
      recurringFrequency: 'custom',
      recurringCustomDays: Math.max(1, Math.round(Number(service.frequencyMonths || 12) * 30.4375))
    };
    try { order = await Order.create(orderPayload); }
    catch (error) { if (error?.code !== 11000) throw error; order = await Order.findOne({ requestReference }); }
    if (!order) throw new Error('Autopilot request could not be created');
    await synchronizeWorkflowOrder(order, 'request_received');
  }
  service.lastRequestedAt = now;
  service.lastRequestOrderId = order._id;
  profile.history.push({ action: trigger === 'manual' ? 'autopilot_request_now' : 'autopilot_request_created', actorId: actorUserId, summary: `${service.label} added to the service queue (${order.orderId})` });
  await profile.save();
  await notifyAutopilotRequest({ actorUserId, customerId: customer._id, property, order, service, trigger });
  return { order, duplicate: false };
}

async function reconcileCompletedService(profile, service) {
  const completed = await Order.findOne({ propertyId: profile.propertyId, requestReference: new RegExp(`^${regexEscape(servicePrefix(profile.propertyId, service.key))}`), $or: [{ workflowStatus: 'completed' }, { status: 'completed' }] }).sort({ completedAt: -1, updatedAt: -1 }).lean();
  const completedAt = completed?.completedAt || completed?.updatedAt;
  if (!completedAt || (service.lastCompletedAt && new Date(service.lastCompletedAt) >= new Date(completedAt))) return false;
  service.lastCompletedAt = completedAt;
  service.lastCompletedCost = Number.isFinite(completed.amount) ? completed.amount : undefined;
  service.nextDueAt = addMonths(completedAt, service.frequencyMonths);
  service.lastRequestOrderId = undefined;
  return true;
}

module.exports = { activeAutopilotOrder, addMonths, createAutopilotRequest, reconcileCompletedService, servicePrefix };
