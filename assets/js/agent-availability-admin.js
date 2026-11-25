(function agentAvailabilityAdmin() {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const format = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString('en-US', { timeZone: 'America/Phoenix', dateStyle: 'medium', timeStyle: 'short' }); };
  const vendorRows = payload => Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.vendors) ? payload.vendors : Array.isArray(payload) ? payload : [];

  async function load() {
    const status = $('agentAvailabilityStatus'); if (!status) return;
    status.textContent = 'Loading availability…';
    try {
      const [slots, requests, vendors, connections, metrics, retention] = await Promise.all([window.APIService.getAgentAdminAvailability({ limit: 100 }), window.APIService.getAgentAdminAvailabilityRequests({ limit: 100, status: 'requested' }), window.APIService.getVendors(), window.APIService.getAgentAdminCalendarConnections(), window.APIService.getAgentAdminMetrics(), window.APIService.getAgentAdminRetentionReport()]);
      $('agentAvailabilityVendor').innerHTML = '<option value="">Select vendor</option>' + vendorRows(vendors).map(vendor => `<option value="${esc(vendor.id || vendor._id)}">${esc(vendor.name || vendor.legalBusinessName || vendor.companyName || 'Vendor')}</option>`).join('');
      $('agentCalendarVendor').innerHTML = $('agentAvailabilityVendor').innerHTML;
      $('agentAvailabilityList').innerHTML = slots.data?.length ? slots.data.map(slot => `<article class="agent-availability-row"><strong>${esc(slot.vendorName || 'Vendor')} · ${esc(slot.serviceCategory)}</strong><span>${esc(format(slot.startsAt))}–${esc(format(slot.endsAt))}</span><small>ZIP ${esc((slot.postalCodes || []).join(', '))} · ${esc(slot.status)}</small><footer>${slot.status === 'confirmed_available' ? `<button class="btn-link" type="button" data-withdraw-slot="${esc(slot.id)}">Withdraw</button>` : ''}</footer></article>`).join('') : '<p>No availability published.</p>';
      $('agentAvailabilityRequestList').innerHTML = requests.data?.length ? requests.data.map(item => `<article class="agent-availability-row"><strong>${esc(item.agent?.name || item.agent?.email || 'Agent')}</strong><span>${esc(item.slot?.serviceCategory || 'Service')} · ${esc(format(item.slot?.startsAt))}</span><small>Expires ${esc(format(item.expiresAt))}</small><footer><button class="btn-primary" type="button" data-decide-request="${esc(item.id)}" data-decision="confirmed">Confirm</button><button class="btn-secondary" type="button" data-decide-request="${esc(item.id)}" data-decision="declined">Decline</button></footer></article>`).join('') : '<p>No pending scheduling requests.</p>';
      $('agentCalendarConnectionList').innerHTML = connections.data?.length ? connections.data.map(item => `<article class="agent-availability-row"><strong>${esc(item.vendorName || 'Vendor')} · ${esc(item.provider)}</strong><span>${esc(item.externalCalendarId || 'Manual calendar')}</span><small>${esc(item.status)} · ${item.lastSyncedAt ? `Synced ${esc(format(item.lastSyncedAt))}` : 'Not synced'}${item.lastError ? ` · ${esc(item.lastError)}` : ''}</small><footer>${item.provider !== 'manual' ? `<button class="btn-secondary" type="button" data-sync-calendar="${esc(item.id)}">Sync now</button>` : ''}</footer></article>`).join('') : '<p>No external calendar connections.</p>';
      const errors = (metrics.counters || []).filter(item => /error/i.test(item.key)).reduce((sum, item) => sum + Number(item.value || 0), 0); const candidates = Object.values(retention.candidates || {}).reduce((sum, value) => sum + Number(value || 0), 0);
      $('agentOperationsHealth').innerHTML = `<article><span>API/worker errors</span><strong>${errors}</strong></article><article><span>Calendar errors</span><strong>${connections.data?.filter(item => item.status === 'error').length || 0}</strong></article><article><span>Pending schedule requests</span><strong>${requests.data?.length || 0}</strong></article><article><span>Retention review candidates</span><strong>${candidates}</strong></article>`;
      status.textContent = `${slots.data?.length || 0} windows · ${requests.data?.length || 0} pending requests`;
    } catch (error) { status.textContent = error.message || 'Availability could not be loaded.'; }
  }

  async function submit(event) {
    event.preventDefault(); const button = event.submitter; button.disabled = true;
    try { const asArizona = value => new Date(`${value}:00-07:00`).toISOString(); await window.APIService.createAgentAdminAvailability({ vendorId: $('agentAvailabilityVendor').value, serviceCategory: $('agentAvailabilityService').value, postalCodes: $('agentAvailabilityZips').value.split(',').map(value => value.trim()).filter(Boolean), startsAt: asArizona($('agentAvailabilityStarts').value), endsAt: asArizona($('agentAvailabilityEnds').value) }); event.target.reset(); window.showToast?.('Confirmed availability published.', 'success'); await load(); }
    catch (error) { window.showToast?.(error.message || 'Availability could not be published.', 'error'); }
    finally { button.disabled = false; }
  }

  function bind() {
    $('agentAvailabilityForm')?.addEventListener('submit', submit); $('agentAvailabilityRefresh')?.addEventListener('click', load);
    $('agentAvailabilityList')?.addEventListener('click', async event => { const button = event.target.closest('[data-withdraw-slot]'); if (!button) return; button.disabled = true; try { await window.APIService.withdrawAgentAdminAvailability(button.dataset.withdrawSlot); await load(); } catch (error) { window.showToast?.(error.message, 'error'); button.disabled = false; } });
    $('agentAvailabilityRequestList')?.addEventListener('click', async event => { const button = event.target.closest('[data-decide-request]'); if (!button) return; const reason = button.dataset.decision === 'declined' ? window.prompt('Reason for declining this window') || '' : ''; button.disabled = true; try { await window.APIService.decideAgentAdminAvailabilityRequest(button.dataset.decideRequest, button.dataset.decision, reason); await load(); } catch (error) { window.showToast?.(error.message, 'error'); button.disabled = false; } });
    $('agentCalendarConnectionForm')?.addEventListener('submit', async event => { event.preventDefault(); const button = event.submitter; button.disabled = true; try { await window.APIService.createAgentAdminCalendarConnection({ vendorId: $('agentCalendarVendor').value, provider: $('agentCalendarProvider').value, externalCalendarId: $('agentCalendarId').value, credentialKey: $('agentCalendarCredential').value }); event.target.reset(); await load(); } catch (error) { window.showToast?.(error.message, 'error'); } finally { button.disabled = false; } });
    $('agentCalendarConnectionList')?.addEventListener('click', async event => { const button = event.target.closest('[data-sync-calendar]'); if (!button) return; button.disabled = true; try { await window.APIService.syncAgentAdminCalendarConnection(button.dataset.syncCalendar); await load(); } catch (error) { window.showToast?.(error.message, 'error'); button.disabled = false; } });
  }
  document.addEventListener('DOMContentLoaded', bind); window.loadAgentAvailabilityAdmin = load;
  window.addEventListener('hashchange', () => { if (location.hash === '#agents') load(); });
})();
