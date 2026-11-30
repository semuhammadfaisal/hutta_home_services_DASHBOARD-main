const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('pages/agent-portal.html');
const portal = read('assets/js/agent-portal.js');
const api = read('assets/js/api-service.js');
const route = read('backend/routes/agent.js');

test('all Phase 2 workspaces remain present and actionable', () => {
  for (const module of ['overview', 'portfolio', 'transactions', 'requests', 'documents', 'referrals', 'notifications', 'account']) {
    assert.match(html, new RegExp(`data-view="${module}"`), `${module} view missing`);
  }
  assert.match(portal, /renderAll\(\).*renderOverview\(\).*renderPortfolio\(\).*renderTransactions\(\).*renderRequests\(\).*renderDocuments\(\).*renderReferrals\(\).*renderNotifications\(\).*renderAccount\(\)/s);
});

test('transaction history and service requests support cursor pagination and filtering', () => {
  for (const id of ['loadMoreArchivedTransactions', 'requestFilter', 'loadMoreRequests']) assert.ok(html.includes(`id="${id}"`));
  assert.match(portal, /historyCursor = historyPayload\.nextCursor/);
  assert.match(portal, /orderCursor = orderPayload\.nextCursor/);
  assert.match(portal, /getAgentTransactionHistory\(\{ cursor: state\.historyCursor \}\)/);
  assert.match(portal, /getAgentOrders\(\{ cursor: state\.orderCursor \}\)/);
  assert.match(api, /getAgentTransactionHistory\(\{ cursor = '', limit = 50 \} = \{\}\)/);
  assert.match(api, /getAgentOrders\(\{ cursor = '', limit = 50 \} = \{\}\)/);
});

test('homeowner invitations use server-side status filters and preserve filters while paging', () => {
  assert.match(route, /\['pending', 'accepted', 'expired', 'revoked'\]\.includes\(req\.query\.status\)/);
  assert.match(route, /\.\.\.\(status \? \{ status \} : \{\}\)/);
  assert.match(api, /getAgentClientInvitations\(\{ cursor = '', status = '', limit = 50 \} = \{\}\)/);
  assert.match(portal, /getAgentClientInvitations\(\{ cursor: state\.invitationCursor, status: state\.invitationFilter \}\)/);
  assert.match(portal, /async function reloadInvitations/);
});

test('requests provide direct transaction and logged-message actions', () => {
  assert.match(portal, /data-transaction-id/);
  assert.match(portal, /data-request-message/);
  assert.match(portal, /element\.messageOrder\.value = requestMessage\.dataset\.requestMessage/);
  assert.match(portal, /homeowner approval remains required/i);
});

test('referrals can be copied and exported without exposing customer financial data', () => {
  for (const id of ['copyReferralCode', 'referralExport']) assert.ok(html.includes(`id="${id}"`));
  assert.match(portal, /async function copyReferralCode/);
  assert.match(portal, /function exportReferralSummary/);
  assert.match(portal, /Converted jobs.*Completed jobs.*Status/s);
  assert.doesNotMatch(portal, /exportReferralSummary[\s\S]{0,1600}(payment|card|bank)/i);
});

test('account security form changes the password and requires a new sign-in', () => {
  for (const id of ['agentPasswordForm', 'currentPassword', 'newPassword', 'confirmPassword', 'passwordFormError', 'passwordSaveButton']) assert.ok(html.includes(`id="${id}"`));
  assert.match(portal, /window\.APIService\.changePassword\(currentPassword, newPassword\)/);
  assert.match(portal, /window\.location\.replace\('\/pages\/login\.html'\)/);
  assert.match(api, /async changePassword\(currentPassword, newPassword\)/);
});
