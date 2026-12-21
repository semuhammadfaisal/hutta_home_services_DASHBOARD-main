(function agentPortalApp() {
  'use strict';

  const ROUTES = new Set(['overview', 'portfolio', 'transactions', 'requests', 'documents', 'referrals', 'notifications', 'account']);
  const TITLES = { overview: 'Overview', portfolio: 'Portfolio', transactions: 'Transactions', 'transaction-detail': 'Transaction', requests: 'Requests', documents: 'Documents', referrals: 'Referrals', notifications: 'Notifications', account: 'Account' };
  const state = { profile: null, overview: null, portfolio: [], portfolioSummary: {}, portfolioFilter: 'all', portfolioSort: 'close', archivedTransactions: [], historyCursor: null, orders: [], orderCursor: null, requestFilter: 'all', packages: {}, messages: [], selectedMessageOrder: '', activity: [], referrals: [], referralTotals: {}, referralRewards: [], referralCode: '', notifications: [], notificationCursor: null, notificationFilter: 'all', notificationPreferences: null, invitations: [], invitationCursor: null, invitationProperties: [], unreadCount: 0, route: 'overview', query: '', overviewRange: '7', transactionFilter: 'all', invitationFilter: 'all', workspace: null, workspaceTransactionId: '', pendingRepairItemId: '', guidanceSlotId: '', extractionReview: null };
  let overviewTimer = null;
  let overviewRequest = 0;
  const element = {};
  let toastTimer;
  let guidanceRequest = 0;
  let portalEvents = null;
  let lastEventRefresh = 0;

  const byId = id => document.getElementById(id);
  const list = payload => Array.isArray(payload?.data) ? payload.data : [];
  const key = value => String(value || '');
  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
  const statusName = value => String(value || 'Pending').replace(/[_-]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
  const normalize = value => String(value || '').toLowerCase().replace(/[_\s]+/g, '-');
  const date = value => { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? 'Date pending' : parsed.toLocaleDateString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric', year: 'numeric' }); };
  const dateTime = value => { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? 'Schedule pending' : parsed.toLocaleString('en-US', { timeZone: 'America/Phoenix', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const relative = value => { const parsed = new Date(value); if (Number.isNaN(parsed.getTime())) return ''; const days = Math.round((parsed - Date.now()) / 86400000); if (Math.abs(days) >= 1) return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(days, 'day'); const hours = Math.round((parsed - Date.now()) / 3600000); return new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(hours, 'hour'); };
  const address = property => [property?.address?.line1, property?.address?.line2, property?.address?.city, property?.address?.state, property?.address?.postalCode].filter(Boolean).join(', ') || 'Address unavailable';
  const searchText = value => JSON.stringify(value || {}).toLowerCase();
  const matchesSearch = value => !state.query || searchText(value).includes(state.query);
  const transactionForProperty = propertyId => state.portfolio.find(transaction => key(transaction.property?.id) === key(propertyId));
  const ordersFor = transaction => state.orders.filter(order => key(order.transactionId) === key(transaction?.id));
  const completed = order => /completed|invoiced|paid|closed/.test(`${normalize(order.status)} ${normalize(order.workflowStatus)}`);
  const cancelled = order => /cancel|void|lost/.test(`${normalize(order.status)} ${normalize(order.workflowStatus)}`);
  const openOrders = transaction => ordersFor(transaction).filter(order => !completed(order) && !cancelled(order));
  const readiness = transaction => { const orders = ordersFor(transaction).filter(order => !cancelled(order)); if (!orders.length) return 100; return Math.round((orders.filter(completed).length / orders.length) * 100); };
  const isRisk = transaction => openOrders(transaction).some(order => ['critical', 'high'].includes(order.deadlineRisk?.level));
  const initials = name => String(name || 'Agent').split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase();
  const newKey = () => window.crypto?.randomUUID ? window.crypto.randomUUID() : `agent-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

  function empty(message, detail = '') { return `<div class="empty-state"><strong>${escapeHtml(message)}</strong>${detail ? `<p>${escapeHtml(detail)}</p>` : ''}</div>`; }
  function pill(value, extra = '') { return `<span class="status-pill ${escapeHtml(extra)}">${escapeHtml(statusName(value))}</span>`; }
  function showToast(message) { clearTimeout(toastTimer); element.toast.textContent = message; element.toast.hidden = false; toastTimer = setTimeout(() => { element.toast.hidden = true; }, 4200); }
  function setBusy(button, busy, busyLabel = 'Working…') { if (!button) return; if (busy && !button.dataset.label) button.dataset.label = button.textContent; button.disabled = busy; button.setAttribute('aria-busy', String(busy)); button.textContent = busy ? busyLabel : (button.dataset.label || button.textContent); if (!busy) delete button.dataset.label; }
  function setOffline(offline) { element.offlineBanner.hidden = !offline; }

  function metric(label, value, detail, tone = '', route = '') { return `<button type="button" class="metric-card ${tone}" ${route ? `data-metric-route="${escapeHtml(route)}"` : ''}><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><p>${escapeHtml(detail)}</p></button>`; }
  function overviewActionAttributes(action = {}) {
    return `data-overview-kind="${escapeHtml(action.kind || 'route')}" data-overview-route="${escapeHtml(action.route || '')}" data-overview-transaction="${escapeHtml(action.transactionId || '')}" data-overview-order="${escapeHtml(action.orderId || '')}" data-overview-request="${escapeHtml(action.requestId || '')}"`;
  }
  function overviewActionButton(action = {}, className = 'text-button') { return `<button class="${className}" type="button" ${overviewActionAttributes(action)}>${escapeHtml(action.label || 'Open')}</button>`; }
  function overviewWidgetPreferences() { if (state.notificationPreferences?.dashboardWidgets) return { ...state.notificationPreferences.dashboardWidgets }; try { return JSON.parse(localStorage.getItem('smplfix-agent-overview-widgets') || '{}') || {}; } catch { return {}; } }
  function applyOverviewWidgetPreferences() {
    const preferences = overviewWidgetPreferences();
    document.querySelectorAll('[data-overview-widget-section]').forEach(section => { section.hidden = preferences[section.dataset.overviewWidgetSection] === false; });
    document.querySelectorAll('[data-overview-widget-toggle]').forEach(toggle => { toggle.checked = preferences[toggle.dataset.overviewWidgetToggle] !== false; });
  }
  function renderOverview() {
    const overview = state.overview || { summary: {}, actionItems: [], closings: [], appointments: [], deadlines: [], openWorkItems: [], activity: [] };
    const summary = overview.summary || {};
    const rangeDays = Math.max(1, Number(state.overviewRange || 7)); const rangeEnd = Date.now() + rangeDays * 86400000;
    const withinRange = value => { const time = new Date(value).getTime(); return Number.isFinite(time) && time <= rangeEnd; };
    const closings = (overview.closings || []).filter(item => Number(item.daysUntilClose) >= 0 && Number(item.daysUntilClose) <= rangeDays && matchesSearch(item));
    const setup = overview.setupProgress || { completed: 0, total: 0, complete: true, steps: [] };
    element.overviewStarter.hidden = Number(summary.activeTransactions || 0) > 0;
    element.overviewSetup.hidden = setup.complete === true || !setup.total;
    element.overviewSetupSummary.textContent = `${Number(setup.completed || 0)} of ${Number(setup.total || 0)} steps complete.`;
    element.overviewSetupSteps.innerHTML = (setup.steps || []).map(step => `<article class="setup-step ${step.complete ? 'is-complete' : ''}"><span class="setup-check" aria-hidden="true">${step.complete ? '✓' : '○'}</span><strong>${escapeHtml(step.label)}</strong>${step.complete ? '<small>Complete</small>' : overviewActionButton(step.action || {}, 'text-button')}</article>`).join('');
    element.overviewQuickActions.innerHTML = (overview.quickActions || []).map(action => `<button class="quick-action" type="button" ${overviewActionAttributes(action)} ${action.enabled === false ? 'disabled' : ''}><strong>${escapeHtml(action.label)}</strong><small>${escapeHtml(action.description || '')}</small></button>`).join('');
    const priorities = (overview.actionItems || overview.priorities || []).filter(item => matchesSearch(item) && (!item.deadline || withinRange(item.deadline)));
    element.overviewMetrics.innerHTML = [
      metric('Active transactions', summary.activeTransactions || 0, 'Authorized properties', '', 'transactions'),
      metric('Actions due', priorities.length, priorities.length ? 'Review the action center' : 'Nothing needs attention', priorities.length ? 'is-warning' : 'is-success', 'overview'),
      metric(rangeDays === 1 ? 'Closing today' : `Closing in ${rangeDays} days`, closings.length, closings.length ? 'Closing window' : 'No closings in this window', closings.length ? 'is-warning' : 'is-success', 'transactions'),
      metric('Unread updates', summary.unreadUpdates || 0, summary.unreadUpdates ? 'Messages and notifications' : 'You are caught up', summary.unreadUpdates ? 'is-warning' : 'is-success', 'notifications')
    ].join('');
    element.priorityList.innerHTML = priorities.length ? priorities.slice(0, 8).map(item => `<article class="list-row priority-row"><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.context || '')}</small><small>${escapeHtml(item.reason || '')}${item.deadline ? ` · Due ${escapeHtml(date(item.deadline))}` : ''}</small></span><span class="row-actions">${pill(item.severity || 'watch', ['critical', 'high'].includes(item.severity) ? 'risk' : item.severity === 'info' ? '' : 'pending')}${overviewActionButton({ ...(item.action || {}), transactionId: item.transactionId, orderId: item.orderId })}</span></article>`).join('') : empty('You’re caught up', 'No setup, document, scheduling, or transaction actions need attention.');
    element.closingSoonList.innerHTML = closings.length ? closings.slice(0, 6).map(transaction => { const readiness = Math.max(0, Math.min(100, Number(transaction.readiness?.percent || 0))); return `<article class="list-row closing-row"><span><strong>${escapeHtml(transaction.label)}</strong><small>${escapeHtml(transaction.client?.displayName || 'Client')} · ${escapeHtml(address(transaction.property))}</small><span class="overview-readiness"><span style="width:${readiness}%"></span></span><small>${escapeHtml(transaction.readiness?.label || 'Readiness unavailable')} · ${Number(transaction.openItemCount || 0)} open</small></span><span class="row-meta"><strong>${Math.max(0, Number(transaction.daysUntilClose || 0))}</strong><small>days to close</small><button class="text-button" type="button" data-transaction-id="${escapeHtml(transaction.id)}">Open</button></span></article>`; }).join('') : empty('No active closings', 'Invite a homeowner to begin tracking closing readiness.');
    const appointments = (overview.appointments || []).filter(item => matchesSearch(item) && withinRange(item.startsAt));
    const deadlines = (overview.deadlines || []).filter(item => matchesSearch(item) && withinRange(item.dueAt));
    element.appointmentList.innerHTML = appointments.length || deadlines.length ? appointments.slice(0, 4).map(item => `<article class="list-row"><span><strong>${escapeHtml(item.service || 'Service visit')}</strong><small>${escapeHtml(item.transaction?.label || 'Authorized property')}</small></span><span class="row-meta"><strong>${escapeHtml(dateTime(item.startsAt))}</strong><span class="row-actions"><button class="text-button" type="button" data-calendar-title="${escapeHtml(item.service || 'Service visit')}" data-calendar-start="${escapeHtml(item.startsAt)}" data-calendar-end="${escapeHtml(item.endsAt || item.startsAt)}">Add to calendar</button><button class="text-button" type="button" data-overview-kind="message" data-overview-order="${escapeHtml(item.orderId)}">Open</button></span></span></article>`).join('') + deadlines.slice(0, Math.max(0, 5 - appointments.length)).map(item => `<article class="list-row deadline-row"><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.label || 'Deadline')}</small></span><span class="row-meta"><strong>${escapeHtml(date(item.dueAt))}</strong>${overviewActionButton({ ...(item.action || {}), transactionId: item.transactionId })}</span></article>`).join('') : empty('No appointments or deadlines', 'Confirmed visits and closing dates will appear here.');
    const openItems = (overview.openWorkItems || []).filter(matchesSearch);
    element.openItemsList.innerHTML = openItems.length ? openItems.slice(0, 6).map(order => `<article class="list-row"><span><strong>${escapeHtml(order.service || 'Service request')}</strong><small>${escapeHtml(order.transaction?.label || order.requestReference || 'Transaction')}</small><small>${escapeHtml(order.deadlineRisk?.reason || '')}</small></span><span class="row-actions">${pill(order.workflowStatus || order.status, /pending|received|new/.test(normalize(order.workflowStatus || order.status)) ? 'pending' : '')}<button class="text-button" type="button" data-overview-kind="message" data-overview-order="${escapeHtml(order.id)}">Open</button></span></article>`).join('') : empty('No open work items');
    const activity = overview.activity || [];
    element.activityList.innerHTML = activity.length ? activity.slice(0, 6).map(item => `<div class="timeline-item"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.summary || '')}</p><time datetime="${escapeHtml(item.occurredAt)}">${escapeHtml(relative(item.occurredAt))}</time></div>`).join('') : empty('No recent activity');
    element.overviewReferralSnapshot.innerHTML = `<div class="referral-snapshot"><span><strong>${Number(state.referralTotals.leads || 0)}</strong><small>Leads</small></span><span><strong>${Number(state.referralTotals.convertedClients || 0)}</strong><small>Clients</small></span><span><strong>${Number(state.referralTotals.approvedRewardUnits || 0)}</strong><small>Rewards</small></span></div><button class="secondary-button compact" type="button" data-overview-kind="copy_referral" ${state.referralCode || state.profile?.referralCode ? '' : 'disabled'}>Copy ${escapeHtml(state.referralCode || state.profile?.referralCode || 'referral code')}</button>`;
    element.overviewUpdated.textContent = overview.generatedAt ? `Updated ${relative(overview.generatedAt)}` : '';
    if (element.overviewUploadInspection) { element.overviewUploadInspection.disabled = state.portfolio.length === 0; element.overviewUploadInspection.title = state.portfolio.length ? '' : 'Connect a homeowner and property before uploading an inspection'; }
    applyOverviewWidgetPreferences();
  }

  async function refreshOverview({ manual = false } = {}) {
    const request = ++overviewRequest;
    if (manual) setBusy(element.overviewRefresh, true, 'Refreshing…');
    try {
      const [overviewResult, notificationResult] = await Promise.allSettled([window.APIService.getAgentOverview(), window.APIService.getAgentNotifications()]);
      if (overviewResult.status === 'rejected') throw overviewResult.reason;
      const payload = overviewResult.value;
      if (request !== overviewRequest) return;
      state.overview = payload; state.unreadCount = Number(payload.unreadNotificationCount ?? state.unreadCount ?? 0);
      if (notificationResult.status === 'fulfilled') { state.notifications = list(notificationResult.value); state.notificationCursor = notificationResult.value.nextCursor || null; }
      element.overviewStale.hidden = true; renderOverview(); renderNotifications();
      scheduleOverviewRefresh();
    } catch (error) {
      if (request !== overviewRequest) return;
      if (state.overview) element.overviewStale.hidden = false;
      else throw error;
    } finally { if (manual) setBusy(element.overviewRefresh, false); }
  }

  function scheduleOverviewRefresh() {
    clearTimeout(overviewTimer);
    if (document.hidden) return;
    overviewTimer = setTimeout(() => refreshOverview().catch(() => {}), Math.max(15, Number(state.overview?.refreshAfterSeconds || 60)) * 1000);
  }

  function connectPortalEvents() {
    if (!window.EventSource || portalEvents) return;
    portalEvents = new EventSource('/api/agent/events');
    portalEvents.addEventListener('portal-update', () => { if (Date.now() - lastEventRefresh < 3000) return; lastEventRefresh = Date.now(); refreshOverview().catch(() => {}); });
    portalEvents.addEventListener('portal-sync', event => { if (Date.now() - lastEventRefresh < 1200) return; lastEventRefresh = Date.now(); let update = {}; try { update = JSON.parse(event.data || '{}'); } catch {} const activeWorkspace = state.workspaceTransactionId && key(update.transactionId) === key(state.workspaceTransactionId); if (activeWorkspace) showTransaction(state.workspaceTransactionId).catch(() => {}); else loadPortal({ preserveRoute: true }).catch(() => {}); });
    portalEvents.onerror = () => { portalEvents?.close(); portalEvents = null; setTimeout(() => { if (navigator.onLine && !document.hidden) connectPortalEvents(); }, 15000); };
  }

  function renderPortfolio() {
    const summary = state.portfolioSummary || {};
    element.portfolioMetrics.innerHTML = [
      metric('Authorized clients', summary.clients ?? new Set(state.portfolio.map(item => item.client?.id).filter(Boolean)).size, 'Active homeowner relationships', '', 'portfolio'),
      metric('Connected properties', summary.properties ?? state.portfolio.length, 'Protected transaction access', '', 'portfolio'),
      metric('Closing in 7 days', summary.closingWithinSevenDays || 0, 'Near-term closings', summary.closingWithinSevenDays ? 'is-warning' : 'is-success', 'transactions'),
      metric('Needs attention', summary.atRisk || 0, summary.atRisk ? 'High-risk work exists' : 'No high-risk work', summary.atRisk ? 'is-warning' : 'is-success', 'portfolio')
    ].join('');
    const filtered = state.portfolio.filter(transaction => {
      if (!matchesSearch(transaction)) return false;
      const portfolio = transaction.portfolio || {};
      if (state.portfolioFilter === 'closing') return transaction.daysUntilClose >= 0 && transaction.daysUntilClose <= 7;
      if (state.portfolioFilter === 'risk') return Number(portfolio.atRiskItems || 0) > 0;
      if (state.portfolioFilter === 'expiring') return Number(portfolio.accessDaysRemaining) >= 0 && Number(portfolio.accessDaysRemaining) <= 7;
      if (state.portfolioFilter === 'ready') return Number(portfolio.readiness?.percent || 0) === 100;
      return true;
    }).sort((left, right) => {
      if (state.portfolioSort === 'client') return String(left.client?.displayName || '').localeCompare(String(right.client?.displayName || ''));
      if (state.portfolioSort === 'readiness') return Number(right.portfolio?.readiness?.percent || 0) - Number(left.portfolio?.readiness?.percent || 0);
      if (state.portfolioSort === 'updated') return new Date(right.portfolio?.lastUpdatedAt || 0) - new Date(left.portfolio?.lastUpdatedAt || 0);
      return Number(left.daysUntilClose || 0) - Number(right.daysUntilClose || 0);
    });
    const grouped = new Map();
    filtered.forEach(transaction => {
      const client = transaction.client || { id: 'unknown', displayName: 'Client' };
      if (!grouped.has(key(client.id))) grouped.set(key(client.id), { client, items: [] });
      grouped.get(key(client.id)).items.push(transaction);
    });
    element.portfolioResultCount.textContent = `${filtered.length} of ${state.portfolio.length} ${state.portfolio.length === 1 ? 'property' : 'properties'}`;
    element.portfolioList.innerHTML = [...grouped.values()].map(group => `<article class="client-card"><div class="client-card-header"><span class="avatar" aria-hidden="true">${escapeHtml(initials(group.client.displayName))}</span><div><h3>${escapeHtml(group.client.displayName)}</h3><p>${group.items.length} authorized ${group.items.length === 1 ? 'property' : 'properties'}</p></div><span class="status-pill ready">Active access</span></div><div class="property-list">${group.items.map(transaction => { const portfolio = transaction.portfolio || {}; const ready = Math.max(0, Math.min(100, Number(portfolio.readiness?.percent || 0))); const permissions = [['Status', transaction.capabilities?.canViewStatus], ['Requests', transaction.capabilities?.canRequestService], ['Documents', transaction.capabilities?.canViewDocuments], ['Messages', transaction.capabilities?.canMessage]].filter(([, allowed]) => allowed).map(([label]) => `<span>${label}</span>`).join(''); return `<article class="portfolio-property"><div class="portfolio-property-heading"><span><strong>${escapeHtml(transaction.property?.label || transaction.label)}</strong><small>${escapeHtml(address(transaction.property))}</small></span>${pill(Number(portfolio.atRiskItems || 0) ? 'At risk' : ready === 100 ? 'Ready' : 'On track', Number(portfolio.atRiskItems || 0) ? 'risk' : ready === 100 ? 'ready' : '')}</div><div class="portfolio-facts"><span><small>Close date</small><strong>${escapeHtml(date(transaction.closeDate))}</strong></span><span><small>Time remaining</small><strong>${Math.max(0, Number(transaction.daysUntilClose || 0))} days</strong></span><span><small>Open work</small><strong>${Number(portfolio.openWorkItems || 0)}</strong></span><span><small>Access ends</small><strong>${escapeHtml(date(transaction.accessEndsAt))}</strong></span></div><div class="portfolio-readiness"><div><span>Closing readiness</span><strong>${ready}%</strong></div><span class="overview-readiness"><span style="width:${ready}%"></span></span></div>${portfolio.nextAppointment ? `<p class="portfolio-appointment"><strong>Next:</strong> ${escapeHtml(portfolio.nextAppointment.service || 'Service visit')} · ${escapeHtml(dateTime(portfolio.nextAppointment.startsAt))}</p>` : ''}<div class="permission-chips" aria-label="Authorized capabilities">${permissions || '<span>Status only</span>'}</div><div class="portfolio-property-actions"><button class="secondary-button compact" type="button" data-transaction-id="${escapeHtml(transaction.id)}">Open workspace</button><button class="text-button" type="button" data-portfolio-request="${escapeHtml(transaction.id)}" ${transaction.capabilities?.canRequestService ? '' : 'disabled'}>Request service</button><button class="text-button" type="button" data-portfolio-document="${escapeHtml(transaction.id)}" ${transaction.capabilities?.canUploadInspection ? '' : 'disabled'}>Upload document</button></div></article>`; }).join('')}</div></article>`).join('');
    element.portfolioEmpty.hidden = grouped.size > 0;
    element.portfolioExport.disabled = state.portfolio.length === 0;
    renderInvitations();
  }

  function renderInvitations() {
    const items = state.invitations.filter(item => (state.invitationFilter === 'all' || item.status === state.invitationFilter) && matchesSearch(item));
    element.invitationList.innerHTML = items.map(item => { const permissions = Object.entries(item.permissions || {}).filter(([, allowed]) => allowed).map(([name]) => statusName(name)).join(', '); return `<article class="invitation-row"><span><strong>${escapeHtml(item.homeownerName || item.homeownerEmail || 'Homeowner')}</strong><small>${escapeHtml(item.homeownerEmail || '')} · ${escapeHtml(item.transactionLabel || 'Transaction')}</small><small>${escapeHtml(item.property?.label || 'Property')} · closes ${escapeHtml(date(item.closeDate))}</small><small>Authorized: ${escapeHtml(permissions || 'View status')}</small></span><span class="invitation-meta">${pill(item.status, item.status)}<small>${item.status === 'pending' ? `Expires ${escapeHtml(date(item.expiresAt))}` : item.status === 'accepted' ? `Accepted ${escapeHtml(date(item.acceptedAt))}` : item.status === 'revoked' ? `Revoked ${escapeHtml(date(item.revokedAt))}` : ''}</small><small>Delivery: ${escapeHtml(statusName(item.deliveryStatus || 'copy only'))}</small></span><span class="invitation-actions">${item.status === 'pending' ? `<button class="text-button" type="button" data-invitation-resend="${escapeHtml(item.id)}">Resend</button><button class="text-button danger" type="button" data-invitation-revoke="${escapeHtml(item.id)}">Revoke</button>` : item.transactionId ? `<button class="text-button" type="button" data-transaction-id="${escapeHtml(item.transactionId)}">Open</button>` : ''}</span></article>`; }).join('');
    element.invitationEmpty.hidden = items.length > 0;
    element.loadMoreInvitations.hidden = !state.invitationCursor;
  }

  function filteredTransactions() {
    return state.portfolio.filter(transaction => {
      if (!matchesSearch(transaction)) return false;
      if (state.transactionFilter === 'risk') return isRisk(transaction);
      if (state.transactionFilter === 'ready') return readiness(transaction) === 100;
      if (state.transactionFilter === 'open') return openOrders(transaction).length > 0;
      return true;
    });
  }
  function renderTransactions() {
    const items = filteredTransactions();
    element.transactionList.innerHTML = items.map(transaction => { const open = openOrders(transaction).length; const ready = readiness(transaction); return `<button class="transaction-card" type="button" data-transaction-id="${escapeHtml(transaction.id)}"><span><h3>${escapeHtml(transaction.label)}</h3><p>${escapeHtml(transaction.client?.displayName || 'Client')} · ${escapeHtml(transaction.property?.address?.city || '')}</p></span><span class="transaction-stat"><span>Close date</span><strong>${escapeHtml(date(transaction.closeDate))}</strong></span><span class="transaction-stat"><span>Open items</span><strong>${open}</strong></span><span class="transaction-stat"><span>Readiness</span><strong>${ready}%</strong></span>${pill(isRisk(transaction) ? 'At risk' : ready === 100 ? 'Ready' : 'On track', isRisk(transaction) ? 'risk' : ready === 100 ? 'ready' : '')}</button>`; }).join('');
    element.transactionEmpty.hidden = items.length > 0;
    element.archivedTransactionList.innerHTML = state.archivedTransactions.length ? state.archivedTransactions.filter(matchesSearch).map(item => `<article class="archive-row"><span><strong>${escapeHtml(item.label)}</strong><small>Closed ${escapeHtml(date(item.closeDate))} · ${escapeHtml(statusName(item.status))}</small></span><span>${pill('Archived')}<small>Protected access unavailable</small></span></article>`).join('') : empty('No archived transactions', 'Expired and revoked transaction summaries will appear here.');
    element.loadMoreArchivedTransactions.hidden = !state.historyCursor;
  }

  function renderRequests() {
    const serviceValue = element.requestService.value; const serviceCategories = state.overview?.serviceCategories || [];
    if (serviceCategories.length) { element.requestService.innerHTML = '<option value="">Select a service</option>' + serviceCategories.map(category => `<option>${escapeHtml(category)}</option>`).join(''); if (serviceCategories.includes(serviceValue)) element.requestService.value = serviceValue; }
    const currentValue = element.requestTransaction.value;
    element.requestTransaction.innerHTML = '<option value="">Select a transaction</option>' + state.portfolio.filter(transaction => transaction.capabilities?.canRequestService).map(transaction => `<option value="${escapeHtml(transaction.id)}">${escapeHtml(transaction.label)} · ${Math.max(0, Number(transaction.daysUntilClose))} days</option>`).join('');
    if ([...element.requestTransaction.options].some(option => option.value === currentValue)) element.requestTransaction.value = currentValue;
    const messageValue = state.selectedMessageOrder || element.messageOrder.value;
    element.messageOrder.innerHTML = '<option value="">Select an active work item</option>' + state.orders.filter(order => !cancelled(order)).map(order => `<option value="${escapeHtml(order.id)}">${escapeHtml(order.service || 'Service')} · ${escapeHtml(order.requestReference || order.orderReference || '')}</option>`).join('');
    if ([...element.messageOrder.options].some(option => option.value === messageValue)) element.messageOrder.value = messageValue;
    syncRequestContext({ loadGuidance: false });
    const items = state.orders.filter(order => {
      if (!matchesSearch(order)) return false;
      if (state.requestFilter === 'attention') return ['critical', 'high'].includes(order.deadlineRisk?.level) || order.cancellationRequest?.status === 'pending' || order.rescheduleRequest?.status === 'pending';
      if (state.requestFilter === 'scheduled') return Boolean(order.scheduledStart) && !completed(order) && !cancelled(order);
      if (state.requestFilter === 'complete') return completed(order);
      return true;
    });
    element.requestList.innerHTML = items.length ? items.map(order => {
      const estimate = order.estimateStatus ? `Estimate: ${statusName(order.estimateStatus.decisionStatus || order.estimateStatus.status)}` : 'Estimate not available';
      const risk = order.deadlineRisk || { level: 'unknown', reason: 'Deadline assessment pending' };
      return `<div class="request-row"><span><strong>${escapeHtml(order.service || 'Service request')}</strong><small>${escapeHtml(state.portfolio.find(transaction => key(transaction.id) === key(order.transactionId))?.label || order.requestReference || '')} · ${escapeHtml(order.requestReference || order.orderReference || '')}</small><small>${escapeHtml(estimate)} · Read-only; homeowner approval remains required</small><small>${escapeHtml(risk.reason)}</small></span><span class="request-statuses">${pill(order.workflowStatus || order.status)}${pill(risk.level, ['critical', 'high'].includes(risk.level) ? 'risk' : risk.level === 'ready' ? 'ready' : 'pending')}<button class="text-button" type="button" data-transaction-id="${escapeHtml(order.transactionId)}">Open transaction</button><button class="text-button" type="button" data-request-message="${escapeHtml(order.id)}">Message</button></span></div>`;
    }).join('') : empty('No matching requests', 'New requests will enter the shared SMPLfix workflow.');
    element.loadMoreRequests.hidden = !state.orderCursor;
    renderMessages();
  }

  function renderMessages() {
    if (!state.selectedMessageOrder) { element.messageList.innerHTML = empty('Select a work item', 'Messages are scoped to one active order.'); element.messageBody.disabled = true; element.messageSubmit.disabled = true; return; }
    element.messageBody.disabled = false; element.messageSubmit.disabled = false;
    element.messageList.innerHTML = state.messages.length ? state.messages.map(item => `<article class="message-bubble ${item.sender === 'You' ? 'mine' : ''}"><strong>${escapeHtml(item.sender)}</strong><p>${escapeHtml(item.body)}</p><time datetime="${escapeHtml(item.createdAt)}">${escapeHtml(relative(item.createdAt))}</time></article>`).join('') : empty('No messages yet', 'Start a logged SMPLfix conversation for this work item.');
  }

  async function loadMessages() {
    state.selectedMessageOrder = element.messageOrder.value; state.messages = []; renderMessages();
    if (!state.selectedMessageOrder) return;
    element.messageList.innerHTML = '<div class="message-loading">Loading messages…</div>';
    try { state.messages = list(await window.APIService.getAgentMessages(state.selectedMessageOrder)); renderMessages(); }
    catch (error) { element.messageList.innerHTML = empty('Messages unavailable', error?.message || 'Try again.'); }
  }

  async function submitMessage(event) {
    event.preventDefault(); element.messageError.hidden = true; const body = element.messageBody.value.trim(); if (!state.selectedMessageOrder || !body) return;
    setBusy(element.messageSubmit, true, 'Sending…');
    try { const response = await window.APIService.sendAgentMessage(state.selectedMessageOrder, body); state.messages.push(response.message); element.messageBody.value = ''; renderMessages(); showToast('Message sent and logged to the order.'); }
    catch (error) { element.messageError.textContent = error?.message || 'Message could not be sent.'; element.messageError.hidden = false; }
    finally { setBusy(element.messageSubmit, false); }
  }

  async function loadTransactionPackage(transactionId, button) {
    setBusy(button, true, 'Preparing…');
    try { const payload = await window.APIService.getAgentTransactionPackage(transactionId); state.packages[transactionId] = payload.package; renderDocuments(); showToast('Client-safe transaction package is ready.'); }
    catch (error) { showToast(error?.message || 'The transaction package could not be prepared.'); }
    finally { setBusy(button, false); }
  }

  function phoenixInputDate(value) {
    const parsed = new Date(value); if (Number.isNaN(parsed.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(parsed);
    const get = type => parts.find(part => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  }

  function syncRequestContext(options = {}) {
    const transaction = state.portfolio.find(item => key(item.id) === key(element.requestTransaction.value));
    element.requestPropertySummary.textContent = transaction ? `${transaction.property?.label || transaction.label} · ${address(transaction.property)} · closes ${date(transaction.closeDate)}` : 'Select a transaction to confirm the authorized property.';
    const tomorrow = new Date(Date.now() + 86400000);
    element.requestDeadline.min = phoenixInputDate(tomorrow);
    element.requestDeadline.max = transaction ? phoenixInputDate(transaction.closeDate) : '';
    if (element.requestDeadline.value && element.requestDeadline.max && element.requestDeadline.value > element.requestDeadline.max) element.requestDeadline.value = '';
    if (options.loadGuidance !== false) loadRequestGuidance();
  }

  async function loadRequestGuidance() {
    const serial = ++guidanceRequest; const transactionId = element.requestTransaction.value; const serviceCategory = element.requestService.value;
    state.guidanceSlotId = '';
    if (!transactionId || !serviceCategory) { element.requestGuidance.innerHTML = '<strong>Planning guidance</strong><p>Select a transaction and service category. Guidance appears only when backed by recorded SMPLfix data.</p>'; return; }
    element.requestGuidance.innerHTML = '<strong>Planning guidance</strong><p>Checking recorded estimates and client-facing availability…</p>';
    try {
      const payload = await window.APIService.getAgentRequestGuidance(transactionId, serviceCategory); if (serial !== guidanceRequest) return;
      const turnaround = payload.estimateTurnaround ? `Observed median estimate turnaround: ${payload.estimateTurnaround.medianHours} hours (${payload.estimateTurnaround.sampleSize} recorded ${payload.estimateTurnaround.sampleSize === 1 ? 'estimate' : 'estimates'}).` : 'No qualifying estimate-turnaround history is available.';
      const availability = payload.nextSchedulingAvailability ? `Next confirmed vendor availability: ${dateTime(payload.nextSchedulingAvailability.date)}. This is not a reservation.` : 'No confirmed vendor calendar availability is recorded. Contact SMPLfix to confirm scheduling.';
      state.guidanceSlotId = payload.nextSchedulingAvailability?.slotId || '';
      element.requestGuidance.innerHTML = `<strong>Planning guidance from SMPLfix records</strong><p>${escapeHtml(turnaround)} ${escapeHtml(availability)}</p>${state.guidanceSlotId ? '<button class="secondary-button compact" id="requestAvailabilityButton" type="button">Request this window</button>' : ''}`;
    } catch (error) { if (serial === guidanceRequest) element.requestGuidance.innerHTML = `<strong>Planning guidance unavailable</strong><p>${escapeHtml(error?.message || 'Recorded data could not be loaded.')}</p>`; }
  }

  function updateRequestFiles() {
    const inspection = [...(element.requestInspection.files || [])]; const supporting = [...(element.requestSupporting.files || [])];
    const files = [...inspection, ...supporting];
    element.requestFileSummary.textContent = files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} selected · originals retained in protected storage` : 'Up to 1 inspection report and 4 supporting files; 10 MB per file.';
  }

  function syncDocumentReplacementOptions() {
    const transaction = state.portfolio.find(item => key(item.id) === key(element.documentTransaction.value));
    element.documentReplace.innerHTML = '<option value="">Create a new document</option>' + (transaction?.documents || []).map(document => `<option value="${escapeHtml(document.id)}">Replace ${escapeHtml(document.name)} (v${Number(document.version || 1)})</option>`).join('');
    element.documentReplace.disabled = !transaction;
    updateDocumentUploadState();
  }

  function updateDocumentUploadState() {
    const file = element.documentFile.files?.[0];
    const transactionSelected = Boolean(element.documentTransaction.value);
    const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
    const validType = !file || allowedTypes.has(file.type);
    const validSize = !file || file.size <= 10 * 1024 * 1024;
    element.documentFileName.textContent = file?.name || 'Choose a PDF or image';
    element.documentFileMeta.textContent = file ? `${formatFileSize(file.size)} · ${validType ? 'Ready to upload' : 'Unsupported file type'}` : 'PDF, JPG, PNG, or WebP · maximum 10 MB';
    element.documentFileMeta.classList.toggle('is-error', Boolean(file && (!validType || !validSize)));
    element.documentUploadSubmit.disabled = !(transactionSelected && file && validType && validSize);
    return { file, validType, validSize };
  }

  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderDocuments() {
    const selectedTransaction = element.documentTransaction.value;
    element.documentTransaction.innerHTML = '<option value="">Select a transaction</option>' + state.portfolio.map(transaction => `<option value="${escapeHtml(transaction.id)}">${escapeHtml(transaction.label)}</option>`).join('');
    if ([...element.documentTransaction.options].some(option => option.value === selectedTransaction)) element.documentTransaction.value = selectedTransaction;
    syncDocumentReplacementOptions();
    element.packageList.innerHTML = state.portfolio.filter(matchesSearch).map(transaction => {
      const pkg = state.packages[transaction.id];
      if (!pkg) return `<article class="package-card document-package-card"><div class="package-card-heading"><span class="package-card-icon" aria-hidden="true">▤</span><div><p class="eyebrow">Transaction package</p><h3>${escapeHtml(transaction.label)}</h3></div></div><p>Combine estimates, invoices, completion evidence, service notes, warranties, and authorized documents.</p><div class="package-card-footer"><span>Generated on demand</span><button class="secondary-button compact" type="button" data-package-load="${escapeHtml(transaction.id)}">Prepare package</button></div></article>`;
      return `<article class="package-card document-package-card ready"><div class="package-card-heading"><span class="package-card-icon" aria-hidden="true">✓</span><div><p class="eyebrow">${escapeHtml(pkg.packageReference)}</p><h3>${escapeHtml(transaction.label)}</h3></div></div><div class="package-counts"><span><strong>${pkg.summary.completedJobs}</strong> completions</span><span><strong>${pkg.summary.documents}</strong> files</span><span><strong>${pkg.summary.estimates}</strong> estimates</span><span><strong>${pkg.summary.invoices}</strong> invoices</span></div><div class="package-actions"><a class="primary-button" href="${escapeHtml(pkg.pdfUrl)}">Summary PDF</a><a class="secondary-button" href="${escapeHtml(pkg.pdfUrl.replace(/package\.pdf$/, 'package.zip'))}">Full ZIP</a><button class="text-button" type="button" data-package-load="${escapeHtml(transaction.id)}">Refresh</button></div></article>`;
    }).join('');
    const groups = state.portfolio.filter(matchesSearch).map(transaction => {
      const orderDocuments = ordersFor(transaction).flatMap(order => (order.documents || []).map(document => ({ ...document, source: order.service || 'Work item' })));
      const transactionDocuments = (transaction.documents || []).map(document => ({ ...document, source: 'Transaction file', transactionId: transaction.id, canArchive: true }));
      return { transaction, documents: [...transactionDocuments, ...orderDocuments] };
    }).filter(group => group.documents.length);
    element.documentList.innerHTML = groups.map(group => `<section class="document-group"><div class="document-group-heading"><div><h3>${escapeHtml(group.transaction.label)}</h3><p>${escapeHtml(group.transaction.client?.displayName || 'Client')} · closes ${escapeHtml(date(group.transaction.closeDate))}</p></div><span>${group.documents.length} ${group.documents.length === 1 ? 'file' : 'files'}</span></div>${group.documents.map(document => `<article class="document-row"><span class="document-type-icon" aria-hidden="true">${/pdf/i.test(document.name) ? 'PDF' : 'IMG'}</span><span class="document-row-copy"><strong>${escapeHtml(document.name)}</strong><small>${escapeHtml(document.source)} · Version ${Number(document.version || 1)} · ${escapeHtml(date(document.uploadedAt))}</small></span><span class="row-actions"><a class="document-open-link" href="${escapeHtml(document.downloadUrl)}" target="_blank" rel="noopener">Open file</a>${document.canArchive ? `<button class="text-button danger" type="button" data-document-archive="${escapeHtml(document.id)}" data-document-transaction="${escapeHtml(document.transactionId)}">Archive</button>` : ''}</span></article>`).join('')}</section>`).join('');
    element.documentEmpty.hidden = groups.length > 0;
  }

  function renderReferrals() {
    element.referralMetrics.innerHTML = metric('Leads', state.referralTotals.leads || 0, 'Attributed transactions') + metric('Converted clients', state.referralTotals.convertedClients || 0, 'Clients with an order', 'is-success') + metric('Converted jobs', state.referralTotals.convertedJobs || 0, 'Orders attributed') + metric('Completed jobs', state.referralTotals.completedJobs || 0, 'Completed referred work') + metric('Approved rewards', state.referralTotals.approvedRewardUnits || 0, 'Configured reward units');
    const rewards = state.referralRewards || [];
    element.referralProgram.innerHTML = `<div><p class="eyebrow">Referral tracking</p><h3>Your SMPLfix referral code</h3><p>Only staff-approved reward entries appear here. Customer financial details remain private.</p>${rewards.length ? `<div class="reward-list">${rewards.map(item => `<span><strong>${escapeHtml(item.units)}</strong> ${escapeHtml(item.label)} · ${escapeHtml(statusName(item.status))}</span>`).join('')}</div>` : '<small>No approved rewards yet.</small>'}</div><strong class="referral-code">${escapeHtml(state.referralCode || state.profile?.referralCode || 'Pending')}</strong>`;
    const items = state.referrals.filter(matchesSearch);
    element.referralList.innerHTML = items.length ? `<div class="table-row header"><span>Transaction</span><span>Jobs</span><span>Attributed</span><span>Status</span></div>${items.map(item => `<div class="table-row"><span><strong>${escapeHtml(item.transaction?.label || item.transactionId)}</strong><small>${item.transaction?.archived ? 'Archived summary · protected records unavailable' : escapeHtml(item.propertyLabel || 'Active transaction')}</small></span><span>${item.convertedJobCount || 0} converted · ${item.completedJobCount || 0} completed</span><span>${escapeHtml(date(item.attributedAt))}</span>${pill(item.status)}</div>`).join('')}` : empty('No referral history yet');
  }

  function renderNotifications() {
    const items = state.notifications.filter(item => (state.notificationFilter !== 'unread' || !item.isRead) && matchesSearch(item));
    element.notificationList.innerHTML = items.map(item => `<button class="notification-item ${item.isRead ? '' : 'unread'}" type="button" data-notification-id="${escapeHtml(item.id)}"><span class="notification-dot" aria-hidden="true"></span><span><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.message)}</p></span><time datetime="${escapeHtml(item.createdAt)}">${escapeHtml(relative(item.createdAt))}</time></button>`).join('');
    element.notificationEmpty.hidden = items.length > 0;
    element.notificationBadge.hidden = state.unreadCount < 1; element.notificationBadge.textContent = String(state.unreadCount);
    element.loadMoreNotifications.hidden = !state.notificationCursor;
  }

  function renderAccount() {
    const profile = state.profile || {};
    element.profileCard.innerHTML = `<span class="avatar" aria-hidden="true">${escapeHtml(initials(profile.displayName))}</span><div><p class="eyebrow">Active agent</p><h3>${escapeHtml(profile.displayName || 'Real estate agent')}</h3><p>${escapeHtml(profile.brokerageName || 'Independent agent')}</p></div><div class="profile-facts"><div class="profile-fact"><span>Email</span><strong>${escapeHtml(profile.email || 'Not available')}</strong></div><div class="profile-fact"><span>License</span><strong>${escapeHtml(profile.licenseNumber || 'Not provided')}</strong></div><div class="profile-fact"><span>Referral code</span><strong>${escapeHtml(profile.referralCode || 'Pending')}</strong></div></div>`;
    element.profileFirstName.value = profile.firstName || '';
    element.profileLastName.value = profile.lastName || '';
    element.profileEmail.value = profile.email || '';
    element.profilePhone.value = profile.phone || '';
    element.profileBrokerage.value = profile.brokerageName || '';
    element.profileLicense.value = profile.licenseNumber || '';
    element.profileReferralCode.value = profile.referralCode || 'Pending';
    const complete = profile.profileCompletion?.complete === true;
    element.profileCompletionBadge.textContent = complete ? 'Complete' : 'Incomplete';
    element.profileCompletionBadge.className = `status-pill ${complete ? 'ready' : 'pending'}`;
  }

  function renderProfileAttention() {
    const completion = state.profile?.profileCompletion || { complete: false, missingFields: [] };
    element.profileAttention.hidden = completion.complete === true;
    if (completion.complete) return;
    const labels = { firstName: 'first name', lastName: 'last name', phone: 'phone', brokerageName: 'brokerage', licenseNumber: 'license number' };
    const missing = (completion.missingFields || []).map(field => labels[field]).filter(Boolean);
    element.profileAttentionMessage.textContent = missing.length ? `Missing: ${missing.join(', ')}.` : 'Add your contact, brokerage, and license details to finish setting up your account.';
  }

  function renderAccessState() {
    if (state.portfolio.length) { element.expired.hidden = true; return; }
    const pending = state.invitations.filter(item => item.status === 'pending');
    element.expired.hidden = false;
    if (pending.length) {
      element.accessStateEyebrow.textContent = 'Invitation pending';
      element.accessStateTitle.textContent = 'Waiting for homeowner acceptance';
      element.accessStateMessage.textContent = `${pending.length} secure invitation${pending.length === 1 ? ' is' : 's are'} awaiting review. You can resend or revoke it from Portfolio.`;
      element.accessStateInvite.textContent = 'View invitations';
      element.accessStateInvite.dataset.action = 'portfolio';
    } else if (state.archivedTransactions.length) {
      element.accessStateEyebrow.textContent = 'Portfolio status';
      element.accessStateTitle.textContent = 'No active transaction access';
      element.accessStateMessage.textContent = 'Previous transaction access has ended. Invite a homeowner to start another property transaction, or contact SMPLfix about an extension.';
      element.accessStateInvite.textContent = 'Invite a homeowner';
      element.accessStateInvite.dataset.action = 'invite';
    } else {
      element.accessStateEyebrow.textContent = 'Getting started';
      element.accessStateTitle.textContent = 'Build your first client portfolio';
      element.accessStateMessage.textContent = 'Invite a homeowner to connect their property and closing transaction. They stay in control of estimates and payments.';
      element.accessStateInvite.textContent = 'Invite a homeowner';
      element.accessStateInvite.dataset.action = 'invite';
    }
  }

  function renderAll() { renderAccessState(); renderProfileAttention(); renderOverview(); renderPortfolio(); renderTransactions(); renderRequests(); renderDocuments(); renderReferrals(); renderNotifications(); renderAccount(); }

  async function saveAgentProfile(event) {
    event.preventDefault(); element.profileFormError.hidden = true; setBusy(element.profileSaveButton, true, 'Saving…');
    try {
      const response = await window.APIService.updateAgentProfile({ firstName: element.profileFirstName.value, lastName: element.profileLastName.value, phone: element.profilePhone.value, brokerageName: element.profileBrokerage.value, licenseNumber: element.profileLicense.value });
      state.profile = response.agent || state.profile;
      element.sidebarAgentName.textContent = state.profile.displayName || 'Agent'; element.sidebarBrokerage.textContent = state.profile.brokerageName || 'Real estate portal'; element.agentAvatar.textContent = initials(state.profile.displayName); element.welcomeName.textContent = String(state.profile.displayName || 'Agent').split(/\s+/)[0];
      renderProfileAttention(); renderAccount(); showToast('Agent profile saved.');
    } catch (error) { element.profileFormError.textContent = error?.message || 'Could not save your profile.'; element.profileFormError.hidden = false; }
    finally { setBusy(element.profileSaveButton, false); }
  }

  function setPropertyMode() {
    const existing = element.invitePropertyMode.value === 'existing';
    element.inviteExistingField.hidden = !existing;
    element.invitePropertyFields.hidden = existing;
    element.inviteExistingProperty.required = existing;
    [element.inviteAddress, element.inviteCity, element.inviteState, element.invitePostal].forEach(input => { input.required = !existing; });
  }

  function openInviteDialog() {
    element.inviteForm.reset(); element.inviteView.checked = true; element.inviteState.value = 'AZ'; element.inviteError.hidden = true;
    const tomorrow = new Date(Date.now() + 86400000); element.inviteCloseDate.min = tomorrow.toISOString().slice(0, 10);
    element.inviteExistingProperty.innerHTML = '<option value="">Select a property</option>' + state.invitationProperties.map(property => `<option value="${escapeHtml(property.id)}">${escapeHtml(property.label)} · ${escapeHtml(address(property))}</option>`).join('');
    element.invitePropertyMode.querySelector('option[value="existing"]').disabled = !state.invitationProperties.length;
    setPropertyMode(); element.inviteDialog.showModal(); element.inviteEmail.focus();
  }

  async function copyInviteLink(url) {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); return true; }
    const input = document.createElement('textarea'); input.value = url; input.setAttribute('readonly', ''); input.style.position = 'fixed'; input.style.opacity = '0'; document.body.appendChild(input); input.select(); const copied = document.execCommand('copy'); input.remove(); return copied;
  }

  async function submitInvitation(event) {
    event.preventDefault(); element.inviteError.hidden = true; setBusy(element.inviteSubmit, true, 'Creating…');
    const existing = element.invitePropertyMode.value === 'existing';
    const payload = {
      homeownerName: element.inviteName.value, homeownerEmail: element.inviteEmail.value,
      transactionLabel: element.inviteTransactionLabel.value, closeDate: element.inviteCloseDate.value,
      existingPropertyId: existing ? element.inviteExistingProperty.value : undefined,
      property: existing ? undefined : { label: element.invitePropertyLabel.value, addressLine1: element.inviteAddress.value, city: element.inviteCity.value, state: element.inviteState.value, postalCode: element.invitePostal.value, propertyType: element.invitePropertyType.value },
      permissions: { viewStatus: true, requestService: element.inviteRequest.checked, viewDocuments: element.inviteDocuments.checked, uploadInspection: element.inviteUpload.checked, message: element.inviteMessage.checked },
      delivery: element.inviteDelivery.value
    };
    try {
      const response = await window.APIService.createAgentClientInvitation(payload);
      if (response.inviteUrl && element.inviteDelivery.value === 'copy') await copyInviteLink(response.inviteUrl);
      element.inviteDialog.close(); showToast(element.inviteDelivery.value === 'copy' ? 'Secure invitation link copied.' : 'Secure invitation sent.');
      await loadPortal({ preserveRoute: true });
    } catch (error) { element.inviteError.textContent = error?.message || 'Could not create this invitation.'; element.inviteError.hidden = false; }
    finally { setBusy(element.inviteSubmit, false); }
  }

  async function resendInvitation(id, button) {
    setBusy(button, true, 'Sending…');
    try { await window.APIService.resendAgentClientInvitation(id); showToast('A fresh secure link was emailed. The previous link no longer works.'); await loadPortal({ preserveRoute: true }); }
    catch (error) { showToast(error?.message || 'Could not resend the invitation.'); }
    finally { setBusy(button, false); }
  }

  async function revokeInvitation(id, button) {
    setBusy(button, true, 'Revoking…');
    try { await window.APIService.revokeAgentClientInvitation(id, 'Revoked by the inviting agent from the portal'); showToast('Invitation revoked. Its link can no longer be used.'); await loadPortal({ preserveRoute: true }); }
    catch (error) { showToast(error?.message || 'Could not revoke the invitation.'); }
    finally { setBusy(button, false); }
  }

  async function loadMoreInvitations() {
    if (!state.invitationCursor) return; setBusy(element.loadMoreInvitations, true, 'Loading…');
    try { const payload = await window.APIService.getAgentClientInvitations({ cursor: state.invitationCursor, status: state.invitationFilter }); state.invitations.push(...list(payload).filter(item => !state.invitations.some(existing => key(existing.id) === key(item.id)))); state.invitationCursor = payload.nextCursor || null; renderInvitations(); }
    catch (error) { showToast(error?.message || 'Could not load more invitations.'); }
    finally { setBusy(element.loadMoreInvitations, false); }
  }

  async function reloadInvitations() {
    element.invitationFilter.disabled = true;
    try { const payload = await window.APIService.getAgentClientInvitations({ status: state.invitationFilter }); state.invitations = list(payload); state.invitationCursor = payload.nextCursor || null; renderInvitations(); }
    catch (error) { showToast(error?.message || 'Could not filter invitations.'); }
    finally { element.invitationFilter.disabled = false; }
  }

  async function loadMoreArchivedTransactions() {
    if (!state.historyCursor) return; setBusy(element.loadMoreArchivedTransactions, true, 'Loading…');
    try { const payload = await window.APIService.getAgentTransactionHistory({ cursor: state.historyCursor }); state.archivedTransactions.push(...list(payload).filter(item => !state.archivedTransactions.some(existing => key(existing.id) === key(item.id)))); state.historyCursor = payload.nextCursor || null; renderTransactions(); }
    catch (error) { showToast(error?.message || 'Could not load more transaction history.'); }
    finally { setBusy(element.loadMoreArchivedTransactions, false); }
  }

  async function loadMoreRequests() {
    if (!state.orderCursor) return; setBusy(element.loadMoreRequests, true, 'Loading…');
    try { const payload = await window.APIService.getAgentOrders({ cursor: state.orderCursor }); state.orders.push(...list(payload).filter(item => !state.orders.some(existing => key(existing.id) === key(item.id)))); state.orderCursor = payload.nextCursor || null; renderRequests(); }
    catch (error) { showToast(error?.message || 'Could not load more requests.'); }
    finally { setBusy(element.loadMoreRequests, false); }
  }

  function exportPortfolioSummary() {
    const rows = [['Client', 'Property', 'Address', 'Close date', 'Days to close', 'Readiness', 'Open work', 'Risk items', 'Access ends']];
    state.portfolio.forEach(transaction => rows.push([transaction.client?.displayName, transaction.property?.label || transaction.label, address(transaction.property), date(transaction.closeDate), transaction.daysUntilClose, `${Number(transaction.portfolio?.readiness?.percent || 0)}%`, Number(transaction.portfolio?.openWorkItems || 0), Number(transaction.portfolio?.atRiskItems || 0), date(transaction.accessEndsAt)]));
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n'); const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); const link = document.createElement('a');
    link.href = url; link.download = `smplfix-agent-portfolio-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url); showToast('Portfolio summary exported.');
  }

  async function copyReferralCode() {
    const code = state.referralCode || state.profile?.referralCode || '';
    if (!code) return showToast('Your referral code is not available yet.');
    try { await copyInviteLink(code); showToast('Referral code copied.'); }
    catch { showToast('Could not copy the referral code.'); }
  }

  function exportReferralSummary() {
    if (!state.referrals.length) return showToast('There is no referral history to export yet.');
    const rows = [['Transaction', 'Property', 'Attributed', 'Converted jobs', 'Completed jobs', 'Status']];
    state.referrals.forEach(item => rows.push([item.transaction?.label || item.transactionId, item.propertyLabel || '', date(item.attributedAt), Number(item.convertedJobCount || 0), Number(item.completedJobCount || 0), statusName(item.status)]));
    const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); const link = document.createElement('a');
    link.href = url; link.download = `smplfix-agent-referrals-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url); showToast('Referral history exported.');
  }

  async function changeAgentPassword(event) {
    event.preventDefault(); element.passwordFormError.hidden = true;
    const currentPassword = element.currentPassword.value; const newPassword = element.newPassword.value; const confirmation = element.confirmPassword.value;
    if (newPassword !== confirmation) { element.passwordFormError.textContent = 'New passwords do not match.'; element.passwordFormError.hidden = false; return; }
    if (newPassword.length < 12) { element.passwordFormError.textContent = 'Use a unique passphrase of at least 12 characters.'; element.passwordFormError.hidden = false; return; }
    setBusy(element.passwordSaveButton, true, 'Updating…');
    try { await window.APIService.changePassword(currentPassword, newPassword); element.agentPasswordForm.reset(); showToast('Password changed. Sign in again with your new password.'); window.setTimeout(() => window.location.replace('/pages/login.html'), 800); }
    catch (error) { element.passwordFormError.textContent = error?.message || 'Could not change your password.'; element.passwordFormError.hidden = false; setBusy(element.passwordSaveButton, false); }
  }

  function navigate(route, options = {}) {
    const next = route === 'transaction-detail' ? route : ROUTES.has(route) ? route : 'overview'; state.route = next;
    document.querySelectorAll('[data-view]').forEach(view => { const active = view.dataset.view === next; view.hidden = !active; view.classList.toggle('is-active', active); });
    document.querySelectorAll('[data-route]').forEach(link => { const active = link.dataset.route === next; link.classList.toggle('is-active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
    element.routeTitle.textContent = TITLES[next];
    if (!options.skipHash && next !== 'transaction-detail' && location.hash !== `#${next}`) history.replaceState(null, '', `#${next}`);
    closeSidebar();
    if (options.focus !== false) element.main.focus({ preventScroll: true });
  }

  function openSidebar() { element.sidebar.classList.add('is-open'); element.scrim.hidden = false; element.menuButton.setAttribute('aria-expanded', 'true'); element.sidebarClose.focus(); }
  function closeSidebar() { element.sidebar.classList.remove('is-open'); element.scrim.hidden = true; element.menuButton.setAttribute('aria-expanded', 'false'); }

  async function showTransaction(transactionId) {
    const cached = state.portfolio.find(item => key(item.id) === key(transactionId)); if (!cached) return;
    state.workspaceTransactionId = transactionId; state.workspace = null;
    if (location.hash !== `#transactions/${transactionId}`) history.pushState({ transactionId }, '', `#transactions/${transactionId}`);
    navigate('transaction-detail', { skipHash: true });
    element.routeTitle.textContent = cached.label;
    element.transactionWorkspace.innerHTML = '<div class="state-panel"><span class="spinner" aria-hidden="true"></span><strong>Loading transaction workspace</strong><p>Collecting work, messages, documents, and onboarding status.</p></div>';
    try {
      const payload = await window.APIService.getAgentTransactionWorkspace(transactionId);
      state.workspace = payload.workspace; renderTransactionWorkspace();
    } catch (error) {
      const expired = error?.status === 404 || error?.status === 403;
      element.transactionWorkspace.innerHTML = empty(expired ? 'Access is no longer available' : 'Could not load this transaction', expired ? 'The transaction may have closed, expired, or been revoked.' : (error?.message || 'Try again.'));
    }
  }

  function renderTransactionWorkspace() {
    const workspace = state.workspace; if (!workspace) return;
    const transaction = workspace.transaction || {}; const work = workspace.workItems || []; const onboarding = workspace.onboarding || { steps: [] }; const docs = workspace.documents || {};
    const percent = workspace.readiness?.percent ?? (work.length ? 0 : 100);
    const messagesByOrder = new Map(); (workspace.messages || []).forEach(message => { if (!messagesByOrder.has(message.orderId)) messagesByOrder.set(message.orderId, []); messagesByOrder.get(message.orderId).push(message); });
    const workCardsHtml = work.length ? work.map(order => `<article class="workspace-work-card"><div><p class="eyebrow">${escapeHtml(order.requestReference || order.orderReference || 'Work item')}</p><h3>${escapeHtml(order.service || 'Service')}</h3><p>${escapeHtml(order.description || '')}</p><small>${escapeHtml(order.deadlineRisk?.reason || 'Deadline assessment pending')}</small><div class="row-actions">${['request_received','quote_collection'].includes(order.workflowStatus) ? `<button class="text-button" type="button" data-order-action="amend" data-order-id="${escapeHtml(order.id)}">Amend scope</button>` : ''}${order.capabilities?.canRequestReschedule ? `<button class="text-button" type="button" data-order-action="reschedule" data-order-id="${escapeHtml(order.id)}">Request reschedule</button>` : ''}${order.capabilities?.canRequestCancellation ? `<button class="text-button danger" type="button" data-order-action="cancel" data-order-id="${escapeHtml(order.id)}">Request cancellation</button>` : ''}</div></div><div class="workspace-work-meta">${pill(order.deadlineRisk?.level || order.workflowStatus || order.status, ['critical','high'].includes(order.deadlineRisk?.level) ? 'risk' : '')}<span>${order.scheduledStart ? escapeHtml(dateTime(order.scheduledStart)) : 'Schedule not confirmed'}</span><span>${order.estimateStatus ? `Estimate ${escapeHtml(statusName(order.estimateStatus.decisionStatus || order.estimateStatus.status))}` : 'Estimate not available'}</span></div></article>`).join('') : empty('No work requested', 'Start a service request for this transaction when the property needs attention.');
    const plan = workspace.closingPlan || { checklist: [], repairItems: [], risk: {} };
    const checklistHtml = (plan.checklist || []).map(item => {
      const status = ['complete', 'waived'].includes(item.status) ? item.status : 'pending';
      const statusLabel = status === 'complete' ? 'Complete' : status === 'waived' ? 'Waived' : 'Pending';
      const statusIcon = status === 'complete' ? '✓' : status === 'waived' ? '—' : '○';
      const actions = status === 'pending'
        ? `<button class="checklist-action checklist-action--primary" type="button" data-checklist-key="${escapeHtml(item.key)}" data-checklist-status="complete">Complete</button><button class="checklist-action" type="button" data-checklist-key="${escapeHtml(item.key)}" data-checklist-status="waived">Waive</button>`
        : `<button class="checklist-action" type="button" data-checklist-key="${escapeHtml(item.key)}" data-checklist-status="pending">Reopen</button>`;
      return `<article class="closing-checklist-item is-${status}" role="listitem"><span class="closing-checklist-status" aria-hidden="true">${statusIcon}</span><div class="closing-checklist-copy"><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(statusLabel)}${item.dueAt ? ` · Due ${escapeHtml(date(item.dueAt))}` : ''}</span></div><div class="closing-checklist-actions" aria-label="Actions for ${escapeHtml(item.label)}">${actions}</div></article>`;
    }).join('');
    const repairsHtml = (plan.repairItems || []).map(item => `<div class="document-row"><span><strong>${escapeHtml(item.category || 'Inspection finding')}</strong><small>${escapeHtml(item.summary)}</small><small>${escapeHtml(statusName(item.priority || 'medium'))} priority${item.dueAt ? ` · due ${escapeHtml(date(item.dueAt))}` : ''}${item.orderId ? ' · service linked' : ''}</small></span><span class="row-actions">${pill(item.status, ['open','requested'].includes(item.status) ? 'pending' : 'ready')}${item.status === 'open' && !item.orderId ? `<button class="text-button" type="button" data-repair-request="${escapeHtml(item.id)}">Request service</button><button class="text-button" type="button" data-repair-edit="${escapeHtml(item.id)}">Edit</button><button class="text-button danger" type="button" data-repair-delete="${escapeHtml(item.id)}">Delete</button>` : ''}${!['resolved','waived'].includes(item.status) ? `<button class="text-button" type="button" data-repair-item="${escapeHtml(item.id)}" data-repair-status="resolved">Resolve</button><button class="text-button" type="button" data-repair-item="${escapeHtml(item.id)}" data-repair-status="waived">Waive</button>` : `<button class="text-button" type="button" data-repair-item="${escapeHtml(item.id)}" data-repair-status="open">Reopen</button>`}</span></div>`).join('') || empty('No inspection repair items', 'Add a finding manually or review an uploaded inspection extraction.');
    const riskHistoryHtml = (workspace.riskHistory || []).map(item => `<div class="timeline-item"><strong>${escapeHtml(statusName(item.level))}</strong><p>${escapeHtml((item.reasons || []).join(' · ') || 'No active reasons')}</p><time>${escapeHtml(dateTime(item.detectedAt))}${item.acknowledgedAt ? ` · acknowledged ${escapeHtml(dateTime(item.acknowledgedAt))}` : ''}</time></div>`).join('') || empty('No closing risk history');
    const riskNeedsAcknowledgement = Boolean(plan.risk?.reasons?.length && workspace.riskHistory?.[0] && !workspace.riskHistory[0].acknowledgedAt);
    const workHtml = `<section class="panel closing-readiness"><div class="panel-heading closing-readiness-heading"><div><p class="eyebrow">Closing readiness</p><h3>Closing checklist</h3><p>${escapeHtml(plan.risk?.reasons?.join(' · ') || 'No closing risks detected.')}</p></div><div class="closing-readiness-actions">${pill(plan.risk?.level || 'on_track', ['high','critical'].includes(plan.risk?.level) ? 'risk' : 'ready')}${riskNeedsAcknowledgement ? '<button class="secondary-button compact" type="button" data-risk-acknowledge>Acknowledge</button>' : ''}<button class="secondary-button compact" type="button" data-add-checklist><span aria-hidden="true">+</span> Add item</button></div></div><div class="closing-checklist" role="list" aria-label="Closing checklist" aria-live="polite">${checklistHtml}</div><details class="risk-history"><summary>Risk history</summary><div class="timeline-list">${riskHistoryHtml}</div></details></section><section class="panel"><div class="panel-heading"><h3>Inspection repair list</h3><button class="secondary-button compact" type="button" data-repair-add>Add finding</button></div>${repairsHtml}</section>${workCardsHtml}`;
    const messagesHtml = work.length ? work.map(order => { const messages = messagesByOrder.get(order.id) || []; return `<section class="workspace-message-thread"><div class="panel-heading"><div><p class="eyebrow">${escapeHtml(order.requestReference || order.orderReference || '')}</p><h3>${escapeHtml(order.service || 'Work item')}</h3></div></div><div class="message-list">${messages.length ? messages.map(message => `<div class="message-bubble ${message.sender === 'You' ? 'mine' : ''}"><strong>${escapeHtml(message.sender)}</strong><p>${escapeHtml(message.body)}</p><time>${escapeHtml(dateTime(message.createdAt))}</time></div>`).join('') : empty('No messages yet')}</div>${workspace.capabilities?.canMessage ? `<form class="message-form" data-workspace-message-form="${escapeHtml(order.id)}"><label class="visually-hidden">Message about ${escapeHtml(order.service || 'work item')}</label><textarea name="body" maxlength="3000" rows="2" required placeholder="Message the homeowner through SMPLfix"></textarea><button class="secondary-button" type="submit">Send message</button></form>` : ''}</section>`; }).join('') : empty('No work-item conversations');
    const files = [...(docs.files || []), ...(docs.estimates || []).map(item => ({ name: `${item.quoteReference} estimate`, category: 'Estimate', downloadUrl: item.pdfUrl })), ...(docs.invoices || []).map(item => ({ name: `${item.invoiceNumber} invoice`, category: item.contractor?.name ? `${item.contractor.name}${item.contractor.rocNumber ? ` · ROC ${item.contractor.rocNumber}` : ''}` : 'Invoice', downloadUrl: item.pdfUrl }))];
    const documentsHtml = files.length ? files.map(file => `<div class="document-row"><span><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml(file.category || 'Transaction document')}</small></span><a href="${escapeHtml(file.downloadUrl)}" target="_blank" rel="noopener">Open file</a></div>`).join('') : empty('No authorized documents yet');
    element.transactionWorkspace.innerHTML = `<div class="workspace-hero"><div><p class="eyebrow">Transaction command center</p><h2 id="transactionWorkspaceHeading">${escapeHtml(transaction.label)}</h2><p>${escapeHtml(transaction.client?.displayName || 'Homeowner')} · ${escapeHtml(address(transaction.property))}</p></div><button class="primary-button" type="button" data-workspace-request="${escapeHtml(transaction.id)}" ${workspace.capabilities?.canRequestService ? '' : 'disabled'}>Request service</button></div><div class="detail-hero"><div class="detail-stat"><span>Close date</span><strong>${escapeHtml(date(transaction.closeDate))}</strong></div><div class="detail-stat"><span>Time remaining</span><strong>${Math.max(0, Number(transaction.daysUntilClose || 0))} days</strong></div><div class="detail-stat"><span>Access ends</span><strong>${escapeHtml(date(transaction.accessEndsAt))}</strong></div></div><div class="readiness"><div class="readiness-header"><span>${escapeHtml(workspace.readiness?.label || 'Completion readiness')}</span><strong>${percent}%</strong></div><div class="progress-track" aria-label="${percent}% complete"><span style="width:${percent}%"></span></div>${workspace.deadlineRisk?.reason ? `<p class="workspace-risk">${escapeHtml(workspace.deadlineRisk.reason)}</p>` : ''}</div><nav class="workspace-tabs" aria-label="Transaction workspace"><button type="button" class="is-active" data-workspace-tab="work">Work</button><button type="button" data-workspace-tab="messages">Messages</button><button type="button" data-workspace-tab="documents">Documents</button><button type="button" data-workspace-tab="onboarding">Onboarding</button></nav><section class="workspace-tab is-active" data-workspace-panel="work">${workHtml}</section><section class="workspace-tab" data-workspace-panel="messages" hidden>${messagesHtml}</section><section class="workspace-tab" data-workspace-panel="documents" hidden><article class="package-card ${workspace.package?.ready ? 'ready' : ''}"><p class="eyebrow">Transaction package</p><h3>${workspace.package?.ready ? 'Client-safe package ready' : 'Package is still being prepared'}</h3><p>${workspace.package?.ready ? 'All non-cancelled work and required completion records are available.' : 'The package becomes available after all work and required closeout documents are complete.'}</p>${workspace.package?.ready ? `<div class="package-actions"><a class="primary-button" href="${escapeHtml(workspace.package.pdfUrl)}">Summary PDF</a><a class="secondary-button" href="${escapeHtml(workspace.package.zipUrl)}">Full ZIP</a></div>` : ''}</article><section class="panel"><div class="panel-heading"><h3>Authorized files</h3></div>${documentsHtml}</section></section><section class="workspace-tab" data-workspace-panel="onboarding" hidden><section class="panel"><div class="panel-heading"><div><p class="eyebrow">White-glove onboarding</p><h3>Homeowner readiness</h3><p>${onboarding.completedCount || 0} of ${onboarding.totalCount || 0} steps complete. Private account and payment details remain hidden.</p></div>${onboarding.reminderAvailable ? '<button class="secondary-button" type="button" id="workspaceReminder">Send reminder</button>' : ''}</div><div class="onboarding-list">${(onboarding.steps || []).map(step => `<div class="onboarding-step ${step.complete ? 'complete' : ''}"><span aria-hidden="true">${step.complete ? '✓' : '○'}</span><strong>${escapeHtml(step.label)}</strong>${!step.complete && step.actionable ? '<small>Homeowner action needed</small>' : ''}</div>`).join('')}</div></section></section>`;
    const appointmentRows = (workspace.appointments || []).map(item => `<article class="list-row"><span><strong>${escapeHtml(item.service || 'Service appointment')}</strong><small>${escapeHtml(dateTime(item.startsAt))} · ${escapeHtml(statusName(item.status))}</small></span><span class="row-actions"><button class="text-button" type="button" data-calendar-title="${escapeHtml(item.service || 'Service appointment')}" data-calendar-start="${escapeHtml(item.startsAt)}" data-calendar-end="${escapeHtml(item.endsAt || item.startsAt)}">Add to calendar</button>${item.canRequestReschedule ? `<button class="text-button" type="button" data-order-action="reschedule" data-order-id="${escapeHtml(item.orderId)}">Request reschedule</button>` : ''}</span></article>`).join('');
    const pendingAppointmentRows = (workspace.appointmentRequests || []).map(item => `<article class="list-row"><span><strong>${escapeHtml(item.service || 'Requested appointment')}</strong><small>${escapeHtml(dateTime(item.startsAt))} · ${escapeHtml(statusName(item.status))}</small></span>${item.canCancel ? `<button class="text-button danger" type="button" data-appointment-request-cancel="${escapeHtml(item.id)}">Cancel request</button>` : ''}</article>`).join('');
    const access = workspace.accessManagement || {}; const permissionLabels = Object.entries(access.permissions || {}).filter(([, enabled]) => enabled).map(([name]) => statusName(name)).join(' · ');
    const schedulePanel = `<section class="workspace-tab" data-workspace-panel="schedule" hidden><section class="panel"><div class="panel-heading"><div><p class="eyebrow">Appointments and calendar</p><h3>Confirmed visits</h3></div></div>${appointmentRows || empty('No confirmed appointments')}</section><section class="panel"><div class="panel-heading"><h3>Pending scheduling requests</h3></div>${pendingAppointmentRows || empty('No pending scheduling requests')}</section></section>`;
    const accessPanel = `<section class="workspace-tab" data-workspace-panel="access" hidden><section class="panel"><div class="panel-heading"><div><p class="eyebrow">Homeowner-controlled access</p><h3>Access and permissions</h3><p>Access ends ${escapeHtml(date(access.accessEndsAt))}. The homeowner can revoke access at any time.</p></div>${pill(access.status || 'active', 'ready')}</div><div class="profile-facts"><div class="profile-fact"><span>Authorized scope</span><strong>${escapeHtml(permissionLabels || 'Status only')}</strong></div><div class="profile-fact"><span>Maximum extension</span><strong>${escapeHtml(date(access.maximumAccessEndsAt))}</strong></div></div>${access.pendingExtensionRequest ? `<div class="agent-access-state"><div><strong>Extension awaiting homeowner decision</strong><p>Requested through ${escapeHtml(date(access.pendingExtensionRequest.requestedEndsAt))} · ${escapeHtml(access.pendingExtensionRequest.reason)}</p></div><button class="secondary-button" type="button" data-access-extension-cancel="${escapeHtml(access.pendingExtensionRequest.id)}">Cancel request</button></div>` : access.canRequestExtension ? '<button class="secondary-button" type="button" data-access-extension-request>Request access extension</button>' : '<p class="form-note">No additional extension is available.</p>'}</section></section>`;
    const tabNav = element.transactionWorkspace.querySelector('.workspace-tabs'); tabNav.insertAdjacentHTML('beforeend', '<button type="button" data-workspace-tab="schedule">Schedule</button><button type="button" data-workspace-tab="access">Access</button>');
    element.transactionWorkspace.insertAdjacentHTML('beforeend', schedulePanel + accessPanel);
    if (workspace.package?.summaryReady && !workspace.package?.ready) { const packageCard = element.transactionWorkspace.querySelector('[data-workspace-panel="documents"] .package-card'); packageCard.querySelector('h3').textContent = 'Current transaction summary ready'; packageCard.querySelector('p:not(.eyebrow)').textContent = 'Download the current readiness, repair, risk, and work summary. The full ZIP becomes available after closeout.'; packageCard.insertAdjacentHTML('beforeend', `<div class="package-actions"><a class="primary-button" href="${escapeHtml(workspace.package.pdfUrl)}">Current summary PDF</a></div>`); }
  }

  async function submitRequest(event) {
    event.preventDefault(); element.requestError.hidden = true;
    const transactionId = element.requestTransaction.value;
    if (!transactionId) return;
    const files = [...(element.requestInspection.files || []), ...(element.requestSupporting.files || [])];
    if (files.some(file => file.size > 10 * 1024 * 1024)) { element.requestError.textContent = 'Each file must be 10 MB or smaller.'; element.requestError.hidden = false; return; }
    setBusy(element.requestSubmit, true, 'Submitting…');
    try {
      const formData = new FormData(element.requestForm);
      const created = await window.APIService.createAgentRequest(transactionId, formData, newKey());
      if (state.pendingRepairItemId && created.order?.id) { await window.APIService.updateAgentRepairItem(transactionId, state.pendingRepairItemId, { status: 'requested', orderId: created.order.id }); state.pendingRepairItemId = ''; }
      element.requestForm.reset(); updateRequestFiles(); syncRequestContext(); showToast('Service request submitted. The homeowner retains approval and payment control.'); await loadPortal({ preserveRoute: true });
    } catch (error) { element.requestError.textContent = error?.message || 'We could not submit this request.'; element.requestError.hidden = false; }
    finally { setBusy(element.requestSubmit, false); }
  }

  async function uploadTransactionDocument(event) {
    event.preventDefault(); element.documentUploadError.hidden = true;
    const transactionId = element.documentTransaction.value; const { file, validType, validSize } = updateDocumentUploadState();
    if (!transactionId) { element.documentUploadError.textContent = 'Select a transaction for this document.'; element.documentUploadError.hidden = false; element.documentTransaction.focus(); return; }
    if (!file) { element.documentUploadError.textContent = 'Choose a PDF or image to upload.'; element.documentUploadError.hidden = false; element.documentFile.focus(); return; }
    if (!validType) { element.documentUploadError.textContent = 'Choose a PDF, JPG, PNG, or WebP file.'; element.documentUploadError.hidden = false; return; }
    if (!validSize) { element.documentUploadError.textContent = 'The file must be 10 MB or smaller.'; element.documentUploadError.hidden = false; return; }
    setBusy(element.documentUploadSubmit, true, 'Uploading…');
    try { const formData = new FormData(); formData.append('document', file); if (element.documentReplace.value) formData.append('replaceDocumentId', element.documentReplace.value); const result = await window.APIService.uploadAgentTransactionDocument(transactionId, formData); element.documentUploadForm.reset(); updateDocumentUploadState(); if (['draft','not_configured','failed'].includes(result.extraction?.status)) openExtractionReview(transactionId, result.document.id, result.extraction.items || []); showToast(result.extraction?.status === 'draft' ? 'Document uploaded. Review the extraction draft before using it.' : ['not_configured','failed'].includes(result.extraction?.status) ? 'Document uploaded. Enter the inspection findings manually.' : 'Document uploaded securely.'); await loadPortal({ preserveRoute: true }); }
    catch (error) { element.documentUploadError.textContent = error?.message || 'Could not upload the document.'; element.documentUploadError.hidden = false; }
    finally { setBusy(element.documentUploadSubmit, false); }
  }

  function openExtractionReview(transactionId, documentId, items) {
    state.extractionReview = { transactionId, documentId };
    element.extractionItemList.innerHTML = (items.length ? items : [{}]).map((item, index) => `<fieldset data-extraction-item><legend>Finding ${index + 1}</legend><label>Category<input name="category" maxlength="120" value="${escapeHtml(item.category || '')}"></label><label>Finding<textarea name="summary" maxlength="1000" rows="3" required>${escapeHtml(item.summary || '')}</textarea></label><input name="confidence" type="hidden" value="${escapeHtml(item.confidence ?? '')}"></fieldset>`).join('');
    element.extractionReviewError.hidden = true; element.extractionDialog.showModal();
  }

  async function saveExtractionReview(event) {
    event.preventDefault(); if (!state.extractionReview) return; const button = event.submitter; setBusy(button, true, 'Saving…');
    try { const items = [...element.extractionItemList.querySelectorAll('[data-extraction-item]')].map(fieldset => ({ category: fieldset.querySelector('[name="category"]').value, summary: fieldset.querySelector('[name="summary"]').value, confidence: fieldset.querySelector('[name="confidence"]').value })); await window.APIService.reviewAgentDocumentExtraction(state.extractionReview.transactionId, state.extractionReview.documentId, items); state.extractionReview = null; element.extractionDialog.close(); showToast('Inspection findings reviewed and saved.'); }
    catch (error) { element.extractionReviewError.textContent = error?.message || 'Could not save the reviewed findings.'; element.extractionReviewError.hidden = false; }
    finally { setBusy(button, false); }
  }

  async function requestAvailability() {
    if (!state.guidanceSlotId || !element.requestTransaction.value) return;
    const button = byId('requestAvailabilityButton'); setBusy(button, true, 'Requesting…');
    try { await window.APIService.requestAgentAvailability(element.requestTransaction.value, state.guidanceSlotId); showToast('Scheduling request sent to SMPLfix for confirmation.'); state.guidanceSlotId = ''; await loadRequestGuidance(); }
    catch (error) { showToast(error?.message || 'Could not request this scheduling window.'); }
    finally { if (button?.isConnected) setBusy(button, false); }
  }

  async function loadMoreNotifications() {
    if (!state.notificationCursor) return; setBusy(element.loadMoreNotifications, true, 'Loading…');
    try { const payload = await window.APIService.getAgentNotificationsPage({ cursor: state.notificationCursor, unread: state.notificationFilter === 'unread' }); state.notifications.push(...list(payload).filter(item => !state.notifications.some(existing => key(existing.id) === key(item.id)))); state.notificationCursor = payload.nextCursor || null; state.unreadCount = Number(payload.unreadCount ?? state.unreadCount); renderNotifications(); }
    catch (error) { showToast(error?.message || 'Could not load more notifications.'); }
    finally { setBusy(element.loadMoreNotifications, false); }
  }

  async function markAllNotificationsRead() {
    setBusy(element.markAllNotificationsRead, true, 'Updating…'); try { await window.APIService.readAllAgentNotifications(); state.notifications.forEach(item => { item.isRead = true; }); state.unreadCount = 0; renderNotifications(); } catch (error) { showToast(error?.message || 'Could not update notifications.'); } finally { setBusy(element.markAllNotificationsRead, false); }
  }

  function renderNotificationPreferences() {
    const preferences = state.notificationPreferences || { portalEnabled: true, emailEnabled: true, categories: {} }; element.preferencePortal.checked = preferences.portalEnabled !== false; element.preferenceEmail.checked = preferences.emailEnabled !== false;
    document.querySelectorAll('[data-notification-category]').forEach(input => { input.checked = preferences.categories?.[input.dataset.notificationCategory] !== false; });
  }

  async function saveNotificationPreferences(event) {
    event.preventDefault(); const button = event.submitter; setBusy(button, true, 'Saving…');
    try { const categories = {}; document.querySelectorAll('[data-notification-category]').forEach(input => { categories[input.dataset.notificationCategory] = input.checked; }); const payload = await window.APIService.updateAgentNotificationPreferences({ emailEnabled: element.preferenceEmail.checked, portalEnabled: element.preferencePortal.checked, categories, dashboardWidgets: overviewWidgetPreferences() }); state.notificationPreferences = payload.preferences; showToast('Notification preferences saved.'); }
    catch (error) { showToast(error?.message || 'Could not save notification preferences.'); }
    finally { setBusy(button, false); }
  }

  async function markNotificationRead(id) {
    const item = state.notifications.find(notification => key(notification.id) === key(id));
    try {
      if (item && !item.isRead) {
        await window.APIService.readAgentNotification(id);
        item.isRead = true;
        state.unreadCount = Math.max(0, state.unreadCount - 1);
        renderNotifications();
      }
      const transactionMatch = String(item?.actionUrl || '').match(/^#transactions\/([^/?#]+)$/);
      if (transactionMatch) await showTransaction(decodeURIComponent(transactionMatch[1]));
      else if (item?.actionUrl === '#transactions') navigate('transactions');
    } catch (error) { showToast(error?.message || 'Could not update the notification.'); }
  }

  async function acceptInvitationFromFragment() {
    const params = new URLSearchParams(location.hash.slice(1)); const token = params.get('invitation');
    if (!token) return false;
    await window.APIService.acceptAgentInvitation(token);
    history.replaceState(null, '', '#overview'); showToast('Invitation accepted. The property is now in your portfolio.'); return true;
  }

  async function loadPortal(options = {}) {
    element.loading.hidden = false; element.error.hidden = true; element.content.hidden = true; element.expired.hidden = true;
    try {
      await window.AuthReady;
      if (window.AuthSession?.user?.role !== 'real_estate_agent') throw Object.assign(new Error('This portal is available to real estate agents only.'), { status: 403 });
      await acceptInvitationFromFragment();
      const results = await Promise.allSettled([
        window.APIService.getAgentProfile(), window.APIService.getAgentOverview(), window.APIService.getAgentPortfolio(), window.APIService.getAgentTransactionHistory(), window.APIService.getAgentOrders(), window.APIService.getAgentReferrals(), window.APIService.getAgentNotifications(), window.APIService.getAgentNotificationPreferences(), window.APIService.getAgentClientInvitations({ status: state.invitationFilter }), window.APIService.getAgentClientInvitationProperties()
      ]);
      if (results[0].status === 'rejected') throw results[0].reason;
      const value = (index, fallback) => results[index].status === 'fulfilled' ? results[index].value : fallback;
      const profilePayload = value(0, {}); const overviewPayload = value(1, { summary: {}, quickActions: [], setupProgress: { steps: [] }, activity: [] }); const portfolioPayload = value(2, { data: [], summary: {} }); const historyPayload = value(3, { data: [] }); const orderPayload = value(4, { data: [] }); const referralPayload = value(5, { data: [], totals: {}, rewards: [] }); const notificationPayload = value(6, { data: [] }); const preferencePayload = value(7, { preferences: null }); const invitationPayload = value(8, { data: [] }); const invitationPropertyPayload = value(9, { data: [] });
      state.profile = profilePayload.agent || {}; state.overview = overviewPayload; state.portfolio = list(portfolioPayload); state.portfolioSummary = portfolioPayload.summary || {}; state.archivedTransactions = list(historyPayload); state.historyCursor = historyPayload.nextCursor || null; state.orders = list(orderPayload); state.orderCursor = orderPayload.nextCursor || null; state.activity = overviewPayload.activity || []; state.referrals = list(referralPayload); state.referralTotals = referralPayload.totals || {}; state.referralRewards = referralPayload.rewards || []; state.referralCode = referralPayload.referralCode || state.profile.referralCode || ''; state.notifications = list(notificationPayload); state.notificationCursor = notificationPayload.nextCursor || null; state.notificationPreferences = preferencePayload.preferences || null; state.invitations = list(invitationPayload); state.invitationCursor = invitationPayload.nextCursor || null; state.invitationProperties = list(invitationPropertyPayload); state.unreadCount = Number(overviewPayload.unreadNotificationCount ?? notificationPayload.unreadCount ?? 0);
      const failedSections = results.slice(1).filter(result => result.status === 'rejected').length; if (failedSections) showToast(`${failedSections} portal section${failedSections === 1 ? '' : 's'} could not refresh. Available sections remain usable.`);
      element.sidebarAgentName.textContent = state.profile.displayName || 'Agent'; element.sidebarBrokerage.textContent = state.profile.brokerageName || 'Real estate portal'; element.agentAvatar.textContent = initials(state.profile.displayName); element.welcomeName.textContent = String(state.profile.displayName || 'Agent').split(/\s+/)[0];
      renderAll(); renderNotificationPreferences(); scheduleOverviewRefresh(); connectPortalEvents(); element.loading.hidden = true; element.content.hidden = false;
      const hashRoute = location.hash.slice(1); const transactionMatch = hashRoute.match(/^transactions\/([a-f0-9]{24})$/i);
      const initial = options.preserveRoute ? state.route : (transactionMatch ? 'transaction-detail' : ROUTES.has(hashRoute) ? hashRoute : 'overview');
      navigate(initial, { skipHash: transactionMatch || initial === 'transaction-detail', focus: false });
      if (transactionMatch) await showTransaction(transactionMatch[1]);
      if (!sessionStorage.getItem('smplfix-agent-onboarding-seen')) { sessionStorage.setItem('smplfix-agent-onboarding-seen', '1'); window.APIService.updateAgentOnboarding('viewed').catch(() => {}); }
    } catch (error) {
      element.loading.hidden = true; element.error.hidden = false; element.portalErrorMessage.textContent = error?.status === 403 ? 'Your signed-in account does not have access to the Real Estate Agent Portal.' : (error?.message || 'Try again in a moment.');
    }
  }

  function downloadCalendarEvent(button) {
    const format = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const cleanCalendar = value => String(value || '').replace(/[\\;,\n]/g, match => `\\${match}`);
    const start = new Date(button.dataset.calendarStart); const end = new Date(button.dataset.calendarEnd || button.dataset.calendarStart);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return showToast('This appointment does not have a valid calendar time.');
    const content = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SMPLfix//Agent Portal//EN', 'BEGIN:VEVENT', `UID:${Date.now()}@smplfix`, `DTSTAMP:${format(new Date())}`, `DTSTART:${format(start)}`, `DTEND:${format(end)}`, `SUMMARY:${cleanCalendar(button.dataset.calendarTitle || 'SMPLfix appointment')}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' })); const link = document.createElement('a');
    link.href = url; link.download = 'smplfix-appointment.ics'; link.click(); URL.revokeObjectURL(url);
  }

  function bind() {
    ['offlineBanner', 'agentSidebar', 'sidebarScrim', 'menuButton', 'sidebarClose', 'agentMain', 'portalLoading', 'portalError', 'portalErrorMessage', 'expiredState', 'accessStateEyebrow', 'accessStateTitle', 'accessStateMessage', 'accessStateInvite', 'profileAttention', 'profileAttentionMessage', 'portalContent', 'routeTitle', 'globalSearch', 'notificationBadge', 'overviewMetrics', 'overviewUpdated', 'overviewRefresh', 'overviewStale', 'overviewRange', 'overviewCustomizeButton', 'overviewWidgetControls', 'overviewStarter', 'overviewQuickActions', 'overviewSetup', 'overviewSetupSummary', 'overviewSetupSteps', 'overviewReferralSnapshot', 'priorityList', 'closingSoonList', 'appointmentList', 'openItemsList', 'activityList', 'portfolioMetrics', 'portfolioFilter', 'portfolioSort', 'portfolioResultCount', 'portfolioExport', 'portfolioList', 'portfolioEmpty', 'invitationFilter', 'invitationList', 'invitationEmpty', 'loadMoreInvitations', 'openInviteButton', 'inviteDialog', 'closeInviteDialog', 'cancelInviteButton', 'inviteForm', 'inviteName', 'inviteEmail', 'invitePropertyMode', 'inviteExistingField', 'inviteExistingProperty', 'invitePropertyFields', 'invitePropertyLabel', 'inviteAddress', 'inviteCity', 'inviteState', 'invitePostal', 'invitePropertyType', 'inviteTransactionLabel', 'inviteCloseDate', 'inviteView', 'inviteRequest', 'inviteDocuments', 'inviteUpload', 'inviteMessage', 'inviteDelivery', 'inviteError', 'inviteSubmit', 'extractionDialog', 'closeExtractionDialog', 'cancelExtractionReview', 'extractionReviewForm', 'extractionItemList', 'extractionReviewError', 'transactionFilter', 'transactionList', 'transactionEmpty', 'archivedTransactionList', 'transactionWorkspaceBack', 'transactionWorkspace', 'requestForm', 'requestTransaction', 'requestPropertySummary', 'requestService', 'requestDescription', 'requestUrgency', 'requestDeadline', 'requestTiming', 'requestAccess', 'requestInspection', 'requestSupporting', 'requestFileSummary', 'requestGuidance', 'requestError', 'requestSubmit', 'requestList', 'messageOrder', 'messageList', 'messageForm', 'messageBody', 'messageError', 'messageSubmit', 'documentUploadForm', 'documentTransaction', 'documentFile', 'documentUploadError', 'documentUploadSubmit', 'packageList', 'documentList', 'documentEmpty', 'referralMetrics', 'referralProgram', 'referralList', 'notificationFilter', 'markAllNotificationsRead', 'loadMoreNotifications', 'notificationList', 'notificationEmpty', 'profileCard', 'agentProfileForm', 'profileFirstName', 'profileLastName', 'profileEmail', 'profilePhone', 'profileBrokerage', 'profileLicense', 'profileReferralCode', 'profileRole', 'profileCompletionBadge', 'profileFormError', 'profileSaveButton', 'notificationPreferencesForm', 'preferenceEmail', 'retryButton', 'logoutButton', 'toast', 'sidebarAgentName', 'sidebarBrokerage', 'agentAvatar', 'welcomeName'].forEach(id => { element[id.replace(/^agentMain$/, 'main').replace(/^agentSidebar$/, 'sidebar').replace(/^sidebarScrim$/, 'scrim').replace(/^portalLoading$/, 'loading').replace(/^portalError$/, 'error').replace(/^portalContent$/, 'content').replace(/^expiredState$/, 'expired')] = byId(id); });
    element.overviewUploadInspection = byId('overviewUploadInspection'); element.documentReplace = byId('documentReplace'); element.documentFileName = byId('documentFileName'); element.documentFileMeta = byId('documentFileMeta'); element.preferencePortal = byId('preferencePortal'); element.extractionAddItem = byId('extractionAddItem'); element.loadMoreArchivedTransactions = byId('loadMoreArchivedTransactions'); element.requestFilter = byId('requestFilter'); element.loadMoreRequests = byId('loadMoreRequests'); element.copyReferralCode = byId('copyReferralCode'); element.referralExport = byId('referralExport'); element.agentPasswordForm = byId('agentPasswordForm'); element.currentPassword = byId('currentPassword'); element.newPassword = byId('newPassword'); element.confirmPassword = byId('confirmPassword'); element.passwordFormError = byId('passwordFormError'); element.passwordSaveButton = byId('passwordSaveButton');
    document.querySelectorAll('[data-secure-input]').forEach(input => { input.type = 'password'; });
    document.querySelectorAll('[data-route]').forEach(link => link.addEventListener('click', event => { event.preventDefault(); navigate(link.dataset.route); }));
    document.querySelectorAll('[data-route-button]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.routeButton)));
    element.menuButton.addEventListener('click', openSidebar); element.sidebarClose.addEventListener('click', closeSidebar); element.scrim.addEventListener('click', closeSidebar);
    let agentGlobalSearchTimer = null;
    element.globalSearch.addEventListener('input', () => {
      clearTimeout(agentGlobalSearchTimer);
      agentGlobalSearchTimer = setTimeout(() => {
        state.query = element.globalSearch.value.trim().toLowerCase();
        renderAll();
      }, 250);
    });
    element.profileAttention.addEventListener('click', () => navigate('account')); element.agentProfileForm.addEventListener('submit', saveAgentProfile); element.agentPasswordForm.addEventListener('submit', changeAgentPassword);
    element.overviewRefresh.addEventListener('click', () => refreshOverview({ manual: true }).catch(error => showToast(error?.message || 'Could not refresh the overview.')));
    element.overviewRange.addEventListener('change', () => { state.overviewRange = element.overviewRange.value; renderOverview(); });
    element.overviewCustomizeButton.addEventListener('click', () => { const open = element.overviewWidgetControls.hidden; element.overviewWidgetControls.hidden = !open; element.overviewCustomizeButton.setAttribute('aria-expanded', String(open)); });
    element.overviewWidgetControls.addEventListener('change', event => { const toggle = event.target.closest('[data-overview-widget-toggle]'); if (!toggle) return; const preferences = overviewWidgetPreferences(); preferences[toggle.dataset.overviewWidgetToggle] = toggle.checked; state.notificationPreferences = { ...(state.notificationPreferences || {}), dashboardWidgets: preferences }; try { localStorage.setItem('smplfix-agent-overview-widgets', JSON.stringify(preferences)); } catch {} window.APIService.updateAgentNotificationPreferences({ dashboardWidgets: preferences }).catch(() => {}); applyOverviewWidgetPreferences(); });
    element.transactionFilter.addEventListener('change', () => { state.transactionFilter = element.transactionFilter.value; renderTransactions(); });
    element.portfolioFilter.addEventListener('change', () => { state.portfolioFilter = element.portfolioFilter.value; renderPortfolio(); }); element.portfolioSort.addEventListener('change', () => { state.portfolioSort = element.portfolioSort.value; renderPortfolio(); }); element.portfolioExport.addEventListener('click', exportPortfolioSummary);
    element.invitationFilter.addEventListener('change', () => { state.invitationFilter = element.invitationFilter.value; reloadInvitations(); });
    element.openInviteButton.addEventListener('click', openInviteDialog); element.accessStateInvite.addEventListener('click', () => { if (element.accessStateInvite.dataset.action === 'portfolio') navigate('portfolio'); else openInviteDialog(); }); element.closeInviteDialog.addEventListener('click', () => element.inviteDialog.close()); element.cancelInviteButton.addEventListener('click', () => element.inviteDialog.close());
    element.invitePropertyMode.addEventListener('change', setPropertyMode); element.inviteForm.addEventListener('submit', submitInvitation);
    element.requestForm.addEventListener('submit', submitRequest); element.requestTransaction.addEventListener('change', syncRequestContext); element.requestService.addEventListener('change', loadRequestGuidance); element.requestInspection.addEventListener('change', updateRequestFiles); element.requestSupporting.addEventListener('change', updateRequestFiles); element.requestFilter.addEventListener('change', () => { state.requestFilter = element.requestFilter.value; renderRequests(); }); element.messageOrder.addEventListener('change', loadMessages); element.messageForm.addEventListener('submit', submitMessage); element.retryButton.addEventListener('click', () => loadPortal({ preserveRoute: true }));
    element.documentUploadForm.addEventListener('submit', uploadTransactionDocument); element.documentTransaction.addEventListener('change', syncDocumentReplacementOptions); element.documentFile.addEventListener('change', () => { element.documentUploadError.hidden = true; updateDocumentUploadState(); }); element.loadMoreInvitations.addEventListener('click', loadMoreInvitations); element.loadMoreArchivedTransactions.addEventListener('click', loadMoreArchivedTransactions); element.loadMoreRequests.addEventListener('click', loadMoreRequests); element.copyReferralCode.addEventListener('click', copyReferralCode); element.referralExport.addEventListener('click', exportReferralSummary); element.loadMoreNotifications.addEventListener('click', loadMoreNotifications); element.markAllNotificationsRead.addEventListener('click', markAllNotificationsRead); element.notificationFilter.addEventListener('change', () => { state.notificationFilter = element.notificationFilter.value; renderNotifications(); }); element.notificationPreferencesForm.addEventListener('submit', saveNotificationPreferences);
    element.extractionReviewForm.addEventListener('submit', saveExtractionReview); element.closeExtractionDialog.addEventListener('click', () => element.extractionDialog.close()); element.cancelExtractionReview.addEventListener('click', () => element.extractionDialog.close());
    element.extractionAddItem.addEventListener('click', () => { const index = element.extractionItemList.querySelectorAll('[data-extraction-item]').length; if (index >= 100) return; element.extractionItemList.insertAdjacentHTML('beforeend', `<fieldset data-extraction-item><legend>Finding ${index + 1}</legend><label>Category<input name="category" maxlength="120"></label><label>Finding<textarea name="summary" maxlength="1000" rows="3" required></textarea></label><input name="confidence" type="hidden"></fieldset>`); });
    document.addEventListener('click', async event => {
      const addRepair = event.target.closest('[data-repair-add]'); const editRepair = event.target.closest('[data-repair-edit]'); const deleteRepair = event.target.closest('[data-repair-delete]'); const requestRepair = event.target.closest('[data-repair-request]'); const addChecklist = event.target.closest('[data-add-checklist]'); const acknowledgeRisk = event.target.closest('[data-risk-acknowledge]'); const cancelAppointment = event.target.closest('[data-appointment-request-cancel]'); const requestExtension = event.target.closest('[data-access-extension-request]'); const cancelExtension = event.target.closest('[data-access-extension-cancel]');
      if (!addRepair && !editRepair && !deleteRepair && !requestRepair && !addChecklist && !acknowledgeRisk && !cancelAppointment && !requestExtension && !cancelExtension) return;
      const button = addRepair || editRepair || deleteRepair || requestRepair || addChecklist || acknowledgeRisk || cancelAppointment || requestExtension || cancelExtension;
      try {
        if (requestRepair) { const item = state.workspace?.closingPlan?.repairItems?.find(row => key(row.id) === key(requestRepair.dataset.repairRequest)); if (!item) return; state.pendingRepairItemId = item.id; navigate('requests'); element.requestTransaction.value = state.workspaceTransactionId; syncRequestContext(); element.requestDescription.value = item.summary; if ([...element.requestService.options].some(option => normalize(option.value) === normalize(item.category))) element.requestService.value = [...element.requestService.options].find(option => normalize(option.value) === normalize(item.category)).value; showToast('Repair finding added to the service request. Submit to link the work item.'); return; }
        if (addRepair) { const summary = window.prompt('Describe the inspection finding:'); if (!summary) return; const category = window.prompt('Category (for example Plumbing or Electrical):') || 'Inspection finding'; const priority = (window.prompt('Priority: low, medium, high, or critical', 'medium') || 'medium').toLowerCase(); const dueAt = window.prompt('Due date (YYYY-MM-DD), or leave blank:') || ''; setBusy(button, true, 'Adding…'); await window.APIService.createAgentRepairItem(state.workspaceTransactionId, { summary, category, priority, dueAt: dueAt || undefined }); }
        if (editRepair) { const item = state.workspace?.closingPlan?.repairItems?.find(row => key(row.id) === key(editRepair.dataset.repairEdit)); if (!item) return; const summary = window.prompt('Update the finding:', item.summary); if (!summary) return; const category = window.prompt('Update the category:', item.category || '') || item.category; const priority = (window.prompt('Priority: low, medium, high, or critical', item.priority || 'medium') || item.priority).toLowerCase(); const dueAt = window.prompt('Due date (YYYY-MM-DD), or leave unchanged:', item.dueAt ? new Date(item.dueAt).toISOString().slice(0, 10) : '') || undefined; setBusy(button, true, 'Saving…'); await window.APIService.updateAgentRepairItem(state.workspaceTransactionId, item.id, { status: item.status, summary, category, priority, dueAt }); }
        if (deleteRepair) { if (!window.confirm('Delete this unlinked repair finding?')) return; setBusy(button, true, 'Deleting…'); await window.APIService.deleteAgentRepairItem(state.workspaceTransactionId, deleteRepair.dataset.repairDelete); }
        if (addChecklist) { const label = window.prompt('Checklist item:'); if (!label) return; const dueAt = window.prompt('Due date (YYYY-MM-DD), or leave blank:') || undefined; const checklistKey = `custom_${Date.now()}`; setBusy(button, true, 'Adding…'); await window.APIService.updateAgentClosingChecklist(state.workspaceTransactionId, checklistKey, { label, dueAt, required: true, status: 'pending' }); }
        if (acknowledgeRisk) { setBusy(button, true, 'Acknowledging…'); await window.APIService.acknowledgeAgentTransactionRisk(state.workspaceTransactionId); }
        if (cancelAppointment) { if (!window.confirm('Cancel this pending appointment request?')) return; setBusy(button, true, 'Cancelling…'); await window.APIService.cancelAgentAvailabilityRequest(cancelAppointment.dataset.appointmentRequestCancel, 'Cancelled from transaction schedule'); }
        if (requestExtension) { const access = state.workspace?.accessManagement || {}; const suggested = access.accessEndsAt ? new Date(new Date(access.accessEndsAt).getTime() + 7 * 86400000).toISOString().slice(0, 10) : ''; const requestedEndsAt = window.prompt(`Requested access end date (maximum ${date(access.maximumAccessEndsAt)}):`, suggested); if (!requestedEndsAt) return; const reason = window.prompt('Why is additional transaction access needed?'); if (!reason) return; setBusy(button, true, 'Requesting…'); await window.APIService.requestAgentAccessExtension(state.workspaceTransactionId, { requestedEndsAt: new Date(`${requestedEndsAt}T07:00:00.000Z`).toISOString(), reason }); }
        if (cancelExtension) { if (!window.confirm('Cancel the pending access extension request?')) return; setBusy(button, true, 'Cancelling…'); await window.APIService.cancelAgentAccessExtension(state.workspaceTransactionId, cancelExtension.dataset.accessExtensionCancel, 'Cancelled from agent portal'); }
        await showTransaction(state.workspaceTransactionId); showToast(addRepair ? 'Repair finding added.' : editRepair ? 'Repair finding updated.' : deleteRepair ? 'Repair finding deleted.' : addChecklist ? 'Checklist item added.' : acknowledgeRisk ? 'Closing risk acknowledged.' : cancelAppointment ? 'Appointment request cancelled.' : requestExtension ? 'Extension request sent to the homeowner.' : 'Extension request cancelled.');
      } catch (error) { showToast(error?.message || 'Could not complete this transaction update.'); } finally { if (button?.isConnected) setBusy(button, false); }
    });
    document.addEventListener('click', event => { const requestMessage = event.target.closest('[data-request-message]'); if (!requestMessage) return; navigate('requests'); element.messageOrder.value = requestMessage.dataset.requestMessage; loadMessages(); });
    document.addEventListener('click', async event => { if (event.target.id === 'requestAvailabilityButton') requestAvailability(); const metricRoute = event.target.closest('[data-metric-route]'); if (metricRoute) navigate(metricRoute.dataset.metricRoute); const calendarAction = event.target.closest('[data-calendar-start]'); if (calendarAction) downloadCalendarEvent(calendarAction); const overviewAction = event.target.closest('[data-overview-kind]'); if (overviewAction && !overviewAction.disabled) { const kind = overviewAction.dataset.overviewKind; if (kind === 'invite') openInviteDialog(); else if (kind === 'route') navigate(overviewAction.dataset.overviewRoute || 'overview'); else if (kind === 'copy_referral') { try { await navigator.clipboard.writeText(state.referralCode || state.profile?.referralCode || ''); showToast('Referral code copied.'); } catch { showToast('Could not copy the referral code.'); } } else if (kind === 'transaction' && overviewAction.dataset.overviewTransaction) showTransaction(overviewAction.dataset.overviewTransaction); else if (kind === 'message') { navigate('requests'); if (overviewAction.dataset.overviewOrder) { element.messageOrder.value = overviewAction.dataset.overviewOrder; loadMessages(); } } } const portfolioRequest = event.target.closest('[data-portfolio-request]'); if (portfolioRequest) { navigate('requests'); element.requestTransaction.value = portfolioRequest.dataset.portfolioRequest; syncRequestContext(); } const portfolioDocument = event.target.closest('[data-portfolio-document]'); if (portfolioDocument) { navigate('documents'); element.documentTransaction.value = portfolioDocument.dataset.portfolioDocument; syncDocumentReplacementOptions(); element.documentFile.focus(); } const transaction = event.target.closest('[data-transaction-id]'); if (transaction) showTransaction(transaction.dataset.transactionId); const notification = event.target.closest('[data-notification-id]'); if (notification) markNotificationRead(notification.dataset.notificationId); const resend = event.target.closest('[data-invitation-resend]'); if (resend) resendInvitation(resend.dataset.invitationResend, resend); const revoke = event.target.closest('[data-invitation-revoke]'); if (revoke) revokeInvitation(revoke.dataset.invitationRevoke, revoke); const packageButton = event.target.closest('[data-package-load]'); if (packageButton) loadTransactionPackage(packageButton.dataset.packageLoad, packageButton); const tab = event.target.closest('[data-workspace-tab]'); if (tab) { document.querySelectorAll('[data-workspace-tab]').forEach(item => item.classList.toggle('is-active', item === tab)); document.querySelectorAll('[data-workspace-panel]').forEach(panel => { const active = panel.dataset.workspacePanel === tab.dataset.workspaceTab; panel.hidden = !active; panel.classList.toggle('is-active', active); }); } const request = event.target.closest('[data-workspace-request]'); if (request) { navigate('requests'); element.requestTransaction.value = request.dataset.workspaceRequest; syncRequestContext(); } if (event.target.id === 'workspaceReminder') { setBusy(event.target, true, 'Sending…'); try { await window.APIService.remindAgentTransactionHomeowner(state.workspaceTransactionId); showToast('Homeowner reminder sent.'); } catch (error) { showToast(error?.message || 'Could not send the reminder.'); } finally { setBusy(event.target, false); } } });
    document.addEventListener('click', async event => {
      const archive = event.target.closest('[data-document-archive]'); const checklist = event.target.closest('[data-checklist-key]'); const repair = event.target.closest('[data-repair-item]'); const orderAction = event.target.closest('[data-order-action]'); const availability = event.target.closest('[data-overview-kind="availability_cancel"]');
      if (!archive && !checklist && !repair && !orderAction && !availability) return;
      const button = archive || checklist || repair || orderAction || availability;
      if (button.disabled) return;
      const checklistButtons = checklist ? [...checklist.closest('.closing-checklist-item').querySelectorAll('button')] : [];
      checklistButtons.forEach(control => { if (control !== button) control.disabled = true; });
      setBusy(button, true, 'Saving…');
      try {
        if (archive) { if (!window.confirm('Archive this document? It remains retained for audit history.')) return; await window.APIService.archiveAgentTransactionDocument(archive.dataset.documentTransaction, archive.dataset.documentArchive, 'Archived from the agent portal'); await loadPortal({ preserveRoute: true }); showToast('Document archived.'); }
        if (checklist) { const note = checklist.dataset.checklistStatus === 'waived' ? (window.prompt('Why is this checklist item being waived?') || '') : ''; if (checklist.dataset.checklistStatus === 'waived' && !note) return; await window.APIService.updateAgentClosingChecklist(state.workspaceTransactionId, checklist.dataset.checklistKey, { status: checklist.dataset.checklistStatus, note }); await showTransaction(state.workspaceTransactionId); showToast('Closing checklist updated.'); }
        if (repair) { const resolutionNote = ['resolved','waived'].includes(repair.dataset.repairStatus) ? (window.prompt('Add a resolution note:') || '') : ''; await window.APIService.updateAgentRepairItem(state.workspaceTransactionId, repair.dataset.repairItem, { status: repair.dataset.repairStatus, resolutionNote }); await showTransaction(state.workspaceTransactionId); showToast('Repair item updated.'); }
        if (orderAction) { const action = orderAction.dataset.orderAction; const value = window.prompt(action === 'reschedule' ? 'Enter preferred timing:' : action === 'amend' ? 'Enter the updated scope of work:' : 'Enter the reason for cancellation:'); if (!value) return; const payload = action === 'reschedule' ? { action, preferredTiming: value } : action === 'amend' ? { action, description: value } : { action, reason: value }; await window.APIService.updateAgentOrderRequest(orderAction.dataset.orderId, payload); await showTransaction(state.workspaceTransactionId); showToast(action === 'reschedule' ? 'Reschedule request sent.' : action === 'amend' ? 'Service request updated.' : 'Cancellation request sent.'); }
        if (availability) { if (!window.confirm('Cancel this appointment request?')) return; await window.APIService.cancelAgentAvailabilityRequest(availability.dataset.overviewRequest, 'Cancelled from the agent overview'); await refreshOverview({ manual: true }); showToast('Appointment request cancelled.'); }
      } catch (error) { showToast(error?.message || 'Could not save the update.'); } finally { if (button?.isConnected) setBusy(button, false); checklistButtons.forEach(control => { if (control.isConnected) control.disabled = false; }); }
    });
    document.addEventListener('submit', async event => { const form = event.target.closest('[data-workspace-message-form]'); if (!form) return; event.preventDefault(); const button = form.querySelector('button'); setBusy(button, true, 'Sending…'); try { await window.APIService.sendAgentMessage(form.dataset.workspaceMessageForm, form.elements.body.value); await showTransaction(state.workspaceTransactionId); showToast('Message sent and logged to the work item.'); } catch (error) { showToast(error?.message || 'Could not send the message.'); } finally { if (button?.isConnected) setBusy(button, false); } });
    element.transactionWorkspaceBack.addEventListener('click', () => { state.workspace = null; state.workspaceTransactionId = ''; navigate('transactions'); });
    element.inviteDialog.addEventListener('click', event => { if (event.target === element.inviteDialog) element.inviteDialog.close(); });
    element.logoutButton.addEventListener('click', async () => { try { await window.APIService.logout(); } finally { window.location.replace('/pages/login.html'); } });
    window.addEventListener('hashchange', () => { const route = location.hash.slice(1); const match = route.match(/^transactions\/([a-f0-9]{24})$/i); if (match) showTransaction(match[1]); else if (ROUTES.has(route)) navigate(route, { skipHash: true }); });
    window.addEventListener('online', () => { setOffline(false); loadPortal({ preserveRoute: true }); }); window.addEventListener('offline', () => setOffline(true)); setOffline(!navigator.onLine);
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(overviewTimer); else refreshOverview().catch(() => {}); });
    const hour = new Date().getHours(); byId('dayPeriod').textContent = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  }

  document.addEventListener('DOMContentLoaded', () => { bind(); loadPortal(); });
  window.AgentPortal = { state, loadPortal, navigate, __test: { completed, escapeHtml, isRisk, normalize, readiness } };
})();
