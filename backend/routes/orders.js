const express = require('express');
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Notification = require('../models/Notification');
const PropertyMembership = require('../models/PropertyMembership');
const ResidentialMessage = require('../models/ResidentialMessage');
const RealEstateTransaction = require('../models/RealEstateTransaction');
const Vendor = require('../models/Vendor');
const authenticateToken = require('../middleware/auth');
const checkRole = require('../middleware/rbac');
const memCache = require('../utils/memoryCache');
const { invalidateDashboardStatsCache } = require('../utils/dashboardStatsCache');
const { startOfMonthMDT, dateInputToMDT } = require('../utils/timezone');
const { buildNote, seedInitialNote, stripNotesFromUpdate, syncLegacyNotes } = require('../utils/notes');
const { redactContact } = require('../utils/agentSerializers');
const { prepareDocumentUpdate } = require('../utils/documents');
const { retainEntityAttachments } = require('../utils/attachmentRetention');
const { saveWithPersistentAttachmentMetadata } = require('../utils/attachmentMetadata');
const SecurityAuditEvent = require('../models/SecurityAuditEvent');
const { complianceChecklist } = require('../utils/vendorCompliance');
const { publishPortalEvent } = require('../utils/portalIntegration');
const router = express.Router();

const STATS_CACHE_KEY = 'orders:stats:v2';
const STATS_TTL_MS = parseInt(process.env.ORDERS_STATS_CACHE_MS || '60000', 10);

function invalidateOrderStatsCache() {
  memCache.del(STATS_CACHE_KEY);
  invalidateDashboardStatsCache();
}

async function publishCrmOrderUpdate(req, order, eventType, title, message, payload, dedupeKey) {
  const transactionId = order.transactionId || order.residentialRequest?.transactionId;
  const transaction = transactionId ? await RealEstateTransaction.findById(transactionId).select('agentUserId').lean() : null;
  const owners = await PropertyMembership.find({ customerId: order.customerId, propertyId: order.propertyId, relationship: 'owner', status: 'active' }).select('userId').lean();
  const recipients = [...new Set([...owners.map(item => String(item.userId)), ...(transaction?.agentUserId ? [String(transaction.agentUserId)] : [])])];
  await Promise.all([publishPortalEvent({ eventType, sourcePortal: 'crm', targetPortals: ['agent', 'residential', 'vendor'], transactionId, orderId: order._id, customerId: order.customerId, propertyId: order.propertyId, actorUserId: req.user.userId, dedupeKey, payload }), ...recipients.map(userId => Notification.create({ userId, title, message, type: 'order', priority: 'medium', actionUrl: transaction?.agentUserId && userId === String(transaction.agentUserId) ? '#requests' : '#home', metadata: { transactionId, orderId: order._id } }))]);
}

function parseMdtDateInput(value) {
  if (!value) return null;
  return dateInputToMDT(value);
}

function parseVendorAssignmentInput(body = {}, { partial = false } = {}) {
  const payload = {};
  if (!partial || body.vendor !== undefined) {
    if (!mongoose.Types.ObjectId.isValid(body.vendor)) {
      throw Object.assign(new Error('A valid vendor is required'), { status: 400 });
    }
    payload.vendor = body.vendor;
  }
  if (!partial || body.service !== undefined) {
    const service = String(body.service || '').trim();
    if (!service || service.length > 500) {
      throw Object.assign(new Error('Service is required and must be 500 characters or fewer'), { status: 400 });
    }
    payload.service = service;
  }
  if (!partial || body.scheduledStart !== undefined) {
    const rawStart = String(body.scheduledStart || '');
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(rawStart)) {
      throw Object.assign(new Error('Scheduled date and time must include a timezone'), { status: 400 });
    }
    const scheduledStart = new Date(rawStart);
    if (Number.isNaN(scheduledStart.getTime())) {
      throw Object.assign(new Error('A valid scheduled date and time is required'), { status: 400 });
    }
    payload.scheduledStart = scheduledStart;
  }
  if (body.scheduledEnd !== undefined) {
    const rawEnd = String(body.scheduledEnd || ''); const scheduledEnd = /(?:Z|[+-]\d{2}:\d{2})$/i.test(rawEnd) ? new Date(rawEnd) : null;
    if (!scheduledEnd || Number.isNaN(scheduledEnd.getTime())) throw Object.assign(new Error('Scheduled end must include a timezone'), { status: 400 });
    if (payload.scheduledStart && scheduledEnd <= payload.scheduledStart) throw Object.assign(new Error('Scheduled end must be after scheduled start'), { status: 400 });
    payload.scheduledEnd = scheduledEnd;
  }
  if (body.scope !== undefined) payload.scope = String(body.scope || '').trim().slice(0, 10000);
  if (body.accessInstructions !== undefined) payload.accessInstructions = String(body.accessInstructions || '').trim().slice(0, 5000);
  if (body.billingLane !== undefined) {
    if (!['smplfix_direct', 'owner_billed'].includes(body.billingLane)) throw Object.assign(new Error('Billing lane must be SMPLfix direct or owner billed'), { status: 400 });
    payload.billingLane = body.billingLane;
  }
  if (body.completionRules !== undefined) payload.completionRules = { requireServiceNotes: body.completionRules.requireServiceNotes !== false, requireBeforePhotos: body.completionRules.requireBeforePhotos !== false, requireAfterPhotos: body.completionRules.requireAfterPhotos !== false };
  payload.timezone = 'America/Phoenix';
  return payload;
}

