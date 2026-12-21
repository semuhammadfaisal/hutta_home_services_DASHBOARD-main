const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { CANONICAL_PUBLIC_APP_URL, validatePublicAppUrl } = require('./utils/publicAppUrl');
const PUBLIC_APP_URL = validatePublicAppUrl();
const authenticateToken = require('./middleware/auth');
const checkRole = require('./middleware/rbac');
const { resolveSession } = require('./utils/authSessions');
const { MAX_BODY_BYTES } = require('./utils/websiteIntake');
const { startIntakeEmailWorker, stopIntakeEmailWorker } = require('./utils/intakeEmailWorker');
const { agentPilotAllows, agentPortalEnabled } = require('./utils/featureFlags');
const { createAgentNotificationWorker } = require('./utils/agentNotifications');

// Set default timezone to Arizona Time (MST / GMT-7, no DST)
process.env.TZ = 'America/Phoenix';

const app = express();
const PORT = process.env.PORT || 10000;
const STAFF_ROLES = ['admin', 'manager', 'account_rep'];
const staffOnly = checkRole(STAFF_ROLES);
const requireAgentPortalEnabled = (_req, res, next) => agentPortalEnabled()
  ? next()
  : res.status(404).json({ message: 'The real estate agent portal is not available' });

if (process.env.NODE_ENV === 'production' && String(process.env.HUTTAS_WEBHOOK_SECRET || '').length < 32) {
  throw new Error('HUTTAS_WEBHOOK_SECRET must contain at least 32 characters in production');
}

if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

const SLOW_MS = parseInt(process.env.SLOW_REQUEST_MS || '1000', 10);

// Global error handlers
process.on('uncaughtException', (error) => {
  console.error(' Uncaught Exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error(' Unhandled Rejection at:', promise, 'reason:', reason);
});

app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  if (/\/(?:login|signup|vendor-signup|activate-account|reset-password|forgot-password)\.html$/i.test(_req.path)) {
    res.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  }
  next();
});

// CORS configuration
app.use(cors({
  origin: [
    ...(process.env.NODE_ENV === 'production' ? [] : [
      'http://localhost:3000', 'http://localhost:5500', 'http://127.0.0.1:5500'
    ]),
    CANONICAL_PUBLIC_APP_URL,
    PUBLIC_APP_URL
  ],
  credentials: true
}));

app.use(compression({ threshold: 1024 }));

const authRouteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many attempts, please try again later.' }
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.API_RATE_LIMIT_MAX || '800', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' }
});

app.use('/api/auth', require('./middleware/authRequest'));
app.use('/api/auth/login', authRouteLimiter);
app.use('/api/auth/commercial-invite-signup', authRouteLimiter);
app.use('/api/auth/commercial-invitation', authRouteLimiter);
app.use('/api/auth/change-password', authRouteLimiter);
app.use('/api/auth/signup', authRouteLimiter);
app.use('/api/auth/vendor-signup', authRouteLimiter);
app.use('/api/auth/residential-invite-signup', authRouteLimiter);
app.use('/api/auth/forgot-password', authRouteLimiter);
app.use('/api/auth/reset-password', authRouteLimiter);
app.use('/api/auth/activation', authRouteLimiter);
app.use('/api/', apiLimiter);
app.use('/api/auth/residential-invite-signup', requireAgentPortalEnabled);
app.use(['/api/agent', '/api/agent-admin', '/api/residential/agent-invitations'], requireAgentPortalEnabled);

// Bound credentials before the larger application body parsers. Profile avatar uploads use PUT.
const parseAuthBody = express.json({ limit: '32kb' });
app.use('/api/auth', (req, res, next) => {
  if (req.method !== 'POST') return next();
  return parseAuthBody(req, res, next);
});

// Body parsers
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buffer) => {
    const requestPath = req.originalUrl?.split('?')[0];
    if (!['/api/integrations/website-requests', '/api/integrations/website-requests/forminator', '/api/integrations/website-requests/contact-form-7'].includes(requestPath)) return;
    if (buffer.length > MAX_BODY_BYTES) {
      const error = new Error('Website request body is too large');
      error.status = 413;
      throw error;
    }
    req.rawBody = Buffer.from(buffer);
  }
}));
app.use(express.urlencoded({
  limit: '10mb',
  extended: true,
  verify: (req, _res, buffer) => {
    if (!['/api/integrations/website-requests/forminator', '/api/integrations/website-requests/contact-form-7'].includes(req.originalUrl?.split('?')[0])) return;
    if (buffer.length > MAX_BODY_BYTES) {
      const error = new Error('Forminator request body is too large');
      error.status = 413;
      throw error;
    }
    req.rawBody = Buffer.from(buffer);
  }
}));

