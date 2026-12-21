const { test, expect } = require('@playwright/test');

test.use({ video: 'off' });
test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/(fonts\.(googleapis|gstatic)\.com|cdnjs\.cloudflare\.com)\//, route => route.fulfill({ contentType: 'text/css', body: '' }));
});

async function enterPassword(page) {
  await page.locator('#password').fill('example test phrase');
  await page.locator('#confirmPassword').fill('example test phrase');
}

test('legacy CRM signup link supports retry and only one pending request', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let calls = 0;
  await page.route('**/api/auth/signup', async route => {
    expect(route.request().postDataJSON().requestedPortal).toBe('residential');
    if (++calls === 1) return route.fulfill({ status: 400, json: { message: 'Please retry' } });
    await route.fulfill({ status: 201, json: { destination: '/pages/residential-portal.html' } });
  });
  await page.route('**/pages/residential-portal.html', route => route.fulfill({ body: 'Home' }));
  await page.goto('/pages/signup.html?portal=crm');
  await page.locator('#fullName').fill('Test Customer');
  await page.locator('#email').fill('test@example.com');
  await enterPassword(page);
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.locator('#signupBtn').click();
  await expect(page.locator('#errorText')).toHaveText('Please retry');
  await page.locator('#signupForm').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await expect(page).toHaveURL(/residential-portal\.html$/);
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

for (const portal of ['residential', 'commercial', 'real_estate_agent']) {
test(`${portal} signup opens the portal without email activation`, async ({ page }) => {
  const destination = `/pages/${portal === 'real_estate_agent' ? 'agent' : portal}-portal.html`;
  await page.route('**' + destination, route => route.fulfill({ body: 'Home' }));
  const errors = collectConsoleErrors(page);
  let requestBody;
  await page.route('**/api/auth/signup', async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { destination } });
  });
  await page.goto('/pages/signup.html?portal=' + portal);
  await page.getByLabel('Full name').fill('Test Customer');
  await page.getByLabel('Email address').fill('CUSTOMER@example.com');
  await enterPassword(page);
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(url => url.pathname === destination);
  expect(requestBody).toEqual({ name: 'Test Customer', email: 'customer@example.com', requestedRole: portal, requestedPortal: portal, password: 'example test phrase' });
  expect(errors).toEqual([]);
});

}

test('vendor signup opens the workspace', async ({ page }) => {
  const destination = '/pages/vendor-portal.html';
  await page.route('**' + destination, route => route.fulfill({ body: 'Home' }));
  const errors = collectConsoleErrors(page);
  await page.route('**/api/auth/vendor-signup', route => route.fulfill({ status: 201, json: { destination } }));
  await page.goto('/pages/signup.html?portal=vendor');
  await page.getByLabel('Full name').fill('Vendor Owner');
  await page.getByLabel('Email address').fill('vendor@example.com');
  await page.getByLabel('Company name *').fill('Reliable Repairs');
  await page.getByLabel('Contact phone *').fill('602-555-0100');
  await page.getByLabel('Entity type *').selectOption({ label: 'LLC' });
  await page.getByLabel('Trade classifications *').fill('HVAC, Plumbing');
  await enterPassword(page);
  await page.locator('#agreeTerms + .check-control__box').click();
  await page.getByRole('button', { name: 'Create vendor account' }).click();
  await expect(page).toHaveURL(url => url.pathname === destination);
  expect(errors).toEqual([]);
});

test('a legacy portal link accepts any authorized role and redirects immediately', async ({ page }) => {
  await page.route('**/api/auth/login', async route => {
    const data = route.request().postDataJSON();
    expect(data.requestedPortal).toBeUndefined();
    expect(data.rememberMe).toBe(true);
    await route.fulfill({ json: { user: { role: 'commercial' }, csrfToken: 'test', destination: '/pages/commercial-portal.html' } });
  });
  await page.route('**/pages/commercial-portal.html', route => route.fulfill({ contentType: 'text/html', body: '<h1>Workspace</h1>' }));
  await page.goto('/pages/login.html?portal=residential');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#errorText')).toContainText('email');
  await page.locator('#email').fill('commercial@example.com');
  await page.locator('#password').fill('sample login phrase');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.locator('#password')).toHaveAttribute('type', 'text');
  await page.locator('#rememberMe + span').click();
  await page.locator('#password').press('Enter');
  await expect(page.getByRole('heading', { name: 'Workspace' })).toBeVisible();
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

test('login always links to external signup and ignores old portal preferences', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/pages/login.html?portal=crm');
  await expect(page.locator('#portalType')).toHaveCount(0);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.locator('#signupPortal option[value="crm"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('activation page is public and renders invalid-link state without a token', async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const response = await page.goto('/pages/activate-account.html');
  expect(response.status()).toBe(200);
  await expect(page.getByRole('heading', { name: /activation link can.t be used/i })).toBeVisible();
  expect(errors).toEqual([]);
});
