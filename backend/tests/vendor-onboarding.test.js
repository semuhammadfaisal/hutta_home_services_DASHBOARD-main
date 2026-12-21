const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Vendor = require('../models/Vendor');
const VendorInvitation = require('../models/VendorInvitation');
const { encryptTaxId, decryptTaxId, maskedTaxId } = require('../utils/taxIdCrypto');
const onboardingRoute = require('../routes/vendorOnboarding');
const { buildPublicUrl, getPublicAppUrl } = require('../utils/publicAppUrl');
const { getEmailDeliveryStatus, vendorInvitationEmailShell, vendorLifecycleEmailShell } = require('../utils/emailService');

const internals = onboardingRoute._test;

test('invitation tokens are high entropy and only deterministic hashes are persisted', () => {
  const first = internals.generateToken();
  const second = internals.generateToken();
  assert.notEqual(first, second);
  assert.ok(first.length >= 40);
  assert.match(internals.hashToken(first), /^[a-f0-9]{64}$/);
  assert.equal(internals.hashToken(first), internals.hashToken(first));
  assert.equal(VendorInvitation.schema.path('tokenHash').options.select, false);
});

test('vendor onboarding defaults preserve manual vendor behavior', () => {
  const vendor = new Vendor({ name: 'Manual Vendor', category: 'plumbing' });
  assert.equal(vendor.onboardingSource, 'manual');
  assert.equal(vendor.onboardingStatus, 'approved');
  assert.equal(vendor.isActive, true);
  assert.ok(Vendor.schema.indexes().some(([fields, options]) => fields.invitationId === 1 && options.unique && options.sparse));
});

test('invited vendor can be represented as inactive and pending review', () => {
  const vendor = new Vendor({
    name: 'Invited Vendor', category: 'electrical', onboardingSource: 'invitation',
    onboardingStatus: 'pending_review', isActive: false,
    onboardingHistory: [{ action: 'submitted', message: 'Submitted' }]
  });
  assert.equal(vendor.validateSync(), undefined);
  assert.equal(vendor.isActive, false);
  assert.equal(vendor.onboardingHistory[0].action, 'submitted');
});

test('Tax IDs encrypt with AES-GCM and expose only a masked last four by default', () => {
  const previous = process.env.TAX_ID_ENCRYPTION_KEY;
  process.env.TAX_ID_ENCRYPTION_KEY = '11'.repeat(32);
  try {
    const encrypted = encryptTaxId('12-3456789');
    assert.notEqual(encrypted.encrypted, '123456789');
    assert.equal(decryptTaxId(encrypted), '123456789');
    assert.equal(encrypted.last4, '6789');
    assert.equal(maskedTaxId(encrypted.last4), '***-**-6789');
    assert.equal(Vendor.schema.path('einTaxIdEncrypted').options.select, false);
  } finally {
    if (previous === undefined) delete process.env.TAX_ID_ENCRYPTION_KEY;
    else process.env.TAX_ID_ENCRYPTION_KEY = previous;
  }
});