// Request logging + slow request warning
app.use((req, res, next) => {
  const started = Date.now();
  console.log(`${req.method} ${req.path}`);

  const timeout = setTimeout(() => {
    console.log(` Request timeout: ${req.method} ${req.path}`);
  }, 5000);

  res.on('finish', () => {
    clearTimeout(timeout);
    const ms = Date.now() - started;
    if (ms >= SLOW_MS) {
      console.warn(` Slow request ${ms}ms ${req.method} ${req.path}`);
    }
  });
  next();
});

// Health check route
app.get('/api/health', async (req, res) => {
  const payload = {
    status: 'OK',
    timestamp: new Date().toLocaleString('en-US', { timeZone: 'America/Phoenix' }),
    uptime: process.uptime(),
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    memory: process.memoryUsage(),
    timezone: 'America/Phoenix (MST, GMT-7)'
  };
  res.json(payload);
});

app.get('/api/health/ready', async (_req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) throw new Error('database disconnected');
    const started = Date.now(); await mongoose.connection.db.admin().ping();
    const latencyMs = Date.now() - started; const ready = latencyMs < Number(process.env.READINESS_DB_MAX_MS || 1500);
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'degraded', database: 'connected', latencyMs });
  } catch {
    res.status(503).json({ status: 'not_ready', database: 'disconnected' });
  }
});

// API Routes with error handling
try {
  // Explicit public API allowlist. Protected endpoints inside these mixed routers
  // apply their own authentication before the default-deny boundary below.
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/vendor-onboarding', require('./routes/vendorOnboarding'));
  app.use('/api/incoming-quotes', require('./routes/incomingQuotes'));
  app.use('/api/outgoing-quotes', require('./routes/outgoingQuotes'));
  app.use('/api/scheduling', require('./routes/scheduling'));
  app.use('/api/closeout', require('./routes/closeout'));
  app.use('/api/integrations', require('./routes/websiteRequests'));
  app.use('/api/intake-completion', require('./routes/intakeCompletion'));

  // Every API mounted after this line requires an active, approved session.
  app.use('/api', authenticateToken);
    app.use('/api/residential', checkRole(['residential']), require('./routes/residential'));
    app.use('/api/residential/features', checkRole(['residential']), require('./routes/residentialFeatures'));
    app.use('/api/residential/agent-invitations', checkRole(['residential']), require('./routes/agentClientInvitations'));
    app.use('/api/agent', checkRole(['real_estate_agent']), require('./routes/agent'));
    app.use('/api/agent-admin', staffOnly, require('./routes/agentAdmin'));
    app.use('/api/commercial', checkRole(['commercial']), require('./routes/commercial'));
    app.use('/api/commercial-admin', staffOnly, require('./routes/commercialAdmin'));
    app.use('/api/vendor-portal', checkRole(['vendor']), require('./routes/vendorPortal'));
    app.use('/api/vendor-portal-admin', staffOnly, require('./routes/vendorPortalAdmin'));
    app.use('/api/portal-admin', staffOnly, require('./routes/portalAdmin'));
  app.use('/api/users', checkRole(['admin']), require('./routes/users'));
  app.use('/api/dashboard', staffOnly, require('./routes/dashboard'));
  app.use('/api/orders', staffOnly, require('./routes/orders'));
  app.use('/api/autopilot-plans', staffOnly, require('./routes/autopilotPlans'));
  app.use('/api/customers', staffOnly, require('./routes/customers'));
  app.use('/api/vendors', staffOnly, require('./routes/vendors'));
  app.use('/api/employees', staffOnly, require('./routes/employees'));
  app.use('/api/projects', staffOnly, require('./routes/projects'));
  app.use('/api/payments', checkRole(['admin']), require('./routes/payments'));
  app.use('/api/notes', staffOnly, require('./routes/notes'));
  app.use('/api/reports', checkRole(['admin']), require('./routes/reports'));
  app.use('/api/settings', checkRole(['admin']), require('./routes/settings'));
  app.use('/api/notifications', require('./routes/notifications'));
  app.use('/api/workflow-center', staffOnly, require('./routes/workflowCenter'));
  app.use('/api/intakes', staffOnly, require('./routes/intakes'));
  app.use('/api/stages', staffOnly, require('./routes/stages'));
  app.use('/api/pipeline-records', staffOnly, require('./routes/pipelineRecords'));
  app.use('/api/pipeline-movements', staffOnly, require('./routes/pipelineMovements'));
  app.use('/api/attachments', staffOnly, require('./routes/attachments'));
  app.use('/api/upload', staffOnly, require('./routes/gridfs-upload'));
  app.use('/uploads', authenticateToken, staffOnly, require('./routes/gridfs-upload'));
  console.log(' All routes loaded');
} catch (error) {
  console.error(' Error loading routes:', error);
  process.exit(1);
}

