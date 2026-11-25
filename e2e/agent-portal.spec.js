const { test, expect } = require('@playwright/test');

const agentEmail = process.env.E2E_AGENT_EMAIL;
const agentPassword = process.env.E2E_AGENT_PASSWORD;

async function login(page) {
  await page.goto('/pages/login.html');
  await page.locator('input[type="email"]').fill(agentEmail);
  await page.locator('input[type="password"]').fill(agentPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/agent-portal\.html/);
}

test.describe('real estate agent portal live journey', () => {
  test.skip(!agentEmail || !agentPassword, 'Set E2E_AGENT_EMAIL and E2E_AGENT_PASSWORD for an approved staging agent.');

  test('routes an agent to the protected portal and exposes no approval or payment controls', async ({ page }) => {
    await login(page);
    await expect(page.getByRole('heading', { name: /good (morning|afternoon|evening)/i })).toBeVisible();
    await expect(page.getByText(/approve estimate/i)).toHaveCount(0);
    await expect(page.getByText(/pay invoice/i)).toHaveCount(0);
  });

  test('navigates every portal workspace with keyboard-visible focus', async ({ page }) => {
    await login(page);
    for (const name of ['Portfolio', 'Transactions', 'Requests', 'Documents', 'Referrals', 'Notifications', 'Account']) {
      await page.getByRole('link', { name: new RegExp(name, 'i') }).click();
      await expect(page.locator('.portal-view.is-active')).toBeVisible();
    }
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toBeVisible();
  });

  test('notification controls and document upload workflow render on desktop and mobile', async ({ page }) => {
    await login(page);
    await page.getByRole('link', { name: /notifications/i }).click();
    await expect(page.getByRole('button', { name: /mark all read/i })).toBeVisible();
    await page.getByRole('link', { name: /documents/i }).click();
    await expect(page.getByRole('button', { name: /upload document/i })).toBeVisible();
  });
});