function vendorAssignmentProblems(vendor, order) {
  if (!vendor?.isActive || ['rejected', 'suspended'].includes(vendor.portalStatus)) return ['vendor_inactive'];
  const overridden = (order.vendorComplianceOverrides || []).some(item => item.active && String(item.vendorId) === String(vendor._id));
  if (overridden) return [];
  if (vendor.portalStatus && vendor.portalStatus !== 'approved_active') return ['portal_approval'];
  return complianceChecklist(vendor).filter(item => !item.complete).map(item => item.key);
}

async function populatedVendorAssignments(orderId) {
  const order = await Order.findById(orderId)
    .select('vendorAssignments')
    .populate('vendorAssignments.vendor', 'name category isActive')
    .lean();
  return order?.vendorAssignments || [];
}

// Clear stats cache endpoint
router.post('/clear-cache', authenticateToken, (req, res) => {
  invalidateOrderStatsCache();
  res.json({ message: 'Stats cache cleared' });
});

// Get dashboard stats - MUST be before /:id route
router.get('/stats', authenticateToken, async (req, res) => {
  try {
    const cached = memCache.get(STATS_CACHE_KEY);
    if (cached) {
      console.log(' Returning cached stats');
      return res.json(cached);
    }
    
    console.log(' Calculating fresh stats...');

    const Stage = require('../models/Stage');
    const PipelineRecord = require('../models/PipelineRecord');

    const noBidStages = await Stage.find({ isNoBid: true }).select('_id').lean();
    const noBidStageObjectIds = noBidStages.map(s => s._id);

    const noBidRecords = await PipelineRecord.find({
      stageId: { $in: noBidStageObjectIds }
    }).select('orderId').lean();
    const noBidOrderIds = noBidRecords.map(r => r.orderId).filter(Boolean);
    
    console.log(` Excluding ${noBidOrderIds.length} NO BID orders from stats`);
    if (noBidOrderIds.length > 0) {
      const noBidOrders = await Order.find({ _id: { $in: noBidOrderIds } }).select('orderId amount').lean();
      console.log('NO BID orders:', noBidOrders.map(o => `${o.orderId} ($${o.amount})`).join(', '));
    }

    const [totalOrders, activeProjects, completedProjects, newOrders, monthlyRevenueResult, totalRevenueResult, vendorsCount, totalVendors, totalEmployees, totalCustomers] = await Promise.all([
      Order.countDocuments({ _id: { $nin: noBidOrderIds } }),
      Order.countDocuments({ status: 'in-progress', _id: { $nin: noBidOrderIds } }),
      Order.countDocuments({ status: 'completed', _id: { $nin: noBidOrderIds } }),
      Order.countDocuments({ status: 'new', _id: { $nin: noBidOrderIds } }),
      (() => {
        const startOfMonth = startOfMonthMDT();
        return Order.aggregate([
          {
            $match: {
              createdAt: { $gte: startOfMonth },
              status: { $in: ['completed', 'in-progress'] },
              _id: { $nin: noBidOrderIds }
            }
          },
          { $group: { _id: null, total: { $sum: '$amount' } } }
        ]);
      })(),
      Order.aggregate([
        { $match: { _id: { $nin: noBidOrderIds } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Order.distinct('vendor', { _id: { $nin: noBidOrderIds } }).then(vendors =>
        vendors.filter(v => v != null).length
      ),
      Vendor.countDocuments(),
      require('../models/Employee').countDocuments(),
      Customer.countDocuments()
    ]);

    const monthlyRevenue = monthlyRevenueResult[0]?.total || 0;
    const totalRevenue = totalRevenueResult[0]?.total || 0;

    const payload = {
      totalOrders,
      activeProjects,
      completedProjects,
      newOrders,
      monthlyRevenue,
      totalRevenue,
      totalCustomers,
      vendorsCount,
      totalVendors,
      totalEmployees
    };

    memCache.set(STATS_CACHE_KEY, payload, STATS_TTL_MS);
    res.json(payload);
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get all orders (paginated body; avoids N+1 pipeline queries)
router.get('/', authenticateToken, async (req, res) => {
  try {
    const Stage = require('../models/Stage');
    const PipelineRecord = require('../models/PipelineRecord');

    const noBidStages = await Stage.find({ isNoBid: true }).select('_id').lean();
    const noBidStageObjectIds = noBidStages.map(s => s._id);

    const noBidRecords = noBidStageObjectIds.length
      ? await PipelineRecord.find({ stageId: { $in: noBidStageObjectIds } }).select('_id orderId').lean()
      : [];

    const excludedByPipelineOrderId = new Set(
      noBidRecords.map(r => r.orderId && r.orderId.toString()).filter(Boolean)
    );
    const excludedPipelineRecordIds = new Set(
      noBidRecords.map(r => r._id && r._id.toString()).filter(Boolean)
    );

    const filter = {};
    if (excludedByPipelineOrderId.size) {
      filter._id = { $nin: [...excludedByPipelineOrderId] };
    }
    if (excludedPipelineRecordIds.size) {
      filter.pipelineRecordId = { $nin: [...excludedPipelineRecordIds] };
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(10000, Math.max(1, parseInt(req.query.limit, 10) || 5000));
    const skip = (page - 1) * limit;

    const [total, orders] = await Promise.all([
      Order.countDocuments(filter),
      Order.find(filter)
        .populate('vendor', 'name category')
        .populate('vendorAssignments.vendor', 'name category isActive')
        .populate('employee', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    const orderObjectIds = orders.map(o => o._id).filter(Boolean);
    const pipelineRecordIds = [...new Set(
      orders
        .map(o => o.pipelineRecordId)
        .filter(id => id && mongoose.Types.ObjectId.isValid(id))
        .map(id => id.toString())
    )].map(id => new mongoose.Types.ObjectId(id));

    const pipelineRecordQuery = [];
    if (pipelineRecordIds.length) {
      pipelineRecordQuery.push({ _id: { $in: pipelineRecordIds } });
    }
    if (orderObjectIds.length) {
      pipelineRecordQuery.push({ orderId: { $in: orderObjectIds } });
    }

    const pipelineRecords = pipelineRecordQuery.length
      ? await PipelineRecord.find({ $or: pipelineRecordQuery })
        .select('stageId orderId')
        .sort({ updatedAt: -1 })
        .lean()
      : [];

    const recordById = new Map();
    const recordByOrderId = new Map();
    pipelineRecords.forEach(record => {
      recordById.set(record._id.toString(), record);
      if (record.orderId) {
        const orderId = record.orderId.toString();
        if (!recordByOrderId.has(orderId)) {
          recordByOrderId.set(orderId, record);
        }
      }
    });
    const stageIds = [...new Set(
      pipelineRecords.map(r => r.stageId && r.stageId.toString()).filter(Boolean)
    )].map(id => new mongoose.Types.ObjectId(id));

    const stagesForRecords = stageIds.length
      ? await Stage.find({ _id: { $in: stageIds } }).select('name isNoBid').lean()
      : [];
    const stageById = new Map(stagesForRecords.map(s => [s._id.toString(), s]));

    for (const order of orders) {
      const oid = order._id.toString();
      const rec = recordByOrderId.get(oid) || (order.pipelineRecordId
        ? recordById.get(order.pipelineRecordId.toString())
        : null);
      if (rec && rec.stageId) {
        const st = stageById.get(rec.stageId.toString());
        if (st && !st.isNoBid) {
          order.pipelineStage = st.name;
          order.pipelineRecordId = rec._id;
        }
      }
    }

    res.json({
      data: orders,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (error) {
    console.error('Get orders error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get single order
router.post('/:id/messages', authenticateToken, checkRole(['admin', 'manager', 'account_rep']), async (req, res, next) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid order id' });
  const body = String(req.body?.body || '').trim().slice(0, 3000);
  if (!body) return res.status(400).json({ message: 'Reply text is required' });
  const safeBody = redactContact(body);
  const session = await mongoose.startSession();
  try {
    let message;
    let order;
    await session.withTransaction(async () => {
      order = await Order.findById(req.params.id).session(session);
      if (!order) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (!order.propertyId || !order.customerId) throw Object.assign(new Error('This order is not connected to a residential conversation'), { status: 409 });
      [message] = await ResidentialMessage.create([{ orderId: order._id, propertyId: order.propertyId, customerId: order.customerId, senderUserId: req.user.userId, senderType: 'staff', body: safeBody }], { session });
      order.notesHistory.push(buildNote(`SMPLfix reply to customer:\n${safeBody}`, req));
      syncLegacyNotes(order);
      const memberships = await PropertyMembership.find({ propertyId: order.propertyId, customerId: order.customerId, relationship: 'owner', status: 'active', 'permissions.view': true }).select('userId').session(session).lean();
      await Promise.all([
        order.save({ session }),
        memberships.length ? Notification.insertMany(memberships.map(item => ({ userId: item.userId, title: 'New reply from SMPLfix', message: `The SMPLfix team replied on ${order.requestReference || order.orderId}.`, type: 'order', priority: 'medium', actionUrl: '#messages', metadata: { orderId: order._id, propertyId: order.propertyId } })), { session }) : Promise.resolve()
      ]);
    });
    res.status(201).json({ message: { id: String(message._id), sender: 'SMPLfix team', body: message.body, createdAt: message.createdAt }, notesHistory: order.notesHistory, notes: order.notes });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    next(error);
  } finally { await session.endSession(); }
});

router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const existingOrder = await Order.findById(req.params.id).select('documents');
    if (!existingOrder) {
      return res.status(404).json({ message: 'Order not found' });
    }
    await saveWithPersistentAttachmentMetadata(existingOrder);

    const order = await Order.findById(req.params.id)
      .populate('vendor')
      .populate('vendorAssignments.vendor', 'name category isActive')
      .populate('employee', 'name')
      .lean();

    if (order.pipelineRecordId || order._id) {
      const PipelineRecord = require('../models/PipelineRecord');
      const Stage = require('../models/Stage');
      const pipelineRecordQuery = [];

      if (order.pipelineRecordId && mongoose.Types.ObjectId.isValid(order.pipelineRecordId)) {
        pipelineRecordQuery.push({ _id: order.pipelineRecordId });
      }
      if (order._id) {
        pipelineRecordQuery.push({ orderId: order._id });
      }

      const pipelineRecord = pipelineRecordQuery.length
        ? await PipelineRecord.findOne({ $or: pipelineRecordQuery })
        .select('stageId')
        .sort({ updatedAt: -1 })
        .lean()
        : null;

      if (pipelineRecord?.stageId) {
        const stage = await Stage.findById(pipelineRecord.stageId).select('name').lean();
        if (stage?.name) {
          order.pipelineStage = stage.name;
          order.pipelineRecordId = pipelineRecord._id;
        }
      }
    }

    res.json(order);
  } catch (error) {
    console.error('Get order error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Add a vendor service visit without replacing the order's legacy primary vendor.
router.post('/:id/vendor-assignments', authenticateToken, checkRole(['admin', 'manager']), async (req, res) => {
  try {
    const payload = parseVendorAssignmentInput(req.body);
    const [order, vendor] = await Promise.all([
      Order.findById(req.params.id),
      Vendor.findById(payload.vendor)
    ]);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    if (!vendor) return res.status(404).json({ message: 'Vendor not found' });
    const problems = vendorAssignmentProblems(vendor, order);
    if (problems.length) return res.status(409).json({ message: 'Vendor is inactive or compliance is incomplete', incomplete: problems });

    payload.createdBy = req.user?.userId || req.user?.id;
    order.vendorAssignments.push(payload);
    await order.save();
    const assignment = order.vendorAssignments[order.vendorAssignments.length - 1];
    await Promise.all([SecurityAuditEvent.create({ action: 'order_vendor_assignment_created', userId: req.user.userId, userEmail: req.user.email, entityType: 'VendorAssignment', entityId: String(assignment._id), metadata: { orderId: order._id, vendorId: vendor._id, billingLane: assignment.billingLane }, ipAddress: req.ip, userAgent: req.get('user-agent') }), publishCrmOrderUpdate(req, order, 'vendor_assignment_created', 'Service professional assigned', `${vendor.name || vendor.companyName || 'A service professional'} was assigned to ${order.orderId}.`, { assignmentId: String(assignment._id), vendorId: String(vendor._id), status: assignment.status, service: assignment.service }, `vendor-assignment-created:${assignment._id}`)]);
    invalidateOrderStatsCache();
    res.status(201).json({ vendorAssignments: await populatedVendorAssignments(order._id) });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || 'Unable to attach vendor' });
  }
});

router.patch('/:id/vendor-assignments/:assignmentId', authenticateToken, checkRole(['admin', 'manager']), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    const assignment = order.vendorAssignments.id(req.params.assignmentId);
    if (!assignment) return res.status(404).json({ message: 'Vendor assignment not found' });

    const payload = parseVendorAssignmentInput(req.body, { partial: true });
    if (payload.vendor) {
      const vendor = await Vendor.findById(payload.vendor);
      if (!vendor) return res.status(404).json({ message: 'Vendor not found' });
      const problems = vendorAssignmentProblems(vendor, order);
      if (problems.length) return res.status(409).json({ message: 'Vendor is inactive or compliance is incomplete', incomplete: problems });
    }
    Object.assign(assignment, payload);
    await order.save();
    await Promise.all([SecurityAuditEvent.create({ action: 'order_vendor_assignment_updated', userId: req.user.userId, userEmail: req.user.email, entityType: 'VendorAssignment', entityId: String(assignment._id), metadata: { orderId: order._id, vendorId: assignment.vendor, status: assignment.status, billingLane: assignment.billingLane }, ipAddress: req.ip, userAgent: req.get('user-agent') }), publishCrmOrderUpdate(req, order, 'vendor_assignment_updated', 'Service assignment updated', `The service assignment for ${order.orderId} was updated.`, { assignmentId: String(assignment._id), vendorId: String(assignment.vendor), status: assignment.status, service: assignment.service }, `vendor-assignment-updated:${assignment._id}:${order.updatedAt?.getTime?.() || Date.now()}`)]);
    invalidateOrderStatsCache();
    res.json({ vendorAssignments: await populatedVendorAssignments(order._id) });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || 'Unable to update vendor assignment' });
  }
});

router.delete('/:id/vendor-assignments/:assignmentId', authenticateToken, checkRole(['admin', 'manager']), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });
    const assignment = order.vendorAssignments.id(req.params.assignmentId);
    if (!assignment) return res.status(404).json({ message: 'Vendor assignment not found' });
    const removedVendorId = assignment.vendor;
    assignment.deleteOne();
    await order.save();
    await Promise.all([SecurityAuditEvent.create({ action: 'order_vendor_assignment_removed', userId: req.user.userId, userEmail: req.user.email, entityType: 'VendorAssignment', entityId: String(req.params.assignmentId), metadata: { orderId: order._id, vendorId: removedVendorId }, ipAddress: req.ip, userAgent: req.get('user-agent') }), publishCrmOrderUpdate(req, order, 'vendor_assignment_removed', 'Service assignment changed', `A service assignment was removed from ${order.orderId}.`, { assignmentId: String(req.params.assignmentId), vendorId: String(removedVendorId), status: 'removed' }, `vendor-assignment-removed:${req.params.assignmentId}`)]);
    invalidateOrderStatsCache();
    res.json({ vendorAssignments: await populatedVendorAssignments(order._id) });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Unable to remove vendor assignment' });
  }
});

// Create new order
router.post('/', authenticateToken, checkRole(['admin', 'manager', 'account_rep']), async (req, res) => {
  try {
    
    // Check if customer exists, if not create one
    let customerId = null;
    if (req.body.customer && req.body.customer.email) {
      let customer = await Customer.findOne({ 
        email: req.body.customer.email,
        name: req.body.customer.name 
      });
      
      if (!customer) {
        // Create new customer
        customer = new Customer({
          name: req.body.customer.name,
          email: req.body.customer.email,
          phone: req.body.customer.phone || '',
          address: req.body.customer.address || '',
          customerType: 'one-time',
          status: 'active'
        });
        await customer.save();
        console.log('Created new customer:', customer._id);
      }
      customerId = customer._id;
    }
    
    // Generate unique order ID
    let orderId;
    let attempts = 0;
    const maxAttempts = 5;
    
    do {
      const orderCount = await Order.countDocuments();
      const timestamp = Date.now() + attempts;
      orderId = `ORD-${String(orderCount + 1 + attempts).padStart(3, '0')}-${timestamp.toString().slice(-4)}`;
      
      const existingOrder = await Order.findOne({ orderId });
      if (!existingOrder) break;
      
      attempts++;
    } while (attempts < maxAttempts);
    
    if (attempts >= maxAttempts) {
      return res.status(500).json({ message: 'Unable to generate unique order ID' });
    }
    
    // Generate work order number per customer (WO-01, WO-02, etc.)
    const customerEmail = req.body.customer.email;
    const customerOrderCount = await Order.countDocuments({ 
      'customer.email': customerEmail,
      workOrderNumber: { $exists: true } 
    });
    const workOrderNumber = `WO-${String(customerOrderCount + 1).padStart(2, '0')}`;
    
    const amount = Number(req.body.amount);
    const vendorCost = Number(req.body.vendorCost) || 0;
    const processingFee = Number(req.body.processingFee) || 0;
    const profit = amount - vendorCost - processingFee;
    const createdDate = parseMdtDateInput(req.body.startDate);
    const scheduleDate = parseMdtDateInput(req.body.scheduleDate || req.body.startDate);
    const endDate = parseMdtDateInput(req.body.endDate);
    
    // Prepare order data
    const orderData = {
      orderId,
      workOrderNumber,
      customerId,
      customer: {
        name: req.body.customer.name,
        email: req.body.customer.email,
        phone: req.body.customer.phone || '',
        address: req.body.customer.address || ''
      },
      service: req.body.service,
      amount,
      vendorCost,
      processingFee,
      profit,
      startDate: createdDate,
      scheduleDate,
      endDate,
      status: req.body.status || 'new',
      priority: req.body.priority || 'medium',
      description: req.body.description || '',
      notes: req.body.notes || '',
      // Recurring order fields
      orderType: req.body.orderType || 'one-time'
    };
    seedInitialNote(orderData, req.body.notes, req);
    
    // Add recurring fields only if orderType is 'recurring'
    if (orderData.orderType === 'recurring') {
      if (!req.body.recurringFrequency) {
        return res.status(400).json({ message: 'Recurring frequency is required for recurring orders' });
      }
      orderData.recurringFrequency = req.body.recurringFrequency;
      orderData.recurringEndDate = parseMdtDateInput(req.body.recurringEndDate);
      orderData.recurringNotes = req.body.recurringNotes || '';
      
      // Add custom days if frequency is custom
      if (req.body.recurringFrequency === 'custom' && req.body.recurringCustomDays) {
        orderData.recurringCustomDays = Number(req.body.recurringCustomDays);
      }
    }
    
    const order = new Order(orderData);
    
    if (req.body.vendor && mongoose.Types.ObjectId.isValid(req.body.vendor)) {
      order.vendor = req.body.vendor;
    }
    
    if (req.body.employee && mongoose.Types.ObjectId.isValid(req.body.employee)) {
      order.employee = req.body.employee;
    }
    
    await order.save();
    invalidateOrderStatsCache();
    console.log('ORDER SAVED:', order._id, 'with ID:', orderId, 'WO:', workOrderNumber);
    console.log('Customer ID for payment:', customerId);
    
    // Auto-create bidding payment for this order
    try {
      const Payment = require('../models/Payment');
      
      // Only create payment if we have a valid customer ID
      if (!customerId) {
        console.error('Cannot create payment: No customer ID available');
        return res.status(201).json(order);
      }
      
      // Generate unique payment ID (handle gaps from deleted payments)
      let paymentId;
      let paymentAttempts = 0;
      const maxPaymentAttempts = 10;
      
      do {
        const paymentCount = await Payment.countDocuments();
        const timestamp = Date.now();
        paymentId = `PAY-${String(paymentCount + 1 + paymentAttempts).padStart(4, '0')}`;
        
        const existingPayment = await Payment.findOne({ paymentId });
        if (!existingPayment) break;
        
        paymentAttempts++;
      } while (paymentAttempts < maxPaymentAttempts);
      
      if (paymentAttempts >= maxPaymentAttempts) {
        console.error('Unable to generate unique payment ID');
        return res.status(201).json(order);
      }
      
      const payment = new Payment({
        paymentId,
        order: order._id,
        customer: customerId,
        amount: amount,
        paymentMethod: null, // Will be set later when payment is received
        status: 'bidding',
        description: `Payment for ${orderId} - ${req.body.service}`,
        dueDate: endDate,
        processedBy: req.user.userId
      });
      
      await payment.save();
      console.log(' AUTO-CREATED PAYMENT:', payment._id, 'with ID:', paymentId, 'for order:', orderId);
      console.log('Payment details:', { paymentId, orderId, customerId, amount, status: 'bidding' });
    } catch (paymentError) {
      console.error(' PAYMENT CREATION ERROR:', paymentError.message);
      console.error('Payment error details:', paymentError);
      console.error('Stack:', paymentError.stack);
      // Don't fail the order creation if payment creation fails
    }
    
    res.status(201).json(order);
  } catch (error) {
    console.error('ORDER ERROR:', error.message);
    
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Duplicate order detected. Please try again.' });
    }
    
    res.status(500).json({ message: error.message });
  }
});

// Update order
router.put('/:id', authenticateToken, checkRole(['admin', 'manager', 'account_rep']), async (req, res) => {
  try {
    console.log('=== ORDER UPDATE ===');
    console.log('Order ID:', req.params.id);
    
    // Get existing order first
    const existingOrder = await Order.findById(req.params.id);
    if (!existingOrder) {
      return res.status(404).json({ message: 'Order not found' });
    }
    
    // Track what changed for syncing
    const changes = {};
    
    // Prepare update data
    const updateData = prepareDocumentUpdate(existingOrder.documents, stripNotesFromUpdate(req.body));
    if (req.body.amount === undefined || req.body.amount === null || req.body.amount === '') {
      delete updateData.amount;
    }
    
    // Convert dates if provided
    if (req.body.startDate !== undefined) {
      updateData.startDate = parseMdtDateInput(req.body.startDate);
      if (existingOrder.startDate?.getTime() !== updateData.startDate?.getTime()) {
        changes.startDate = updateData.startDate;
      }
    }
    if (req.body.scheduleDate !== undefined) {
      updateData.scheduleDate = parseMdtDateInput(req.body.scheduleDate);
      if ((existingOrder.scheduleDate || existingOrder.startDate)?.getTime() !== updateData.scheduleDate?.getTime()) {
        changes.scheduleDate = updateData.scheduleDate;
      }
    }
    if (req.body.endDate !== undefined) {
      updateData.endDate = parseMdtDateInput(req.body.endDate);
    }
    
    // Convert numbers if provided
    if (req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '') {
      updateData.amount = parseFloat(req.body.amount);
      updateData.pricingStatus = 'quoted';
      if (existingOrder.amount !== updateData.amount) {
        changes.amount = updateData.amount;
      }
    }
    if (req.body.vendorCost) {
      updateData.vendorCost = parseFloat(req.body.vendorCost);
    }
    if (req.body.processingFee !== undefined) {
      updateData.processingFee = parseFloat(req.body.processingFee) || 0;
    }
    
    // Calculate profit: amount - vendorCost - processingFee
    const amount = updateData.amount !== undefined ? updateData.amount : existingOrder.amount;
    const vendorCost = updateData.vendorCost !== undefined ? updateData.vendorCost : existingOrder.vendorCost;
    const processingFee = updateData.processingFee !== undefined ? updateData.processingFee : existingOrder.processingFee;
    updateData.profit = Number(amount || 0) - vendorCost - processingFee;

    if (req.body.service !== undefined && String(req.body.service || '').trim() && req.body.service !== 'Unclassified Website Request') {
      updateData['missingData.serviceCategory'] = false;
    }
    if (req.body.customer?.address !== undefined && String(req.body.customer.address || '').trim()) {
      updateData['missingData.serviceAddress'] = false;
    }
    
    // Track customer changes
    if (req.body.customer) {
      if (req.body.customer.name && req.body.customer.name !== existingOrder.customer?.name) {
        changes.customerName = req.body.customer.name;
      }
      if (req.body.customer.email !== undefined && req.body.customer.email !== existingOrder.customer?.email) {
        changes.email = req.body.customer.email;
      }
      if (req.body.customer.phone !== undefined && req.body.customer.phone !== existingOrder.customer?.phone) {
        changes.phone = req.body.customer.phone;
      }
      if (req.body.customer.address !== undefined && req.body.customer.address !== existingOrder.customer?.address) {
        changes.address = req.body.customer.address;
      }
    }
    
    // Track other changes
    if (req.body.priority && req.body.priority !== existingOrder.priority) {
      changes.priority = req.body.priority;
    }
    if (req.body.description !== undefined && req.body.description !== existingOrder.description) {
      changes.description = req.body.description;
    }
    if (req.body.notes !== undefined && req.body.notes !== existingOrder.notes) {
      changes.notes = req.body.notes;
    }
    
    // Handle recurring order fields
    if (updateData.orderType) {
      if (updateData.orderType === 'recurring') {
        // Validate recurring frequency is provided
        if (!updateData.recurringFrequency && !req.body.recurringFrequency) {
          const existingOrder = await Order.findById(req.params.id);
          if (!existingOrder.recurringFrequency) {
            return res.status(400).json({ message: 'Recurring frequency is required for recurring orders' });
          }
        }
        // Set recurring fields
        if (req.body.recurringFrequency) updateData.recurringFrequency = req.body.recurringFrequency;
        if (req.body.recurringEndDate) updateData.recurringEndDate = parseMdtDateInput(req.body.recurringEndDate);
        if (req.body.recurringNotes !== undefined) updateData.recurringNotes = req.body.recurringNotes;
        
        // Handle custom days
        if (req.body.recurringFrequency === 'custom' && req.body.recurringCustomDays) {
          updateData.recurringCustomDays = Number(req.body.recurringCustomDays);
        } else if (req.body.recurringFrequency && req.body.recurringFrequency !== 'custom') {
          // Clear custom days if switching from custom to another frequency
          updateData.recurringCustomDays = null;
        }
      } else if (updateData.orderType === 'one-time') {
        // Clear recurring fields when switching to one-time
        updateData.recurringFrequency = null;
        updateData.recurringEndDate = null;
        updateData.recurringNotes = null;
        updateData.recurringCustomDays = null;
      }
    }
    
    const order = await Order.findByIdAndUpdate(
      req.params.id, 
      updateData, 
      { new: true, runValidators: true }
    ).populate('vendor').populate('employee');
    
    console.log('Order updated successfully:', order.orderId);
    
    // Sync changes to Payment
    if (changes.amount !== undefined) {
      try {
        const Payment = require('../models/Payment');
        const payment = await Payment.findOne({ order: order._id });
        
        if (payment) {
          payment.amount = changes.amount;
          await payment.save();
          console.log(' Synced payment amount:', payment.paymentId, 'to', changes.amount);
        }
      } catch (paymentError) {
        console.error(' Error syncing payment amount:', paymentError.message);
      }
    }
    
    // Sync ALL changes to Pipeline Record
    if (Object.keys(changes).length > 0 && order.pipelineRecordId) {
      try {
        const PipelineRecord = require('../models/PipelineRecord');
        const pipelineRecord = await PipelineRecord.findById(order.pipelineRecordId);
        
        if (pipelineRecord) {
          console.log('Found linked pipeline record:', pipelineRecord._id);
          
          // Sync all changed fields
          if (changes.customerName) pipelineRecord.customerName = changes.customerName;
          if (changes.email !== undefined) pipelineRecord.email = changes.email;
          if (changes.phone !== undefined) pipelineRecord.phone = changes.phone;
          if (changes.address !== undefined) pipelineRecord.address = changes.address;
          if (changes.priority) pipelineRecord.priority = changes.priority;
          if (changes.amount !== undefined) pipelineRecord.budget = changes.amount;
          if (changes.scheduleDate) pipelineRecord.startDate = changes.scheduleDate;
          if (changes.description !== undefined) pipelineRecord.description = changes.description;
          if (changes.notes !== undefined) pipelineRecord.notes = changes.notes;
          
          await pipelineRecord.save();
          console.log(' Synced changes to pipeline record:', pipelineRecord._id, changes);
        }
      } catch (pipelineError) {
        console.error(' Error syncing to pipeline record:', pipelineError.message);
      }
    }
    
    console.log('=== ORDER UPDATE COMPLETE ===');
    invalidateOrderStatsCache();
    res.json(order);
  } catch (error) {
    console.error('Update order error:', error);
    console.error('Error stack:', error.stack);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Delete order
router.delete('/:id', authenticateToken, checkRole(['admin']), async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }
    await retainEntityAttachments('order', order, req);
    await order.deleteOne();
    
    console.log('Order deleted:', order._id, 'orderId:', order.orderId);
    
    // Clean up associated pipeline record
    if (order.pipelineRecordId) {
      try {
        const PipelineRecord = require('../models/PipelineRecord');
        await PipelineRecord.findByIdAndDelete(order.pipelineRecordId);
        console.log(' Associated pipeline record deleted:', order.pipelineRecordId);
      } catch (pipelineError) {
        console.error(' Error deleting pipeline record:', pipelineError.message);
      }
    }
    
    // Delete associated payments
    try {
      const Payment = require('../models/Payment');
      const deletedPayments = await Payment.deleteMany({ order: order._id });
      console.log('Deleted', deletedPayments.deletedCount, 'payment(s) associated with order:', order.orderId);
    } catch (paymentError) {
      console.error('Error deleting associated payments:', paymentError);
      // Don't fail the order deletion if payment deletion fails
    }
    
    invalidateOrderStatsCache();
    res.json({ message: 'Order deleted successfully' });
  } catch (error) {
    console.error('Delete order error:', error);
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

module.exports = router;