const staticOptions = {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js')) {
      res.setHeader('Content-Type', 'application/javascript');
      const authAsset = /^(api-service|login-script|signup-script|vendor-signup|forgot-password|reset-password|activate-account)\.js$/.test(path.basename(filePath));
      res.setHeader('Cache-Control', authAsset ? 'no-store, max-age=0' : 'public, max-age=86400, stale-while-revalidate=3600');
    } else if (filePath.endsWith('.css')) {
      res.setHeader('Content-Type', 'text/css');
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=3600');
    } else if (/\.(png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|eot)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    } else if (filePath.endsWith('.html')) {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-store, max-age=0');
    }
  }
};

async function serveDashboard(req, res, next) {
  try {
    const resolved = await resolveSession(req, res);
    if (!resolved) {
      const returnTo = encodeURIComponent('/pages/admin-dashboard.html' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
      return res.redirect(302, `/pages/login.html?returnTo=${returnTo}`);
    }
    if (!STAFF_ROLES.includes(resolved.user.role)) {
      return res.status(403).type('text/plain').send('This page is available to SMPLfix staff only.');
    }
    res.set({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.sendFile(path.join(__dirname, '../pages/admin-dashboard.html'));
  } catch (error) {
    return next(error);
  }
}

async function serveResidentialPortal(req, res, next) {
  try {
    const resolved = await resolveSession(req, res);
    if (!resolved) {
      const returnTo = encodeURIComponent('/pages/residential-portal.html');
      return res.redirect(302, `/pages/login.html?returnTo=${returnTo}`);
    }
    if (resolved.user.role !== 'residential') {
      return res.status(403).type('text/plain').send('This page is available to residential clients only.');
    }
    res.set({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.sendFile(path.join(__dirname, '../pages/residential-portal.html'));
  } catch (error) {
    return next(error);
  }
}

async function serveAgentPortal(req, res, next) {
  try {
    if (!agentPortalEnabled()) return res.status(404).type('text/plain').send('The real estate agent portal is not available.');
    const resolved = await resolveSession(req, res);
    if (!resolved) {
      const returnTo = encodeURIComponent('/pages/agent-portal.html');
      return res.redirect(302, `/pages/login.html?returnTo=${returnTo}`);
    }
    if (resolved.user.role !== 'real_estate_agent') {
      return res.status(403).type('text/plain').send('This page is available to real estate agents only.');
    }
    if (!agentPilotAllows(resolved.user)) return res.status(403).type('text/plain').send('This account is not included in the current agent portal pilot.');
    res.set({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.sendFile(path.join(__dirname, '../pages/agent-portal.html'));
  } catch (error) {
    return next(error);
  }
}

async function serveCommercialPortal(req, res, next) {
  try {
    const resolved = await resolveSession(req, res);
    if (!resolved) {
      const returnTo = encodeURIComponent('/pages/commercial-portal.html');
      return res.redirect(302, `/pages/login.html?returnTo=${returnTo}`);
    }
    if (resolved.user.role !== 'commercial') {
      return res.status(403).type('text/plain').send('This page is available to commercial clients only.');
    }
    res.set({ 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    return res.sendFile(path.join(__dirname, '../pages/commercial-portal.html'));
  } catch (error) {
    return next(error);
  }
}

async function serveVendorPortal(req, res, next) {
  try {
    const resolved = await resolveSession(req, res);
    if (!resolved) return res.redirect(302, `/pages/login.html?returnTo=${encodeURIComponent('/pages/vendor-portal.html')}`);
    if (resolved.user.role !== 'vendor') return res.status(403).type('text/plain').send('This page is available to authorized vendors only.');
    res.set({ 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    return res.sendFile(path.join(__dirname, '../pages/vendor-portal.html'));
  } catch (error) { return next(error); }
}

async function serveProtectedPage(req, res, next) {
  try {
    const resolved = await resolveSession(req, res);
    if (!resolved) {
      const returnTo = encodeURIComponent(req.originalUrl.startsWith('/') ? req.originalUrl : '/pages/admin-dashboard.html');
      return res.redirect(302, `/pages/login.html?returnTo=${returnTo}`);
    }
    if (!STAFF_ROLES.includes(resolved.user.role)) {
      return res.status(403).type('text/plain').send('This page is available to SMPLfix staff only.');
    }
    const fileName = path.posix.basename(req.path);
    res.set({ 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache' });
    return res.sendFile(path.join(__dirname, '../pages', fileName));
  } catch (error) {
    return next(error);
  }
}

app.get(['/pages/admin-dashboard.html', '/admin-dashboard.html'], serveDashboard);
app.get(['/pages/residential-portal.html', '/residential-portal.html'], serveResidentialPortal);
app.get(['/pages/agent-portal.html', '/agent-portal.html'], serveAgentPortal);
app.get(['/pages/commercial-portal.html', '/commercial-portal.html'], serveCommercialPortal);
app.get(['/pages/vendor-portal.html', '/vendor-portal.html'], serveVendorPortal);

// Public static content is deliberately limited; the repository root and the
// protected dashboard HTML are never exposed through static middleware.
app.use('/assets', express.static(path.join(__dirname, '../assets'), staticOptions));
app.use('/config', express.static(path.join(__dirname, '../config'), staticOptions));
app.use('/components', express.static(path.join(__dirname, '../components'), staticOptions));
app.use('/pages', (req, res, next) => {
  const fileName = path.posix.basename(req.path).toLowerCase();
  if (fileName === 'admin-dashboard.html') return serveDashboard(req, res, next);
  if (fileName === 'agent-portal.html') return serveAgentPortal(req, res, next);
  if (fileName === 'commercial-portal.html') return serveCommercialPortal(req, res, next);
  if (fileName === 'vendor-portal.html') return serveVendorPortal(req, res, next);
  if (fileName === 'agent-invitation.html' && !agentPortalEnabled()) return res.status(404).type('text/plain').send('The real estate agent portal is not available.');
  const publicPages = new Set(['login.html', 'signup.html', 'vendor-signup.html', 'forgot-password.html', 'reset-password.html', 'activate-account.html', 'agent-invitation.html', 'commercial-invitation.html', 'vendor-onboarding.html', 'vendor-quote.html', 'customer-quote.html', 'vendor-schedule.html', 'vendor-completion.html', 'customer-satisfaction.html', 'complete-request.html']);
  if (fileName.endsWith('.html') && !publicPages.has(fileName)) return serveProtectedPage(req, res, next);
  if (['signup.html','login.html','forgot-password.html','reset-password.html','activate-account.html','complete-request.html','vendor-completion.html','customer-satisfaction.html'].includes(fileName)) res.set({ 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' });
  return next();
}, express.static(path.join(__dirname, '../pages'), { ...staticOptions, index: false }));
app.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json');
  res.sendFile(path.join(__dirname, '../manifest.webmanifest'));
});
app.get('/sw.js', (_req, res) => {
  res.set({
    'Content-Type': 'application/javascript',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Pragma: 'no-cache',
    Expires: '0'
  });
  res.sendFile(path.join(__dirname, '../sw.js'));
});
app.get('/favicon.ico', (_req, res) => res.sendFile(path.join(__dirname, '../favicon.ico')));

// Serve index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../index.html'));
});

// Catch-all route for SPA
app.get('*', (req, res) => {
  if (!req.path.startsWith('/api')) {
    // Never serve index.html for a missing file. Doing so can execute the root
    // redirect from a nested URL and previously caused /pages/pages/... loops.
    if (path.extname(req.path)) {
      return res.status(404).type('text/plain').send('File not found');
    }
    res.sendFile(path.join(__dirname, '../index.html'));
  } else {
    res.status(404).json({ message: 'Not found' });
  }
});

// Global error handler
app.use((err, req, res, next) => {
  // Never log malformed authentication bodies, tokens or passwords.
  if (/^\/api\/auth(?:\/|$)/i.test(req.path)) {
    const status = [400, 401, 403, 413, 415, 429].includes(err.status) ? err.status : 500;
    console.error('Authentication request failed', status);
    return res.status(status).json({ message: status === 413 ? 'Request too large' : 'Authentication request failed' });
  }
  const websiteIntakeRequest = String(req.originalUrl || '').split('?')[0].startsWith('/api/integrations/website-requests');
  if (websiteIntakeRequest) {
    console.error(' Website intake request error:', err?.name || 'request_error');
  } else {
    console.error(' Error:', err);
  }
  res.status(err.status || 500).json({
    message: err.message || 'Internal server error',
    ...(err.code ? { code: err.code } : {}),
    ...(err.exposeDetails ? { details: err.exposeDetails } : {}),
    error: process.env.NODE_ENV === 'development' && !websiteIntakeRequest ? err : {}
  });
});

// Connect to MongoDB THEN start server
const { createCommercialReportWorker } = require('./utils/commercialReportWorker');
const { createResidentialAutopilotWorker } = require('./utils/residentialAutopilotWorker');
const commercialReportWorker = createCommercialReportWorker({ run: () => require('./run-commercial-report-scheduler').run(), connected: () => mongoose.connection.readyState === 1 });
const residentialAutopilotWorker = createResidentialAutopilotWorker({ run: () => require('./run-residential-autopilot-scheduler').run(), connected: () => mongoose.connection.readyState === 1 });
const agentNotificationWorker = createAgentNotificationWorker({ connected: () => mongoose.connection.readyState === 1 });
process.once('SIGTERM', () => commercialReportWorker.stop());
process.once('SIGINT', () => commercialReportWorker.stop());
process.once('SIGTERM', () => residentialAutopilotWorker.stop());
process.once('SIGINT', () => residentialAutopilotWorker.stop());
process.once('SIGTERM', () => agentNotificationWorker.stop());
process.once('SIGINT', () => agentNotificationWorker.stop());

async function ensureCoreIndexes() {
  const models = [
    require('./models/AuthSession'),
    require('./models/User'),
    require('./models/Notification'),
    require('./models/PipelineRecord'),
    require('./models/Stage'),
    require('./models/Payment'),
    require('./models/Order'),
    require('./models/Customer'),
    require('./models/Vendor'),
    require('./models/Employee')
  ];
  try {
    await Promise.all(models.map(model => model.createIndexes().catch(err => {
      console.warn(`[index] Warning verifying indexes for ${model.modelName}:`, err?.message || err);
    })));
    console.log(' Core database indexes verified');
  } catch (error) {
    console.warn('[index] Core index verification non-fatal warning:', error?.message || error);
  }
}

async function startServer() {
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      autoIndex: false,
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: parseInt(process.env.MONGODB_MAX_POOL_SIZE || '30', 10),
      minPoolSize: parseInt(process.env.MONGODB_MIN_POOL_SIZE || '5', 10)
    });
    console.log(' MongoDB Connected');
    await ensureCoreIndexes();
    
    app.listen(PORT, '0.0.0.0', () => {
      console.log(' Server running on port', PORT);
      console.log(' API Base: http://localhost:' + PORT + '/api');
      console.log(' Health check: http://localhost:' + PORT + '/api/health');
      startIntakeEmailWorker();
      if (process.env.COMMERCIAL_REPORT_SCHEDULER_ENABLED !== 'false') commercialReportWorker.start();
      if (process.env.RESIDENTIAL_AUTOPILOT_SCHEDULER_ENABLED !== 'false') residentialAutopilotWorker.start();
      if (process.env.AGENT_NOTIFICATION_WORKER_ENABLED !== 'false') agentNotificationWorker.start();
    });
  } catch (error) {
    console.error(' Failed to start server:', error);
    process.exit(1);
  }
}

startServer();

process.once('SIGTERM', stopIntakeEmailWorker);
process.once('SIGINT', stopIntakeEmailWorker);
