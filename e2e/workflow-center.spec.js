const { test, expect } = require('@playwright/test');

const staffEmail = process.env.E2E_STAFF_EMAIL;
const staffPassword = process.env.E2E_STAFF_PASSWORD;
const disposableRequestId = process.env.E2E_WORKFLOW_REQUEST_ID;

async function login(page) {
  await page.goto('/pages/login.html');
  await page.locator('input[type="email"]').fill(staffEmail);
  await page.locator('input[type="password"]').fill(staffPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/admin-dashboard\.html/);
}

test.describe('Workflow Center production journey', () => {
  test.skip(!staffEmail || !staffPassword, 'Set E2E_STAFF_EMAIL and E2E_STAFF_PASSWORD for a staging staff account.');

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/pages/admin-dashboard.html#workflow-center/overview');
    await expect(page.getByRole('heading', { name: 'Workflow Center', exact: true })).toBeVisible();
  });

  test('loads the overview and navigates all six stage queues', async ({ page }) => {
    await expect(page.locator('.workflow-kpi-card')).toHaveCount(3);
    const stageTabs = page.locator('.workflow-tabs [data-workflow-view^="stage-"]');
    await expect(stageTabs).toHaveCount(6);
    for (let stage = 1; stage <= 6; stage += 1) {
      await page.locator(`[data-workflow-view="stage-${stage}"]`).first().click();
      await expect(page).toHaveURL(new RegExp(`#workflow-center/stage-${stage}$`));
      await expect(page.locator(`[data-stage-filter="${stage}"]`)).toBeVisible();
    }
  });

  test('opens overview work directly in its canonical stage', async ({ page }) => {
    const card = page.locator('[data-workflow-order][data-workflow-stage]').first();
    test.skip(await card.count() === 0, 'Staging has no active Workflow Center orders.');
    const stage = await card.getAttribute('data-workflow-stage');
    await card.click();
    await expect(page).toHaveURL(new RegExp(`#workflow-center/stage-${stage}/order/`));
    await expect(page.locator('.workflow-workspace-frame')).toBeVisible();
  });

  test('supports refresh, filters, and keyboard-visible controls', async ({ page }) => {
    const refresh = page.locator('[data-workflow-refresh]').first();
    await refresh.click();
    await expect(page.getByRole('heading', { name: 'Workflow Center', exact: true })).toBeVisible();
    await page.locator('[data-workflow-view="stage-1"]').first().click();
    const search = page.locator('[data-stage-filter="1"] [data-filter="search"]');
    await search.fill('no-matching-workflow-record');
    await expect(search).toHaveValue('no-matching-workflow-record');
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toBeVisible();
  });

  test('accepts a disposable service request exactly once', async ({ page }) => {
    test.skip(!disposableRequestId, 'Set E2E_WORKFLOW_REQUEST_ID to a disposable staging service request.');
    await page.goto('/pages/admin-dashboard.html#service-requests/overview');
    const accept = page.locator(`[data-service-accept="${disposableRequestId}"]`);
    await expect(accept).toBeVisible();
    await accept.click();
    await page.locator('[data-dialog-confirm]').click();
    await expect(page.getByText('Request accepted into Workflow Center.')).toBeVisible();
    await page.reload();
    await expect(page.locator(`[data-service-accept="${disposableRequestId}"]`)).toHaveCount(0);
  });
});