test('public upload signature validation rejects mismatched content', () => {
  assert.equal(internals.validFileSignature({ originalname: 'contract.pdf', buffer: Buffer.from('%PDF-1.7') }), true);
  assert.equal(internals.validFileSignature({ originalname: 'contract.pdf', buffer: Buffer.from('not a pdf') }), false);
  assert.equal(internals.validFileSignature({ originalname: 'photo.jpg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]) }), true);
  assert.equal(internals.validFileSignature({ originalname: 'payload.txt', buffer: Buffer.from([0x41, 0x00, 0x42]) }), false);
});

test('public tokens stay out of URL paths and are read from the request header', () => {
  const routeSource = fs.readFileSync(path.join(__dirname, '../routes/vendorOnboarding.js'), 'utf8');
  const clientSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding.js'), 'utf8');
  assert.doesNotMatch(routeSource, /public\/form\/:token/);
  assert.match(routeSource, /x-vendor-invite-token/);
  assert.match(clientSource, /window\.location\.hash/);
  assert.match(clientSource, /history\.replaceState/);
  assert.doesNotMatch(clientSource, /\?token=/);
});

test('public links always use HTTPS and reject localhost or private origins', () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    PUBLIC_APP_URL: process.env.PUBLIC_APP_URL,
    FRONTEND_URL: process.env.FRONTEND_URL
  };
  try {
    process.env.NODE_ENV = 'development';
    process.env.PUBLIC_APP_URL = 'http://localhost:5500';
    delete process.env.FRONTEND_URL;
    assert.throws(() => getPublicAppUrl(), /public HTTPS/);
    process.env.PUBLIC_APP_URL = 'http://192.168.1.20:5500';
    assert.throws(() => getPublicAppUrl(), /public HTTPS/);
    process.env.PUBLIC_APP_URL = 'https://app.smplfix.com/dashboard';
    assert.throws(() => getPublicAppUrl(), /must not include a path/);
    process.env.PUBLIC_APP_URL = 'https://app.smplfix.com';
    assert.equal(getPublicAppUrl(), 'https://app.smplfix.com');
    assert.equal(
      buildPublicUrl('/pages/vendor-onboarding.html', 'token=secret-token'),
      'https://app.smplfix.com/pages/vendor-onboarding.html#token=secret-token'
    );
    for (const publicPath of [
      '/pages/reset-password.html?token=reset',
      '/pages/vendor-quote.html#token=quote',
      '/pages/customer-quote.html?token=customer',
      '/pages/vendor-schedule.html?token=schedule',
      '/pages/vendor-completion.html#token=completion',
      '/pages/customer-satisfaction.html#token=satisfaction',
      '/assets/images/smplfix-logo-ink.png',
      '/pages/admin-dashboard.html#workflow-center'
    ]) {
      assert.equal(new URL(publicPath, `${getPublicAppUrl()}/`).origin, 'https://app.smplfix.com');
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('email delivery uses the verified smplfix Resend sender and Gmail fallback', () => {
  const previous = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_REPLY_TO: process.env.EMAIL_REPLY_TO,
    EMAIL_USER: process.env.EMAIL_USER,
    EMAIL_PASSWORD: process.env.EMAIL_PASSWORD
  };
  try {
    process.env.RESEND_API_KEY = 'test-key';
    process.env.EMAIL_FROM = 'smplfix <sales@smplfix.com>';
    process.env.EMAIL_REPLY_TO = 'sales@smplfix.com';
    process.env.EMAIL_USER = 'legacy-hutta@gmail.com';
    process.env.EMAIL_PASSWORD = 'app-password';
    assert.equal(getEmailDeliveryStatus().provider, 'resend');
    assert.equal(getEmailDeliveryStatus().sender, 'sales@smplfix.com');

    delete process.env.RESEND_API_KEY;
    assert.equal(getEmailDeliveryStatus().provider, 'gmail');
    assert.equal(getEmailDeliveryStatus().warning, null);
    assert.equal(getEmailDeliveryStatus().sender, 'legacy-hutta@gmail.com');

    delete process.env.EMAIL_PASSWORD;
    assert.equal(getEmailDeliveryStatus().provider, 'unconfigured');
    assert.match(getEmailDeliveryStatus().warning, /configured Resend sender/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('generic email templates use SMPLFix presentation without changing delivery transport', () => {
  const emailSource = fs.readFileSync(path.join(__dirname, '../utils/emailService.js'), 'utf8');
  assert.doesNotMatch(emailSource, /class="logo"|logo-card|LOGO_CONTENT_ID/);
  assert.doesNotMatch(emailSource, /class="hero-mark"/);
  assert.match(emailSource, /table role="presentation" class="page"/);
  assert.match(emailSource, /\.brand\{[^}]*background:#0b0b0c/);
  assert.match(emailSource, /h1\{[^}]*color:#0b0b0c/);
  assert.match(emailSource, /smplfix-logo-reversed\.png/);
  assert.match(emailSource, /smplfix-logo-ink\.png/);
  assert.match(emailSource, /YOUR PROPERTY, HANDLED\./);
  assert.match(emailSource, /DISPLAY_SUPPORT_ADDRESS = 'sales@smplfix\.com'/);
  assert.match(emailSource, /Professional Home Services Management Platform/);
  assert.match(emailSource, /smplfix <\$\{REQUIRED_SENDER_ADDRESS\}>/);
  assert.match(emailSource, /REQUIRED_SENDER_ADDRESS = 'sales@smplfix\.com'/);
  assert.match(emailSource, /process\.env\.EMAIL_REPLY_TO/);
  assert.match(emailSource, /Resend|nodemailer|smtp\.gmail\.com|EMAIL_PASSWORD/i);
  assert.equal((emailSource.match(/Hutta Home Services/g) || []).length, 0);
  assert.equal((emailSource.match(/sales@huttas\.com/g) || []).length, 0);
  assert.doesNotMatch(emailSource, /Your Hutta service quote|Thank you for contacting Hutta Home Services|Hutta Home Services team/);
  for (const sender of [
    'sendPasswordResetEmail',
    'sendAccountActionEmail'
  ]) {
    assert.match(emailSource, new RegExp(`${sender}[\\s\\S]*emailShell\\(`));
  }
  assert.match(emailSource, /sendVendorInvitationEmail[\s\S]*vendorInvitationEmailShell\(/);
  for (const sender of [
    'sendVendorSubmissionReceivedEmail',
    'sendVendorDecisionEmail',
    'sendStaffVendorSubmissionEmail',
    'sendStaffVendorReviewUpdateEmail'
  ]) {
    assert.match(emailSource, new RegExp(`${sender}[\\s\\S]*vendorLifecycleEmailShell\\(`));
  }
});

test('vendor onboarding invitation uses the responsive SMPLFix email design', () => {
  const html = vendorInvitationEmailShell({
    companyName: 'M&W <Services>',
    categoryLabel: 'Plumbing & Drainage',
    formUrl: 'https://example.com/vendor#token=secret',
    expiresAt: '2026-08-13T20:05:38.000Z',
    personalMessage: 'Welcome <team>\nBring documents.',
    purpose: 'initial'
  });

  assert.match(html, /class="vendor-header"[^>]*background:#0b0b0c/);
  assert.match(html, /smplfix-logo-reversed\.png/);
  assert.match(html, /smplfix-logo-ink\.png/);
  assert.match(html, /YOUR PROPERTY, HANDLED\./);
  assert.match(html, /Vendor Onboarding[\s\S]*Invitation/);
  assert.match(html, /ASSIGNED SERVICE CATEGORY/);
  assert.match(html, /Plumbing &amp; Drainage/);
  assert.match(html, /Open Secure Vendor Form/);
  assert.match(html, /Private one-time link/);
  assert.match(html, /Professional Home Services Management Platform/);
  assert.match(html, /sales@smplfix\.com/);
  assert.match(html, /@media only screen and \(max-width:620px\)/);
  assert.match(html, /@media only screen and \(max-width:420px\)/);
  assert.match(html, /Space Grotesk/);
  assert.match(html, /Space Mono/);
  assert.match(html, /class="vendor-wrap" width="720"/);
  assert.match(html, /M&amp;W &lt;Services&gt;/);
  assert.match(html, /Welcome &lt;team&gt;<br>Bring documents\./);
  assert.doesNotMatch(html, /class="vendor-hero-icon"|>VO<|categoryInitial/);
  assert.doesNotMatch(html, /#0056b8|#075eb8|#1d4ed8|#2563eb|#3b82f6/i);
  assert.doesNotMatch(html, /Hutta Home Services|Huttas|sales@huttas\.com/i);
});

test('remaining vendor onboarding emails use the responsive SMPLFix lifecycle design', () => {
  const html = vendorLifecycleEmailShell({
    eyebrow: 'STAFF REVIEW',
    title: 'Vendor Submission',
    titleAccent: 'Ready for Review',
    recipientName: 'M&W <Services>',
    intro: 'A vendor application is ready.',
    content: '<p style="margin:0">Vendor reference: SAFE-123</p>',
    ctaUrl: 'https://example.com/review?tab=vendor-reviews&next=1',
    ctaLabel: 'Review Vendor',
    preheader: 'Review the submitted vendor application.',
    tone: 'success'
  });

  assert.match(html, /class="vendor-header"[^>]*background:#0b0b0c/);
  assert.match(html, /smplfix-logo-reversed\.png/);
  assert.match(html, /smplfix-logo-ink\.png/);
  assert.match(html, /YOUR PROPERTY, HANDLED\./);
  assert.match(html, /Vendor Submission[\s\S]*Ready for Review/);
  assert.match(html, /Review Vendor/);
  assert.match(html, /Professional Home Services Management Platform/);
  assert.match(html, /sales@smplfix\.com/);
  assert.match(html, /@media only screen and \(max-width:620px\)/);
  assert.match(html, /@media only screen and \(max-width:420px\)/);
  assert.match(html, /Space Grotesk/);
  assert.match(html, /Space Mono/);
  assert.match(html, /class="vendor-wrap" width="720"/);
  assert.match(html, /M&amp;W &lt;Services&gt;/);
  assert.doesNotMatch(html, /#0056b8|#075eb8|#1d4ed8|#2563eb|#3b82f6/i);
  assert.doesNotMatch(html, /Hutta Home Services|Huttas|sales@huttas\.com/i);
});

test('onboarding route and UI include approval, change, rejection, resend, and revoke workflows', () => {
  const routeSource = fs.readFileSync(path.join(__dirname, '../routes/vendorOnboarding.js'), 'utf8');
  const adminSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding-admin.js'), 'utf8');
  for (const expected of ['approve', 'request_changes', 'reject', 'resend', 'revoke']) {
    assert.match(routeSource + adminSource, new RegExp(expected));
  }
  assert.match(routeSource, /status: 'processing'/);
  assert.match(routeSource, /invitationId/);
  assert.match(adminSource, /vendorEmailDeliveryWarning/);
  assert.match(adminSource, /the configured sender/);
  assert.match(adminSource, /the operations team/);
  assert.doesNotMatch(adminSource, /configured Hutta mailbox|Hutta team/);
});

test('public homepage is stable and missing public files cannot trigger nested login redirect loops', () => {
  const indexSource = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(indexSource, /href="\/pages\/login\.html"/);
  assert.match(indexSource, /href="\/pages\/real-estate-agents\.html"/);
  assert.match(indexSource, /href="\/pages\/property-management\.html"/);
  assert.match(serverSource, /path\.extname\(req\.path\)/);
  assert.match(serverSource, /status\(404\)/);
});

test('review payload exposes a masked Tax ID and a missing-document checklist', () => {
  const vendor = new Vendor({
    name: 'Review Vendor', category: 'plumbing', onboardingSource: 'invitation',
    onboardingStatus: 'pending_review', isActive: false, einTaxIdLast4: '6789',
    documents: [{
      documentId: 'doc-1', name: 'w9.pdf', url: '/api/attachments/vendor/1/doc-1',
      type: 'application/pdf', size: 100, status: 'active', complianceDocumentType: 'w9'
    }]
  });
  const payload = internals.reviewPayload(vendor);
  assert.equal(payload.einTaxIdMasked, '***-**-6789');
  assert.equal(payload.missingDocuments.length, 2);
  assert.ok(payload.missingDocuments.every(document => document.type !== 'w9'));
  assert.ok(payload.missingDocuments.every(document => !['workersCompInsurance', 'huttasAdditionalInsured'].includes(document.type)));
});

test('vendor review queue is separate from the approved vendor list and decisions are atomic', () => {
  const onboardingSource = fs.readFileSync(path.join(__dirname, '../routes/vendorOnboarding.js'), 'utf8');
  const vendorSource = fs.readFileSync(path.join(__dirname, '../routes/vendors.js'), 'utf8');
  const dashboardSource = fs.readFileSync(path.join(__dirname, '../routes/dashboard.js'), 'utf8');
  const adminSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding-admin.js'), 'utf8');
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');

  assert.match(onboardingSource, /router\.get\('\/reviews'/);
  assert.match(onboardingSource, /router\.get\('\/reviews\/:vendorId'/);
  assert.match(onboardingSource, /findOneAndUpdate\(\{/);
  assert.match(onboardingSource, /onboardingStatus: 'pending_review'/);
  assert.match(onboardingSource, /decisionId/);
  assert.match(vendorSource, /onboardingStatus: 'approved'/);
  assert.match(vendorSource, /Vendor applications are read-only until approved/);
  assert.match(vendorSource, /permanently retained in Vendor Reviews/);
  assert.match(dashboardSource, /APPROVED_VENDOR_MATCH/);
  assert.match(pageSource, /id="vendor-reviews"/);
  assert.match(pageSource, /id="vendor-review-detail"/);
  assert.ok(pageSource.indexOf('id="vendorInvitationsPanel"') > pageSource.indexOf('id="vendor-reviews"'));
  assert.ok(pageSource.indexOf('id="vendorInvitationsPanel"') < pageSource.indexOf('id="vendor-review-detail"'));
  for (const behavior of ['loadVendorReviews', 'openVendorReview', 'decideVendorReview', 'refreshVendorReviewCount']) {
    assert.match(adminSource, new RegExp(behavior));
  }
});

test('public onboarding UI provides guided progress, secure metadata, and upload safeguards', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/vendor-onboarding.html'), 'utf8');
  const clientSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding.js'), 'utf8');
  const baseCssSource = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-onboarding.css'), 'utf8');
  const cssSource = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-onboarding-polish.css'), 'utf8');
  assert.match(pageSource, /name="robots" content="noindex,nofollow,noarchive"/);
  assert.match(pageSource, /name="referrer" content="no-referrer"/);
  assert.equal((pageSource.match(/data-form-step=/g) || []).length, 4);
  assert.match(pageSource, /id="formProgressBar"/);
  assert.match(pageSource, /class="progress-track" role="progressbar"/);
  assert.match(pageSource, /aria-valuenow="25"/);
  assert.match(pageSource, /id="categoryInlineDisplay"/);
  assert.match(pageSource, /class="vendor-onboarding-page"/);
  assert.match(pageSource, /smplfix-logo-reversed\.png/);
  assert.ok(pageSource.indexOf('vendor-onboarding-polish.css') > pageSource.indexOf('smplfix-components.css'));
  assert.ok(pageSource.indexOf('smplfix-layout.css') > pageSource.indexOf('vendor-onboarding-polish.css'));
  assert.match(clientSource, /MAX_FILE_BYTES/);
  assert.match(clientSource, /MAX_BATCH_BYTES/);
  assert.match(clientSource, /updateFileSelection/);
  assert.match(clientSource, /focusFirstInvalid/);
  assert.match(clientSource, /setAttribute\('aria-valuenow'/);
  assert.match(cssSource, /\.onboarding-layout/);
  assert.match(cssSource, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(290px,\s*330px\)/);
  assert.match(cssSource, /@media \(max-width:\s*680px\)/);
  assert.match(cssSource, /@media \(max-width:\s*420px\)/);
  assert.match(cssSource, /prefers-reduced-motion/);
  assert.match(cssSource, /\.upload-field\.has-files/);
  assert.match(cssSource, /\.field-error/);
  assert.match(cssSource, /\.sidebar-card-heading[^}]*width:\s*calc\(100% \+ 36px\)/s);
  assert.match(cssSource, /\.assigned-category div > strong[^}]*color:\s*#fff\s*!important/s);
  assert.match(cssSource, /\.secure-session[^}]*background:\s*#171719\s*!important/s);
  const legacyBlue = /#(?:175cd3|0056b8|004494|1d4ed8|2563eb|3b82f6|dbeafe|eff6ff|b2ccff)|rgba\(\s*23\s*,\s*92\s*,\s*211/i;
  assert.doesNotMatch(baseCssSource, legacyBlue);
  assert.doesNotMatch(cssSource, legacyBlue);
});

test('vendor modal keeps manual and invite experiences mutually exclusive', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');
  const adminSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding-admin.js'), 'utf8');
  const cssSource = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-modal-onboarding-polish.css'), 'utf8');
  assert.match(pageSource, /role="tablist" aria-label="Choose how to add a vendor"/);
  assert.match(pageSource, /id="vendorManualSaveButton"/);
  assert.match(pageSource, /id="vendorInviteSendButton"/);
  assert.match(adminSource, /manualForm\.hidden = !manual/);
  assert.match(adminSource, /inviteForm\.hidden = manual/);
  assert.match(adminSource, /aria-selected/);
  assert.match(cssSource, /#vendorModal \[hidden\] \{ display: none !important; \}/);
});

test('vendor management forms use the monochrome SMPLFix system responsively', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');
  const modalCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-modal-onboarding-polish.css'), 'utf8');
  const automationCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-automation-branding.css'), 'utf8');
  const adminCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-onboarding-admin.css'), 'utf8');
  const legacyBlue = /#(?:175cd3|0056b8|004494|1d4ed8|eef4ff|eff6ff|b2ccff)|rgba\(\s*23\s*,\s*92\s*,\s*211/i;

  assert.match(pageSource, /vendor-onboarding-admin\.css\?v=20260807-vendor-management-2/);
  assert.match(pageSource, /vendor-modal-onboarding-polish\.css\?v=20260807-vendor-management-3/);
  assert.match(pageSource, /vendor-automation-branding\.css\?v=20260812-review-toolbar-polish/);
  assert.match(pageSource, /id="vendorModal"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(modalCss, /#vendorModal \.vendor-entry-mode-switch > button\.active/);
  assert.match(modalCss, /#vendorModal :is\(\.btn-add-field, \.vendor-section-header-row \.btn-add-field\)[^{]*\{[^}]*color: var\(--smpl-paper, #fff\) !important;[^}]*background: var\(--vendor-modal-ink\) !important;/s);
  assert.match(modalCss, /#vendorModal #vendorForm > :is\(\.form-section, \.vendor-compliance-section\)/);
  assert.match(modalCss, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(modalCss, /@media \(max-width: 620px\)/);
  assert.doesNotMatch(modalCss, legacyBlue);
  assert.doesNotMatch(automationCss, legacyBlue);
  assert.doesNotMatch(adminCss, legacyBlue);
  assert.doesNotMatch(modalCss, /--vendor-modal-blue/);
  assert.doesNotMatch(automationCss, /--vendor-auto-blue/);
  assert.match(adminCss, /\.vendor-entry-mode-switch button\.active[^}]*background: var\(--vendor-admin-ink/);
  assert.match(adminCss, /\.onboarding-status-badge\.pending_review[^}]*background: var\(--vendor-admin-surface/);
});

test('vendor reviews and application details use the monochrome SMPLFix brand', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');
  const reviewCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-reviews.css'), 'utf8');
  const polishCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-reviews-polish.css'), 'utf8');
  const detailCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-review-detail-polish.css'), 'utf8');
  const automationCss = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-automation-branding.css'), 'utf8');
  const combinedCss = [reviewCss, polishCss, detailCss, automationCss].join('\n');
  const legacyBlue = /blue|#(?:0056b8|175cd3|1849a9|1d4ed8|2563eb|3b82f6|60a5fa|84adff|93c5fd|b2ccff|bfdbfe|dbeafe|eaf2ff|eff6ff|f5f8ff|f8faff)|rgba\(\s*(?:23\s*,\s*92\s*,\s*211|37\s*,\s*99\s*,\s*235)/i;

  assert.match(pageSource, /vendor-reviews\.css\?v=20260807-vendor-reviews-monochrome/);
  assert.match(pageSource, /vendor-reviews-polish\.css\?v=20260807-vendor-reviews-monochrome/);
  assert.match(pageSource, /vendor-review-detail-polish\.css\?v=20260807-vendor-reviews-monochrome/);
  assert.doesNotMatch(combinedCss, legacyBlue);
  assert.match(polishCss, /--review-brand:\s*#0b0b0c/);
  assert.match(polishCss, /\.vendor-review-stats button\.active[^}]*border-color:\s*#0b0b0c/s);
  assert.match(polishCss, /\.onboarding-status-badge\.pending_review[^}]*color:\s*#0b0b0c\s*!important/s);
  assert.match(detailCss, /\.vendor-review-overview::before[^}]*background:\s*#0b0b0c/s);
  assert.match(detailCss, /\.vendor-decision-message textarea:focus[^}]*border-color:\s*#0b0b0c/s);
  assert.match(detailCss, /\.vendor-decision-impact::before[^}]*background:\s*#0b0b0c/s);
});

test('vendor invite supports an optional update recipient email for staff updates', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');
  const adminSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding-admin.js'), 'utf8');
  const routeSource = fs.readFileSync(path.join(__dirname, '../routes/vendorOnboarding.js'), 'utf8');
  const emailSource = fs.readFileSync(path.join(__dirname, '../utils/emailService.js'), 'utf8');

  assert.ok(VendorInvitation.schema.path('updateRecipientEmail'));
  assert.ok(VendorInvitation.schema.path('updateRecipientNotificationError'));
  assert.ok(Vendor.schema.path('updateRecipientNotificationError'));
  assert.match(pageSource, /id="vendorInviteUpdateEmail"/);
  assert.match(pageSource, /Update Email/);
  assert.match(pageSource, /Notification Recipient/);
  assert.match(pageSource, /placeholder="updates@company\.com"/);
  assert.doesNotMatch(adminSource, /prefillVendorUpdateEmail|currentUserEmail\(\)/);
  assert.match(adminSource, /updateRecipientEmail: document\.getElementById\('vendorInviteUpdateEmail'\)/);
  assert.match(routeSource, /A valid update recipient email is required/);
  assert.match(routeSource, /mergeEmails\(users\.map\(user => user\.email\), \[invitation\.updateRecipientEmail\]\)/);
  assert.match(routeSource, /updateRecipientEmail: latestInvitation\?\.updateRecipientEmail/);
  assert.match(emailSource, /sendStaffVendorReviewUpdateEmail/);
});

test('read-only vendor review uses a focused overview and accessible decision dialog', () => {
  const pageSource = fs.readFileSync(path.join(__dirname, '../../pages/admin-dashboard.html'), 'utf8');
  const adminSource = fs.readFileSync(path.join(__dirname, '../../assets/js/vendor-onboarding-admin.js'), 'utf8');
  const cssSource = fs.readFileSync(path.join(__dirname, '../../assets/css/vendor-review-detail-polish.css'), 'utf8');
  assert.match(pageSource, /id="vendorReviewDetailMeta"/);
  assert.match(pageSource, /id="vendorReviewDecisionModal" hidden/);
  assert.match(pageSource, /role="dialog" aria-modal="true"/);
  assert.match(adminSource, /function decisionConfig\(action\)/);
  assert.match(adminSource, /executeVendorReviewDecision/);
  assert.match(adminSource, /modal\.hidden = false/);
  assert.match(cssSource, /\.vendor-review-overview/);
  assert.match(cssSource, /\.vendor-decision-overlay/);
  assert.match(cssSource, /\.vendor-decision-message\[hidden\]/);
});
