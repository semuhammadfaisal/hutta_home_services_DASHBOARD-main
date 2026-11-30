const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyManifest } = require('../utils/agentPortalRecovery');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const profile = read('backend/models/RealEstateAgentProfile.js');
const agent = read('backend/routes/agent.js');
const admin = read('backend/routes/agentAdmin.js');
const server = read('backend/server.js');
const portal = read('assets/js/agent-portal.js');
const api = read('assets/js/api-service.js');
const css = read('assets/css/agent-portal.css');
const html = read('pages/agent-portal.html');
const backup = read('backend/backup-agent-portal.js');
const restore = read('backend/restore-agent-portal.js');

test('agent onboarding is persisted, automatically completed, and exposed to the portal', () => {
  assert.match(profile, /onboarding:[\s\S]*status:[\s\S]*completedSteps:[\s\S]*lastSeenAt/);
  assert.match(agent, /router\.patch\('\/onboarding'/);
  assert.match(agent, /onboardingStatus = setupComplete \? 'completed'/);
  assert.match(api, /updateAgentOnboarding/);
  assert.match(portal, /smplfix-agent-onboarding-seen/);
});

test('mobile layouts preserve touch targets and collapse dense portal content', () => {
  assert.match(css, /@media \(max-width: 780px\)[\s\S]*min-height: 44px/);
  assert.match(css, /@media \(max-width: 420px\)[\s\S]*metric-grid[\s\S]*grid-template-columns: 1fr/);
  assert.match(css, /workspace-tabs[\s\S]*overflow-x: auto/);
});

test('all visible static portal actions are wired and busy actions are accessible', () => {
  for (const id of ['overviewRefresh', 'overviewCustomizeButton', 'openInviteButton', 'portfolioExport', 'copyReferralCode', 'referralExport', 'markAllNotificationsRead', 'logoutButton', 'retryButton']) {
    assert.match(html, new RegExp(`id="${id}"`));
    assert.match(portal, new RegExp(id));
  }
  assert.match(portal, /setAttribute\('aria-busy', String\(busy\)\)/);
  assert.match(portal, /Promise\.allSettled/);
  assert.match(portal, /portal section.*could not refresh/);
});

test('production monitoring includes readiness, slow/error metrics, sync backlog, and audit events', () => {
  assert.match(server, /\/api\/health\/ready/);
  assert.match(admin, /router\.get\('\/operations'/);
  assert.match(admin, /staleSyncEvents/);
  assert.match(agent, /agent_portal_mutation/);
  assert.match(admin, /agent_admin_mutation/);
  assert.match(agent, /X-Request-ID/);
});

test('security boundaries keep agent uploads scoped and financial approvals unavailable', () => {
  assert.match(agent, /FILE_TYPES = new Set\(\['application\/pdf', 'image\/jpeg', 'image\/png', 'image\/webp'\]\)/);
  assert.match(agent, /validFileSignature/);
  assert.match(agent, /canApproveEstimates: false/);
  assert.match(agent, /canManageBilling: false/);
  assert.match(agent, /rateLimit/);
  assert.doesNotMatch(agent, /router\.(?:post|patch|put)\([^\n]*(?:approve-estimate|payment-method|confirm-payment)/i);
});

test('backup tooling creates checksummed archives and restore remains explicitly guarded', () => {
  assert.match(backup, /mongodump/);
  assert.match(backup, /sha256/);
  assert.match(restore, /--apply/);
  assert.match(restore, /CONFIRM_AGENT_PORTAL_RESTORE !== 'RESTORE'/);
  assert.match(restore, /--drop/);
});

test('recovery verification detects both valid and tampered archives', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smplfix-recovery-'));
  try {
    const archivePath = path.join(directory, 'backup.archive.gz');
    fs.writeFileSync(archivePath, 'verified-backup-fixture');
    const digest = crypto.createHash('sha256').update('verified-backup-fixture').digest('hex');
    const manifestPath = `${archivePath}.manifest.json`;
    fs.writeFileSync(manifestPath, JSON.stringify({ schemaVersion: 1, createdAt: new Date().toISOString(), archive: path.basename(archivePath), sha256: digest }));
    const verified = await verifyManifest(manifestPath, { maximumAgeHours: 1 });
    assert.equal(verified.sha256, digest);
    fs.appendFileSync(archivePath, '-tampered');
    await assert.rejects(() => verifyManifest(manifestPath, { maximumAgeHours: 1 }), /checksum/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
