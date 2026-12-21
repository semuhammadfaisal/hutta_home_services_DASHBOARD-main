const { test, expect } = require('@playwright/test');

test.use({ video: 'off' });
test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/(fonts\.(googleapis|gstatic)\.com|cdnjs\.cloudflare\.com)\//, route => route.fulfill({ contentType: 'text/css', body: '' }));
});

test('legacy CRM signup link supports retry and only one pending request', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let calls = 0;
  await page.route('**/api/auth/signup', async route => {
    expect(route.request().postDataJSON().requestedPortal).toBe('residential');
    if (++calls === 1) return route.fulfill({ status: 400, json: { message: 'Please retry' } });
    await route.fulfill({ status: 202, json: {} });
  });
  await page.goto('/pages/signup.html?portal=crm');
  await page.locator('#fullName').fill('Test Customer');
  await page.locator('#email').fill('test@example.com');
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.locator('#signupBtn').click();
  await expect(page.locator('#errorText')).toHaveText('Please retry');
  await page.locator('#signupForm').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await expect(page.locator('#signupTitle')).toHaveText('Check your email');
  expect(calls).toBe(2);
  expect(errors).toEqual([]);
});

for (const portal of ['residential', 'commercial', 'real_estate_agent', 'vendor']) {
test(`${portal} activation opens the portal immediately`, async ({ page }) => {
  const destination = `/pages/${portal === 'real_estate_agent' ? 'agent' : portal}-portal.html`;
  const errors = collectConsoleErrors(page);
  await page.route('**/api/auth/activation/preview', route => route.fulfill({ json: { email: 't***@example.com', requestedPortal: portal } }));
  await page.route('**/api/auth/activation/complete', route => {
    expect(route.request().postDataJSON()).toEqual({ token: 'test-link', password: 'example test phrase' });
    return route.fulfill({ status: 201, json: { destination } });
  });
  await page.route('**' + destination, route => route.fulfill({ contentType: 'text/html', body: '<h1>Portal home</h1>' }));
  await page.goto('/pages/activate-account.html?token=test-link');
  await page.locator('#password').fill('example test phrase');
  await page.locator('#confirmPassword').fill('example test phrase');
  await page.locator('#activationBtn').click();
  await expect(page.getByRole('heading', { name: 'Portal home' })).toBeVisible();
  expect(errors).toEqual([]);
});
}

function collectConsoleErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return errors;
}

test('residential signup submits without removed password fields', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  let requestBody;
  await page.route('**/api/auth/signup', async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ message: 'Verification queued' }) });
  });
  await page.goto('/pages/signup.html?portal=residential');
  await page.getByLabel('Full name').fill('Test Customer');
  await page.getByLabel('Email address').fill('CUSTOMER@example.com');
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.getByRole('button', { name: 'Request account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  expect(requestBody).toEqual({ name: 'Test Customer', email: 'customer@example.com', requestedRole: 'residential', requestedPortal: 'residential' });
  expect(errors).toEqual([]);
});

test('vendor signup submits activation request and names the workspace', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.route('**/api/auth/vendor-signup', route => route.fulfill({ status: 202, contentType: 'application/json', body: '{}' }));
  await page.goto('/pages/signup.html?portal=vendor');
  await page.getByLabel('Full name').fill('Vendor Owner');
  await page.getByLabel('Email address').fill('vendor@example.com');
  await page.getByLabel('Company name *').fill('Reliable Repairs');
  await page.getByLabel('Contact phone *').fill('602-555-0100');
  await page.getByLabel('Entity type *').selectOption({ label: 'LLC' });
  await page.getByLabel('Trade classifications *').fill('HVAC, Plumbing');
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.getByRole('button', { name: 'Create vendor account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByText('You requested: Vendor Portal')).toBeVisible();
  expect(errors).toEqual([]);
});

test('CRM password login opens the dashboard directly', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.route('**/api/auth/login', route => route.fulfill({ json: {
    user: { role: 'admin' }, csrfToken: 'test', destination: '/pages/admin-dashboard.html'
  } }));
  await page.route('**/pages/admin-dashboard.html', route => route.fulfill({ contentType: 'text/html', body: '<h1>Dashboard</h1>' }));
  await page.goto('/pages/login.html?portal=crm');
  await page.locator('#email').fill('staff@example.com');
  await page.locator('#password').fill('sample login phrase');
  await page.locator('#loginBtn').click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('CRM login keeps staff signup invitation-only', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/pages/login.html?portal=crm');
  await expect(page.locator('.auth-card__footer')).toBeHidden();
  expect(errors).toEqual([]);
});

test('activation page is public and renders invalid-link state without a token', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const response = await page.goto('/pages/activate-account.html');
  expect(response.status()).toBe(200);
  await expect(page.getByRole('heading', { name: /activation link can.t be used/i })).toBeVisible();
  expect(errors).toEqual([]);
});
