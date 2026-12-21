document.addEventListener('DOMContentLoaded', async () => {
  const token = new URLSearchParams(location.search).get('token')?.trim();
  const card = document.getElementById('activationCard');
  const invalid = document.getElementById('invalidCard');
  const form = document.getElementById('activationForm');
  const button = document.getElementById('activationBtn');
  const error = document.getElementById('activationError');
  const showError = message => { document.getElementById('activationErrorText').textContent = message; error.hidden = false; };
  if (!token) { invalid.hidden = false; return; }
  try {
    const preview = await window.APIService.previewActivation(token);
    document.getElementById('activationSummary').textContent = `Activate ${preview.email} for the ${String(preview.requestedPortal).replaceAll('_', ' ')} portal.`;
    card.hidden = false;
  } catch (_error) { invalid.hidden = false; return; }

  document.querySelectorAll('[data-toggle]').forEach(toggle => toggle.addEventListener('click', () => {
    const input = document.getElementById(toggle.dataset.toggle); const visible = input.type === 'password'; input.type = visible ? 'text' : 'password'; toggle.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} password`);
  }));
  form.addEventListener('submit', async event => {
    event.preventDefault(); error.hidden = true;
    const password = document.getElementById('password').value; const confirmation = document.getElementById('confirmPassword').value;
    if (password.length < 12 || password.length > 128) return showError('Use between 12 and 128 characters.');
    if (password !== confirmation) return showError('The passwords do not match.');
    button.disabled = true; form.setAttribute('aria-busy', 'true');
    try {
      const response = await window.APIService.completeActivation(token, password);
      history.replaceState(null, '', location.pathname);
      if (response.status === 'pending_review') { card.hidden = true; document.getElementById('pendingCard').hidden = false; return; }
      const destination = typeof response.destination === 'string' && response.destination.startsWith('/') && !response.destination.startsWith('//') ? response.destination : '/pages/login.html';
      location.replace(destination);
    } catch (activationError) {
      if (/expired|already used|invalid/i.test(activationError.message || '')) { card.hidden = true; invalid.hidden = false; }
      else showError(activationError.message || 'Account activation failed.');
    } finally { button.disabled = false; form.setAttribute('aria-busy', 'false'); }
  });
});
