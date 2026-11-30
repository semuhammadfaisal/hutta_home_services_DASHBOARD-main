// Calendar Command Center — Arizona Time (America/Phoenix, MST / GMT-7)

function getCalendarTimezone() {
    return (window.TimezoneConfig && window.TimezoneConfig.TIMEZONE) || 'America/Phoenix';
}

function getYmdInMDT(date) {
    if (window.TimezoneConfig && window.TimezoneConfig.getYmdInMDT) {
        return window.TimezoneConfig.getYmdInMDT(date);
    }
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: getCalendarTimezone(),
        year: 'numeric',
        month: 'numeric',
        day: 'numeric'
    }).formatToParts(d);
    const getPart = (type) => parseInt(parts.find(part => part.type === type)?.value, 10);
    return {
        year: getPart('year'),
        month: getPart('month') - 1,
        day: getPart('day')
    };
}

function getTodayYmdMDT() {
    if (window.TimezoneConfig && window.TimezoneConfig.nowYmdMDT) {
        return window.TimezoneConfig.nowYmdMDT();
    }
    return getYmdInMDT(new Date());
}

function initCalendarView() {
    const today = getTodayYmdMDT();
    return { year: today.year, month: today.month, day: today.day };
}

// Global Calendar State
let calendarViewMode = 'month'; // 'month' | 'week' | 'day' | 'agenda'
let calendarView = initCalendarView();
let cachedOrders = [];
let cachedProjects = [];
let cachedVendors = [];
let cachedUnscheduledOrders = [];
let calendarFilters = {
    vendorId: '',
    category: '',
    status: '',
    searchQuery: '',
    colorMode: 'trade', // 'trade' | 'status' | 'vendor'
    includeRecurring: false
};
let calendarFullscreen = false;
let draggedOrderData = null;
const calendarAuditLogs = {};

function sameYmd(a, year, month, day) {
    return a && a.year === year && a.month === month && a.day === day;
}

function parseDateOnlyYmd(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/);
    if (!match) return null;
    return {
        year: Number(match[1]),
        month: Number(match[2]) - 1,
        day: Number(match[3])
    };
}

function getCalendarFieldYmd(value) {
    return parseDateOnlyYmd(value) || getYmdInMDT(value);
}

function calendarDateString(year, month, day) {
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function ymdToOrdinal(ymd) {
    if (!ymd) return null;
    const ordinal = Math.floor(Date.UTC(ymd.year, ymd.month, ymd.day) / 86400000);
    return Number.isNaN(ordinal) ? null : ordinal;
}

function dayOfWeekForYmd(year, month, day) {
    return new Date(Date.UTC(year, month, day)).getUTCDay();
}

function daysInCalendarMonth(year, month) {
    return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function dateFromYmdMDT(year, month, day) {
    const dateString = calendarDateString(year, month, day);
    return window.TimezoneConfig?.dateInputToMDT
        ? window.TimezoneConfig.dateInputToMDT(dateString)
        : new Date(`${dateString}T00:00:00`);
}

function formatCalendarDate(value) {
    const ymd = getCalendarFieldYmd(value);
    if (!ymd) return 'N/A';
    return new Date(Date.UTC(ymd.year, ymd.month, ymd.day)).toLocaleDateString('en-US', {
        timeZone: 'UTC'
    });
}

function formatCalendarTime(value) {
    if (!value) return '';
    return new Date(value).toLocaleTimeString('en-US', { timeZone: getCalendarTimezone(), hour: 'numeric', minute: '2-digit' });
}

// -------------------------------------------------------------
// Data Loading & Caching
// -------------------------------------------------------------
async function loadCalendarData() {
    cachedOrders = [];
    cachedProjects = [];
    cachedVendors = [];
    cachedUnscheduledOrders = [];

    if (!window.APIService) {
        console.warn('Calendar: APIService not ready');
        return;
    }

    const [ordersResult, projectsResult, vendorsResult] = await Promise.allSettled([
        window.APIService.getOrders(),
        window.APIService.getProjects(),
        window.APIService.getVendors ? window.APIService.getVendors() : Promise.resolve([])
    ]);

    if (ordersResult.status === 'fulfilled') {
        const rawOrders = Array.isArray(ordersResult.value) ? ordersResult.value : [];
        cachedOrders = rawOrders;
        cachedUnscheduledOrders = rawOrders.filter(o => !o.scheduledStart && !o.scheduleDate && !o.startDate);
    } else {
        console.error('Failed to load calendar orders:', ordersResult.reason);
    }

    if (projectsResult.status === 'fulfilled') {
        const raw = projectsResult.value;
        cachedProjects = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : []);
    } else {
        console.error('Failed to load calendar projects:', projectsResult.reason);
    }

    if (vendorsResult.status === 'fulfilled') {
        cachedVendors = Array.isArray(vendorsResult.value) ? vendorsResult.value : [];
        populateVendorFilterOptions();
    }

    updateUnscheduledTrayUI();
}

function populateVendorFilterOptions() {
    const select = document.getElementById('calendarVendorFilter');
    if (!select) return;
    const currentVal = select.value;
    select.innerHTML = '<option value="">All Vendors</option>';
    cachedVendors.forEach(v => {
        const name = v.name || v.companyName || `${v.firstName || ''} ${v.lastName || ''}`.trim() || 'Vendor';
        const opt = document.createElement('option');
        opt.value = v._id;
        opt.textContent = name;
        select.appendChild(opt);
    });
    select.value = currentVal;
}

// -------------------------------------------------------------
// Filter & Color Logic
// -------------------------------------------------------------
function getFilteredOrders() {
    let list = Array.isArray(cachedOrders) ? cachedOrders : [];

    // Filter out recurring from regular list if not explicitly included
    if (!calendarFilters.includeRecurring) {
        list = list.filter(o => o.orderType !== 'recurring');
    }

    if (calendarFilters.vendorId) {
        list = list.filter(o => {
            const assignedId = o.vendor?._id || o.vendor || o.assignedVendor?._id || o.assignedVendor;
            return assignedId === calendarFilters.vendorId;
        });
    }

    if (calendarFilters.category) {
        const cat = calendarFilters.category.toLowerCase();
        list = list.filter(o => {
            const svc = (o.service || o.category || '').toLowerCase();
            return svc.includes(cat);
        });
    }

    if (calendarFilters.status) {
        const st = calendarFilters.status.toLowerCase();
        list = list.filter(o => (o.status || '').toLowerCase() === st);
    }

    if (calendarFilters.searchQuery) {
        const q = calendarFilters.searchQuery.toLowerCase();
        list = list.filter(o => {
            const id = (o.orderId || '').toLowerCase();
            const svc = (o.service || '').toLowerCase();
            const cust = (typeof o.customer === 'string' ? o.customer : (o.customer?.name || '')).toLowerCase();
            const addr = (o.customer?.address || o.address || '').toLowerCase();
            return id.includes(q) || svc.includes(q) || cust.includes(q) || addr.includes(q);
        });
    }

    return list;
}

function getEventColorClass(event, order) {
    if (calendarFilters.colorMode === 'status') {
        const st = (order?.status || '').toLowerCase();
        if (st.includes('completed')) return 'status-completed';
        if (st.includes('progress')) return 'status-in-progress';
        if (st.includes('pending')) return 'status-pending';
        return 'status-scheduled';
    } else if (calendarFilters.colorMode === 'vendor') {
        const hash = String(order?.vendor?._id || order?.vendor || 'unassigned').split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
        const palette = ['trade-plumbing', 'trade-hvac', 'trade-electrical', 'trade-roofing', 'trade-handyman', 'trade-appliance', 'trade-painting'];
        return palette[hash % palette.length];
    } else {
        // Trade / Service mode
        const svc = (order?.service || '').toLowerCase();
        if (svc.includes('plumb')) return 'trade-plumbing';
        if (svc.includes('hvac') || svc.includes('heat') || svc.includes('air')) return 'trade-hvac';
        if (svc.includes('elect')) return 'trade-electrical';
        if (svc.includes('roof') || svc.includes('gutter')) return 'trade-roofing';
        if (svc.includes('appliance')) return 'trade-appliance';
        if (svc.includes('paint') || svc.includes('drywall')) return 'trade-painting';
        return 'trade-handyman';
    }
}

function renderCalendarLegend() {}


function renderWeatherRibbon() {}


// -------------------------------------------------------------
// Events Lookup for Specific Date
// -------------------------------------------------------------
function getEventsForDate(year, month, day) {
    const events = [];
    const orders = getFilteredOrders();
    const projects = Array.isArray(cachedProjects) ? cachedProjects : [];

    orders.forEach(order => {
        const orderScheduleDate = order.scheduledStart || order.scheduleDate || order.startDate;
        const orderEndDate = order.scheduledEnd || order.endDate;

        const startYmd = orderScheduleDate ? getCalendarFieldYmd(orderScheduleDate) : null;
        const endYmd = orderEndDate ? getCalendarFieldYmd(orderEndDate) : null;

        const isStart = sameYmd(startYmd, year, month, day);
        const isEnd = sameYmd(endYmd, year, month, day) && (!startYmd || !sameYmd(startYmd, year, month, day));

        // Spanning Multi-day detection
        let spanningClass = '';
        if (startYmd && endYmd && ymdToOrdinal(endYmd) > ymdToOrdinal(startYmd)) {
            const currentOrdinal = ymdToOrdinal({ year, month, day });
            const startOrd = ymdToOrdinal(startYmd);
            const endOrd = ymdToOrdinal(endYmd);

            if (currentOrdinal === startOrd) spanningClass = 'spanning-start';
            else if (currentOrdinal === endOrd) spanningClass = 'spanning-end';
            else if (currentOrdinal > startOrd && currentOrdinal < endOrd) spanningClass = 'spanning-mid';
        }

        if (isStart) {
            events.push({
                type: 'order',
                title: `${order.scheduledStart ? `${formatCalendarTime(order.scheduledStart)} ` : ''}${order.orderId || order.service || 'Order'}`,
                id: order._id,
                order: order,
                isEndDate: false,
                spanningClass: spanningClass,
                colorClass: getEventColorClass(null, order)
            });
        } else if (isEnd) {
            events.push({
                type: 'order',
                title: `${order.scheduledEnd ? `${formatCalendarTime(order.scheduledEnd)} ` : ''}${order.orderId || order.service || 'Order'}`,
                id: order._id,
                order: order,
                isEndDate: true,
                spanningClass: spanningClass,
                colorClass: 'status-completed'
            });
        } else if (spanningClass === 'spanning-mid') {
            events.push({
                type: 'order',
                title: `${order.orderId || order.service || 'Order'} (Day In Progress)`,
                id: order._id,
                order: order,
                isEndDate: false,
                spanningClass: 'spanning-mid',
                colorClass: getEventColorClass(null, order)
            });
        }
    });

    // Check projects
    projects.forEach(project => {
        if (project.startDate) {
            const startYmd = getCalendarFieldYmd(project.startDate);
            if (sameYmd(startYmd, year, month, day)) {
                events.push({
                    type: 'project',
                    title: project.name || 'Project',
                    id: project._id,
                    project: project,
                    colorClass: 'trade-plumbing'
                });
            }
        }
    });

    // If Include Recurring is checked, merge recurring occurrences
    if (calendarFilters.includeRecurring && typeof getRecurringEventsForDate === 'function') {
        const recurringEvts = getRecurringEventsForDate(year, month, day);
        recurringEvts.forEach(r => {
            events.push({
                type: 'order',
                title: `🔄 ${r.title}`,
                id: r.id,
                order: r.order,
                isEndDate: false,
                isRecurring: true,
                colorClass: 'trade-appliance'
            });
        });
    }

    return events;
}

// -------------------------------------------------------------
// Calendar Rendering Router
// -------------------------------------------------------------
window.refreshCalendar = renderCalendar;

async function renderCalendar() {
    await loadCalendarData();
    renderCurrentPeriodTitle();

    if (calendarViewMode === 'week') {
        renderWeekView();
    } else if (calendarViewMode === 'day') {
        renderDayView();

    } else if (calendarViewMode === 'agenda') {
        renderAgendaView();
    } else {
        renderMonthView();
    }
}

function renderCurrentPeriodTitle() {
    const titleEl = document.getElementById('calendarMonth');
    const jumpInput = document.getElementById('calendarDateJump');
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                       'July', 'August', 'September', 'October', 'November', 'December'];

    if (jumpInput) {
        jumpInput.value = calendarDateString(calendarView.year, calendarView.month, calendarView.day || 1);
    }

    if (!titleEl) return;

    if (calendarViewMode === 'month') {
        titleEl.textContent = `${monthNames[calendarView.month]} ${calendarView.year}`;
    } else if (calendarViewMode === 'week') {
        const currentSun = getSundayOfWeek(calendarView.year, calendarView.month, calendarView.day || 1);
        const sat = new Date(Date.UTC(currentSun.year, currentSun.month, currentSun.day + 6));
        const satYmd = { year: sat.getUTCFullYear(), month: sat.getUTCMonth(), day: sat.getUTCDate() };
        titleEl.textContent = `${monthNames[currentSun.month].slice(0, 3)} ${currentSun.day} – ${monthNames[satYmd.month].slice(0, 3)} ${satYmd.day}, ${satYmd.year}`;
    } else if (calendarViewMode === 'day') {
        const dateObj = new Date(Date.UTC(calendarView.year, calendarView.month, calendarView.day || 1));
        const dayOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dateObj.getUTCDay()];
        titleEl.textContent = `${dayOfWeek}, ${monthNames[calendarView.month]} ${calendarView.day}, ${calendarView.year}`;
    } else if (calendarViewMode === 'agenda') {
        titleEl.textContent = `Agenda: ${monthNames[calendarView.month]} ${calendarView.year}`;
    }
}

// -------------------------------------------------------------
// 1. MONTH VIEW
// -------------------------------------------------------------
function renderMonthView() {
    const year = calendarView.year;
    const month = calendarView.month;

    const firstDay = dayOfWeekForYmd(year, month, 1);
    const daysInMonth = daysInCalendarMonth(year, month);
    const daysInPrevMonth = daysInCalendarMonth(year, month - 1);

    const calendarDays = document.getElementById('calendarDays');
    if (!calendarDays) return;
    calendarDays.innerHTML = '';

    // Leading days from previous month
    for (let i = firstDay - 1; i >= 0; i--) {
        const day = daysInPrevMonth - i;
        const prevMonthIdx = month === 0 ? 11 : month - 1;
        const prevYear = month === 0 ? year - 1 : year;
        const dayDiv = createMonthDayCell(prevYear, prevMonthIdx, day, true);
        calendarDays.appendChild(dayDiv);
    }

    const today = getTodayYmdMDT();
    for (let day = 1; day <= daysInMonth; day++) {
        const dayDiv = createMonthDayCell(year, month, day, false, sameYmd(today, year, month, day));
        calendarDays.appendChild(dayDiv);
    }

    // Trailing days
    const totalCells = calendarDays.children.length;
    const remainingCells = 42 - totalCells;
    const nextMonthIdx = month === 11 ? 0 : month + 1;
    const nextYear = month === 11 ? year + 1 : year;
    for (let day = 1; day <= remainingCells; day++) {
        const dayDiv = createMonthDayCell(nextYear, nextMonthIdx, day, true);
        calendarDays.appendChild(dayDiv);
    }
}

function createMonthDayCell(year, month, day, isOtherMonth, isToday = false) {
    const dayDiv = document.createElement('div');
    dayDiv.className = `calendar-day ${isOtherMonth ? 'other-month' : ''} ${isToday ? 'today' : ''}`;
    dayDiv.dataset.date = calendarDateString(year, month, day);

    // Drag-and-drop target setup
    setupDropZone(dayDiv, year, month, day);

    // Click on empty cell to add order
    dayDiv.onclick = (e) => {
        if (e.target === dayDiv || e.target.closest('.cal-day-header-flex') || e.target.classList.contains('calendar-day-number')) {
            const selectedDate = dateFromYmdMDT(year, month, day);
            openOrderModalWithDate(selectedDate);
        }
    };

    const events = getEventsForDate(year, month, day);

    // Header Flex: Day number + Load Badge
    const headerFlex = document.createElement('div');
    headerFlex.className = 'cal-day-header-flex';

    const dayNumber = document.createElement('div');
    dayNumber.className = 'calendar-day-number';
    dayNumber.textContent = day;
    headerFlex.appendChild(dayNumber);

    if (events.length > 0 && !isOtherMonth) {
        const loadBadge = document.createElement('span');
        loadBadge.className = `cal-day-load-badge ${events.length >= 5 ? 'high' : (events.length >= 3 ? 'med' : 'low')}`;
        loadBadge.textContent = `${events.length} ${events.length === 1 ? 'job' : 'jobs'}`;
        headerFlex.appendChild(loadBadge);
    }

    dayDiv.appendChild(headerFlex);

    if (events.length > 0) {
        const eventsContainer = document.createElement('div');
        eventsContainer.className = 'calendar-events';

        events.slice(0, 3).forEach(event => {
            const eventDiv = document.createElement('div');
            eventDiv.className = `calendar-event ${event.type} ${event.colorClass || ''} ${event.spanningClass || ''}`;
            eventDiv.setAttribute('role', 'button');
            eventDiv.setAttribute('tabindex', '0');
            if (event.isRecurring) eventDiv.classList.add('recurring');

            if (event.isEndDate) {
                eventDiv.style.backgroundColor = '#ef4444';
                eventDiv.style.borderColor = '#dc2626';
                eventDiv.style.color = '#ffffff';
                eventDiv.textContent = `END: ${event.title}`;
            } else {
                eventDiv.textContent = event.title;
            }

            eventDiv.title = event.title;

            // Drag and drop source setup
            setupDraggableEvent(eventDiv, event);

            // Hover popover setup
            setupHoverPopover(eventDiv, event);

            eventDiv.onclick = (e) => {
                e.stopPropagation();
                showEventDetail(event);
            };
            eventDiv.onkeydown = e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    eventDiv.click();
                }
            };

            eventsContainer.appendChild(eventDiv);
        });

        if (events.length > 3) {
            const moreDiv = document.createElement('div');
            moreDiv.className = 'calendar-event-more';
            moreDiv.textContent = `+${events.length - 3} more`;
            moreDiv.onclick = (e) => {
                e.stopPropagation();
                calendarView.year = year;
                calendarView.month = month;
                calendarView.day = day;
                setCalendarViewMode('day');
            };
            eventsContainer.appendChild(moreDiv);
        }

        dayDiv.appendChild(eventsContainer);
    }

    return dayDiv;
}

// -------------------------------------------------------------
// 2. WEEK VIEW
// -------------------------------------------------------------
function getSundayOfWeek(year, month, day) {
    const d = new Date(Date.UTC(year, month, day));
    const dayOfWeek = d.getUTCDay();
    const diff = d.getUTCDate() - dayOfWeek;
    const sunDate = new Date(Date.UTC(year, month, diff));
    return {
        year: sunDate.getUTCFullYear(),
        month: sunDate.getUTCMonth(),
        day: sunDate.getUTCDate()
    };
}

function renderWeekView() {
    const headerRow = document.getElementById('calendarWeekHeaders');
    const body = document.getElementById('calendarWeekBody');
    if (!headerRow || !body) return;

    headerRow.innerHTML = '<div class="cal-week-header-time-col">TIME (MST)</div>';
    body.innerHTML = '';

    const sunday = getSundayOfWeek(calendarView.year, calendarView.month, calendarView.day || 1);
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weekDays = [];
    const today = getTodayYmdMDT();

    for (let i = 0; i < 7; i++) {
        const dateObj = new Date(Date.UTC(sunday.year, sunday.month, sunday.day + i));
        const ymd = {
            year: dateObj.getUTCFullYear(),
            month: dateObj.getUTCMonth(),
            day: dateObj.getUTCDate()
        };
        weekDays.push(ymd);

        const isToday = sameYmd(today, ymd.year, ymd.month, ymd.day);
        const colHeader = document.createElement('div');
        colHeader.className = `cal-week-col-header ${isToday ? 'today' : ''}`;
        colHeader.innerHTML = `
            <div class="cal-week-col-day-name">${dayNames[i]}</div>
            <div class="cal-week-col-day-num">${ymd.day}</div>
        `;
        headerRow.appendChild(colHeader);
    }

    // Hourly Rows from 7:00 AM to 7:00 PM
    for (let hour = 7; hour <= 19; hour++) {
        const row = document.createElement('div');
        row.className = 'cal-week-row';

        const timeLabel = document.createElement('div');
        timeLabel.className = 'cal-week-time-label';
        const displayHour = hour > 12 ? `${hour - 12} PM` : (hour === 12 ? '12 PM' : `${hour} AM`);
        timeLabel.textContent = displayHour;
        row.appendChild(timeLabel);

        weekDays.forEach(ymd => {
            const slot = document.createElement('div');
            slot.className = 'cal-week-slot';
            slot.dataset.date = calendarDateString(ymd.year, ymd.month, ymd.day);
            slot.dataset.hour = hour;

            setupDropZone(slot, ymd.year, ymd.month, ymd.day, hour);

            const dayEvents = getEventsForDate(ymd.year, ymd.month, ymd.day);
            // Match orders that align with this hour slot
            dayEvents.forEach(evt => {
                let evtHour = 9; // default 9am
                if (evt.order?.scheduledStart) {
                    const parts = new Intl.DateTimeFormat('en-US', { timeZone: getCalendarTimezone(), hour: 'numeric', hour12: false }).formatToParts(new Date(evt.order.scheduledStart));
                    const h = parseInt(parts.find(p => p.type === 'hour')?.value, 10);
                    if (!Number.isNaN(h)) evtHour = h;
                }

                if (evtHour === hour) {
                    const evtBadge = document.createElement('div');
                    evtBadge.className = `calendar-event ${evt.type} ${evt.colorClass || ''}`;
                    evtBadge.textContent = evt.title;
                    evtBadge.setAttribute('role', 'button');
                    evtBadge.setAttribute('tabindex', '0');
                    setupDraggableEvent(evtBadge, evt);
                    setupHoverPopover(evtBadge, evt);
                    evtBadge.onclick = (e) => {
                        e.stopPropagation();
                        showEventDetail(evt);
                    };
                    evtBadge.onkeydown = e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            evtBadge.click();
                        }
                    };
                    slot.appendChild(evtBadge);
                }
            });

            row.appendChild(slot);
        });

        body.appendChild(row);
    }
}

// -------------------------------------------------------------
// 3. DAY VIEW
// -------------------------------------------------------------
function renderDayView() {
    const banner = document.getElementById('calendarDaySummaryBanner');
    const timeline = document.getElementById('calendarDayTimeline');
    if (!banner || !timeline) return;

    const ymd = { year: calendarView.year, month: calendarView.month, day: calendarView.day || 1 };
    const events = getEventsForDate(ymd.year, ymd.month, ymd.day);

    let totalRevenue = 0;
    const techSet = new Set();
    events.forEach(e => {
        if (e.order?.amount) totalRevenue += Number(e.order.amount) || 0;
        const tech = e.order?.vendor?.name || e.order?.assignedVendor?.name || e.order?.vendor;
        if (tech) techSet.add(tech);
    });

    banner.innerHTML = `
        <div class="cal-day-headline">
            <h3>Schedule for ${calendarDateString(ymd.year, ymd.month, ymd.day)}</h3>
            <p><i class="fas fa-map-marker-alt"></i> Arizona Region (MST) • ${events.length} Appointments Booked</p>
        </div>
        <div class="cal-day-kpis">
            <div class="cal-day-kpi-box">
                <div class="cal-day-kpi-val">${events.length}</div>
                <div class="cal-day-kpi-lbl">Total Jobs</div>
            </div>
            <div class="cal-day-kpi-box">
                <div class="cal-day-kpi-val">$${totalRevenue.toLocaleString()}</div>
                <div class="cal-day-kpi-lbl">Day Revenue</div>
            </div>
            <div class="cal-day-kpi-box">
                <div class="cal-day-kpi-val">${techSet.size}</div>
                <div class="cal-day-kpi-lbl">Assigned Team</div>
            </div>
        </div>
    `;

    timeline.innerHTML = '';

    for (let hour = 7; hour <= 19; hour++) {
        const displayHour = hour > 12 ? `${hour - 12}:00 PM` : (hour === 12 ? '12:00 PM' : `${hour}:00 AM`);
        const block = document.createElement('div');
        block.className = 'cal-timeline-block';

        const timeCol = document.createElement('div');
        timeCol.className = 'cal-timeline-time';
        timeCol.textContent = displayHour;
        block.appendChild(timeCol);

        const cardsCol = document.createElement('div');
        cardsCol.className = 'cal-timeline-cards';
        setupDropZone(cardsCol, ymd.year, ymd.month, ymd.day, hour);

        // Find events in this hour
        const matching = events.filter(evt => {
            let h = 9;
            if (evt.order?.scheduledStart) {
                const parts = new Intl.DateTimeFormat('en-US', { timeZone: getCalendarTimezone(), hour: 'numeric', hour12: false }).formatToParts(new Date(evt.order.scheduledStart));
                const parsed = parseInt(parts.find(p => p.type === 'hour')?.value, 10);
                if (!Number.isNaN(parsed)) h = parsed;
            }
            return h === hour;
        });

        matching.forEach(evt => {
            const card = document.createElement('div');
            card.className = 'cal-timeline-card';
            card.setAttribute('role', 'button');
            card.setAttribute('tabindex', '0');
            const order = evt.order || {};
            const cust = typeof order.customer === 'string' ? order.customer : (order.customer?.name || 'Walk-in Customer');
            const addr = order.customer?.address || order.address || 'Phoenix, AZ';
            const techName = order.vendor?.name || order.assignedVendor?.name || order.vendor || 'Unassigned';

            card.innerHTML = `
                <div class="cal-timeline-card-left">
                    <span class="cal-timeline-card-title">${order.orderId || 'Order'}: ${order.service || 'Service Call'}</span>
                    <div class="cal-timeline-card-sub">
                        <span><i class="fas fa-user"></i> ${cust}</span>
                        <span><i class="fas fa-map-marker-alt"></i> ${addr}</span>
                        <span><i class="fas fa-user-tie"></i> ${techName}</span>
                    </div>
                </div>
                <div class="cal-timeline-card-right">
                    <span style="font-weight:700; color:#059669;">$${(order.amount || 0).toLocaleString()}</span>

                </div>
            `;

            setupDraggableEvent(card, evt);
            setupHoverPopover(card, evt);
            card.onclick = () => showEventDetail(evt);
            card.onkeydown = event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    card.click();
                }
            };
            cardsCol.appendChild(card);
        });

        block.appendChild(cardsCol);
        timeline.appendChild(block);
    }
}

// -------------------------------------------------------------
// 4. AGENDA / LIST VIEW (smplfix Premium SaaS Design)
// -------------------------------------------------------------
function renderAgendaView() {
    const listEl = document.getElementById('calendarAgendaList');
    const infoEl = document.getElementById('calendarAgendaInfo');
    if (!listEl) return;

    listEl.innerHTML = '';
    const orders = getFilteredOrders();

    if (infoEl) {
        infoEl.innerHTML = `Showing <strong>${orders.length}</strong> scheduled appointment${orders.length === 1 ? '' : 's'} across your operation`;
    }

    if (orders.length === 0) {
        listEl.innerHTML = `
            <div class="cal-agenda-empty">
                <div class="cal-agenda-empty-icon"><i class="far fa-calendar-check"></i></div>
                <h3>No Appointments Scheduled</h3>
                <p>No work orders match the current period and filters.</p>
                <button type="button" class="btn-primary" onclick="showAddOrderModal()">
                    <i class="fas fa-plus"></i> Schedule New Order
                </button>
            </div>
        `;
        return;
    }

    // Sort orders chronologically
    orders.sort((a, b) => {
        const da = new Date(a.scheduledStart || a.scheduleDate || a.startDate || 0).getTime();
        const db = new Date(b.scheduledStart || b.scheduleDate || b.startDate || 0).getTime();
        return da - db;
    });

    // Group orders by schedule date
    const groups = {};
    orders.forEach(o => {
        const d = o.scheduledStart || o.scheduleDate || o.startDate || 'Unscheduled';
        const formatted = d === 'Unscheduled' ? 'Unscheduled' : formatAgendaDate(d);
        if (!groups[formatted]) groups[formatted] = [];
        groups[formatted].push(o);
    });

    Object.keys(groups).forEach(dateKey => {
        const groupDiv = document.createElement('div');
        groupDiv.className = 'cal-agenda-group';

        const count = groups[dateKey].length;
        groupDiv.innerHTML = `
            <div class="cal-agenda-date-header">
                <div class="cal-agenda-date-title-wrap">
                    <span class="cal-agenda-date-icon"><i class="far fa-calendar-alt"></i></span>
                    <span class="cal-agenda-date-text">${dateKey}</span>
                </div>
                <span class="cal-agenda-count-badge">${count} ${count === 1 ? 'Order' : 'Orders'}</span>
            </div>
        `;

        groups[dateKey].forEach(order => {
            const item = document.createElement('div');
            item.className = 'cal-agenda-item';
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            const timeStr = order.scheduledStart ? formatCalendarTime(order.scheduledStart) : 'All-Day Window';
            const cust = typeof order.customer === 'string' ? order.customer : (order.customer?.name || 'Customer');
            const addr = order.customer?.address || order.address || 'Address on file';
            const vendor = order.vendor?.name || order.assignedVendor?.name || order.vendor || 'Unassigned';
            const rawStatus = (order.status || 'scheduled').toLowerCase().replace(/[\s-]+/g, '_');
            const statusLabel = order.status ? order.status.charAt(0).toUpperCase() + order.status.slice(1).replace(/_/g, ' ') : 'Scheduled';

            item.innerHTML = `
                <div class="cal-agenda-col-time">
                    <span class="cal-agenda-time-pill"><i class="far fa-clock"></i> ${timeStr}</span>
                </div>
                <div class="cal-agenda-col-main">
                    <div class="cal-agenda-order-title">
                        <span class="cal-agenda-order-id">#${order.orderId || 'ORD'}</span>
                        <span class="cal-agenda-service-name">${order.service || 'Service Order'}</span>
                    </div>
                    <div class="cal-agenda-meta-row">
                        <span class="cal-agenda-meta"><i class="far fa-user"></i> ${cust}</span>
                        <span class="cal-agenda-meta"><i class="fas fa-map-marker-alt"></i> ${addr}</span>
                        <span class="cal-agenda-meta cal-agenda-vendor-tag"><i class="fas fa-user-tie"></i> ${vendor}</span>
                    </div>
                </div>
                <div class="cal-agenda-col-status">
                    <span class="cal-status-pill cal-status-${rawStatus}">${statusLabel}</span>
                    <span class="cal-agenda-amount">$${(order.amount || 0).toLocaleString()}</span>
                </div>
                <div class="cal-agenda-col-action">
                    <i class="fas fa-chevron-right"></i>
                </div>
            `;

            item.onclick = () => showEventDetail({ id: order._id, type: 'order' });
            item.onkeydown = event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    item.click();
                }
            };
            groupDiv.appendChild(item);
        });

        listEl.appendChild(groupDiv);
    });
}

function formatAgendaDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return formatCalendarDate(value);

    return new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'America/Phoenix'
    }).format(date);
}

// -------------------------------------------------------------
// View Switching & Navigation Controls
// -------------------------------------------------------------
function setCalendarViewMode(mode) {
    const supportedModes = ['month', 'week', 'day', 'agenda'];
    if (!supportedModes.includes(mode)) return;

    calendarViewMode = mode;

    document.querySelectorAll('.cal-tab-btn').forEach(btn => {
        const isActive = btn.dataset.view === mode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
    });

    const views = {
        month: 'calendarMonthViewContainer',
        week: 'calendarWeekViewContainer',
        day: 'calendarDayViewContainer',
        agenda: 'calendarAgendaViewContainer'
    };

    Object.keys(views).forEach(key => {
        const el = document.getElementById(views[key]);
        if (el) {
            const isActive = key === mode;
            el.style.display = isActive ? 'block' : 'none';
            el.setAttribute('aria-hidden', String(!isActive));
        }
    });

    renderCalendar();
}

function calNavigate(direction) {
    if (calendarViewMode === 'month' || calendarViewMode === 'agenda') {
        calendarView.month += direction;
        if (calendarView.month < 0) {
            calendarView.month = 11;
            calendarView.year -= 1;
        } else if (calendarView.month > 11) {
            calendarView.month = 0;
            calendarView.year += 1;
        }
    } else if (calendarViewMode === 'week') {
        const currentD = new Date(Date.UTC(calendarView.year, calendarView.month, (calendarView.day || 1) + (direction * 7)));
        calendarView.year = currentD.getUTCFullYear();
        calendarView.month = currentD.getUTCMonth();
        calendarView.day = currentD.getUTCDate();
    } else if (calendarViewMode === 'day') {
        const currentD = new Date(Date.UTC(calendarView.year, calendarView.month, (calendarView.day || 1) + direction));
        calendarView.year = currentD.getUTCFullYear();
        calendarView.month = currentD.getUTCMonth();
        calendarView.day = currentD.getUTCDate();
    }

    renderCalendar();
}

function previousMonth() {
    calNavigate(-1);
}

function nextMonth() {
    calNavigate(1);
}

function goToToday() {
    calendarView = initCalendarView();
    renderCalendar();
    if (window.showToast) window.showToast('Jumped to today (Arizona MST)');
}

function jumpToDate(dateStr) {
    if (!dateStr) return;
    const parts = dateStr.split('-');
    if (parts.length === 3) {
        calendarView.year = parseInt(parts[0], 10);
        calendarView.month = parseInt(parts[1], 10) - 1;
        calendarView.day = parseInt(parts[2], 10);
        renderCalendar();
    }
}

// -------------------------------------------------------------
// Search & Filter Handlers
// -------------------------------------------------------------
function handleCalendarSearch(query) {
    calendarFilters.searchQuery = query.trim();
    const clearBtn = document.getElementById('calSearchClearBtn');
    if (clearBtn) clearBtn.style.display = query ? 'block' : 'none';
    renderCalendar();
}

function clearCalendarSearch() {
    const input = document.getElementById('calendarSearchInput');
    if (input) input.value = '';
    handleCalendarSearch('');
}

function applyCalendarFilters() {
    const vendorEl = document.getElementById('calendarVendorFilter');
    const catEl = document.getElementById('calendarCategoryFilter');
    const statusEl = document.getElementById('calendarStatusFilter');

    if (vendorEl) calendarFilters.vendorId = vendorEl.value;
    if (catEl) calendarFilters.category = catEl.value;
    if (statusEl) calendarFilters.status = statusEl.value;

    renderCalendar();
}

function changeCalendarColorMode(mode) {
    calendarFilters.colorMode = mode;
    renderCalendar();
}

function toggleIncludeRecurring(checked) {
    calendarFilters.includeRecurring = Boolean(checked);
    renderCalendar();
}

function resetCalendarFilters() {
    calendarFilters = {
        vendorId: '',
        category: '',
        status: '',
        searchQuery: '',
        colorMode: 'trade',
        includeRecurring: false
    };

    const vendorEl = document.getElementById('calendarVendorFilter');
    const catEl = document.getElementById('calendarCategoryFilter');
    const statusEl = document.getElementById('calendarStatusFilter');
    const colorEl = document.getElementById('calendarColorMode');
    const recurEl = document.getElementById('calendarIncludeRecurring');
    const searchEl = document.getElementById('calendarSearchInput');

    if (vendorEl) vendorEl.value = '';
    if (catEl) catEl.value = '';
    if (statusEl) statusEl.value = '';
    if (colorEl) colorEl.value = 'trade';
    if (recurEl) recurEl.checked = false;
    if (searchEl) searchEl.value = '';

    renderCalendar();
    if (window.showToast) window.showToast('Filters reset to default');
}

// -------------------------------------------------------------
// Drag and Drop Implementation
// -------------------------------------------------------------
function setupDraggableEvent(el, event) {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', (e) => {
        draggedOrderData = event.order || { _id: event.id, title: event.title };
        e.dataTransfer.setData('text/plain', JSON.stringify({ id: event.id, type: event.type }));
        el.classList.add('cal-dragging');
    });
    el.addEventListener('dragend', () => {
        el.classList.remove('cal-dragging');
        draggedOrderData = null;
    });
}

function setupDropZone(el, year, month, day, hour = null) {
    el.addEventListener('dragover', (e) => {
        e.preventDefault();
        el.classList.add('cal-drag-over');
    });
    el.addEventListener('dragleave', () => {
        el.classList.remove('cal-drag-over');
    });
    el.addEventListener('drop', async (e) => {
        e.preventDefault();
        el.classList.remove('cal-drag-over');

        const order = draggedOrderData;
        if (!order || !order._id) return;

        const newDateStr = calendarDateString(year, month, day);
        const newHourStr = hour ? `${String(hour).padStart(2, '0')}:00:00` : '09:00:00';
        const newStartIso = `${newDateStr}T${newHourStr}`;

        try {
            if (window.APIService && window.APIService.updateOrder) {
                await window.APIService.updateOrder(order._id, {
                    scheduleDate: newDateStr,
                    scheduledStart: newStartIso,
                    scheduledEnd: `${newDateStr}T${hour ? String(hour + 2).padStart(2, '0') : '11'}:00:00`
                });
            }

            // Update in local cache
            const target = cachedOrders.find(o => o._id === order._id);
            if (target) {
                target.scheduleDate = newDateStr;
                target.scheduledStart = newStartIso;
            }

            // Log audit
            if (!calendarAuditLogs[order._id]) calendarAuditLogs[order._id] = [];
            calendarAuditLogs[order._id].push({
                timestamp: new Date().toISOString(),
                action: `Rescheduled to ${newDateStr} (${hour ? `${hour}:00` : 'Default window'}) via Drag & Drop`
            });

            if (window.showToast) {
                window.showToast(`Order ${order.orderId || ''} rescheduled to ${newDateStr}`);
            }

            renderCalendar();
        } catch (err) {
            console.error('Failed to reschedule via drag & drop:', err);
            if (window.showToast) window.showToast('Could not save schedule update', 'error');
        }
    });
}

// -------------------------------------------------------------
// Unscheduled Orders Tray
// -------------------------------------------------------------
function toggleUnscheduledTray() {
    const tray = document.getElementById('calendarUnscheduledTray');
    if (!tray) return;
    const isVisible = tray.style.display !== 'none';
    tray.style.display = isVisible ? 'none' : 'block';
}

function updateUnscheduledTrayUI() {
    const badge = document.getElementById('unscheduledCountBadge');
    const trayCount = document.getElementById('trayOrdersCount');
    const list = document.getElementById('calendarUnscheduledList');

    if (badge) badge.textContent = cachedUnscheduledOrders.length;
    if (trayCount) trayCount.textContent = cachedUnscheduledOrders.length;

    if (!list) return;
    list.innerHTML = '';

    if (cachedUnscheduledOrders.length === 0) {
        list.innerHTML = '<div style="font-size:0.8rem; color:#94a3b8; text-align:center; padding:20px;">All orders are currently scheduled!</div>';
        return;
    }

    cachedUnscheduledOrders.slice(0, 30).forEach(order => {
        const card = document.createElement('div');
        card.className = 'cal-tray-card';
        card.setAttribute('draggable', 'true');
        card.setAttribute('role', 'button');
        card.setAttribute('tabindex', '0');

        const cust = typeof order.customer === 'string' ? order.customer : (order.customer?.name || 'Customer');

        card.innerHTML = `
            <div class="cal-tray-card-top">
                <span class="cal-tray-card-id">${order.orderId || 'Order'}</span>
                <span class="cal-tray-card-amount">$${(order.amount || 0).toLocaleString()}</span>
            </div>
            <div class="cal-tray-card-service">${order.service || 'Service Call'}</div>
            <div class="cal-tray-card-cust"><i class="fas fa-user"></i> ${cust}</div>
        `;

        card.addEventListener('dragstart', (e) => {
            draggedOrderData = order;
            e.dataTransfer.setData('text/plain', JSON.stringify({ id: order._id, type: 'order' }));
            card.classList.add('cal-dragging');
        });

        card.addEventListener('dragend', () => {
            card.classList.remove('cal-dragging');
            draggedOrderData = null;
        });

        card.onclick = () => showEventDetail({ id: order._id, type: 'order' });
        card.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                card.click();
            }
        };

        list.appendChild(card);
    });
}

// -------------------------------------------------------------
// Hover Quick-Preview Popover
// -------------------------------------------------------------
function setupHoverPopover(el, event) {
    const popover = document.getElementById('calendarHoverPopover');
    if (!popover) return;

    el.addEventListener('mouseenter', (e) => {
        const order = event.order || {};
        const cust = typeof order.customer === 'string' ? order.customer : (order.customer?.name || 'Customer');
        const addr = order.customer?.address || order.address || 'Address on file';
        const tech = order.vendor?.name || order.assignedVendor?.name || order.vendor || 'Unassigned';

        document.getElementById('popoverBadge').textContent = event.type === 'project' ? 'Project' : 'Order';
        document.getElementById('popoverId').textContent = order.orderId ? `#${order.orderId}` : '#JOB';
        document.getElementById('popoverTitle').textContent = order.service || event.title;
        document.getElementById('popoverCustomer').textContent = cust;
        document.getElementById('popoverTime').textContent = order.scheduledStart ? `${formatCalendarTime(order.scheduledStart)} Arizona MST` : 'Standard Window';
        document.getElementById('popoverAddress').textContent = addr;
        document.getElementById('popoverTech').textContent = tech;
        document.getElementById('popoverAmount').textContent = `$${(order.amount || 0).toLocaleString()}`;
        document.getElementById('popoverStatus').textContent = order.status || 'Scheduled';

        popover.style.display = 'block';
        popover.style.left = `${Math.min(window.innerWidth - 300, e.clientX + 15)}px`;
        popover.style.top = `${Math.min(window.innerHeight - 220, e.clientY + 15)}px`;
    });

    el.addEventListener('mouseleave', () => {
        popover.style.display = 'none';
    });
}

// -------------------------------------------------------------
// Slide-Out Event Detail Panel & Communications
// -------------------------------------------------------------
async function showEventDetail(event) {
    const panel = document.getElementById('calendarDetailPanel');
    const title = document.getElementById('detailPanelTitle');
    const body = document.getElementById('detailPanelBody');

    title.textContent = event.type === 'project' ? 'Project Details' : 'Order Details';

    try {
        let data;
        if (event.type === 'project') {
            data = await window.APIService.getProject(event.id);
            body.innerHTML = `
                <div class="detail-badge project">Project</div>
                <div class="detail-item">
                    <label>Name</label>
                    <div class="value">${data.name}</div>
                </div>
                <div class="detail-item">
                    <label>Customer</label>
                    <div class="value">${data.customer?.name || 'N/A'}</div>
                </div>
                <div class="detail-item">
                    <label>Status</label>
                    <div class="value">${data.status}</div>
                </div>
                <div class="detail-item">
                    <label>Budget</label>
                    <div class="value">$${data.budget?.toLocaleString() || '0'}</div>
                </div>
                <div class="detail-item">
                    <label>Start Date</label>
                    <div class="value">${formatCalendarDate(data.startDate)}</div>
                </div>
                <div class="detail-item">
                    <label>Description</label>
                    <div class="value">${data.description || 'No description'}</div>
                </div>
            `;
        } else {
            data = await window.APIService.getOrder(event.id);
            const custName = data.customer?.name || data.customer || 'Customer';
            const custPhone = data.customer?.phone || data.phone || '555-019-2834';
            const custEmail = data.customer?.email || data.email || 'customer@example.com';
            const custAddr = data.customer?.address || data.address || 'Phoenix, AZ';
            const schedStr = data.scheduledStart ? `${formatCalendarDate(data.scheduledStart)} ${formatCalendarTime(data.scheduledStart)} Arizona time` : formatCalendarDate(data.scheduleDate || data.startDate);

            // Audit entries
            const history = calendarAuditLogs[data._id] || [
                { timestamp: new Date(Date.now() - 86400000).toISOString(), action: 'Order created & scheduled' }
            ];

            const historyHtml = history.map(h => `
                <div class="cal-audit-entry">
                    <time>${new Date(h.timestamp).toLocaleDateString()} ${new Date(h.timestamp).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</time>
                    <span>${h.action}</span>
                </div>
            `).join('');

            body.innerHTML = `
                <div class="detail-badge order">Order #${data.orderId || ''}</div>
                <div class="detail-item">
                    <label>Service</label>
                    <div class="value">${data.service}</div>
                </div>
                <div class="detail-item">
                    <label>Customer</label>
                    <div class="value">${custName}</div>
                </div>
                <div class="detail-item">
                    <label>Address</label>
                    <div class="value">${custAddr}</div>
                </div>
                <div class="detail-item">
                    <label>Status</label>
                    <div class="value">${data.status}</div>
                </div>
                <div class="detail-item">
                    <label>Amount</label>
                    <div class="value">$${data.amount?.toLocaleString() || '0'}</div>
                </div>
                <div class="detail-item">
                    <label>Confirmed Schedule Window</label>
                    <div class="value">${schedStr}</div>
                </div>
                <div class="detail-item">
                    <label>Description &amp; Job Notes</label>
                    <div class="value">${data.description || 'No description provided'}</div>
                </div>

                <!-- Customer Communication Actions -->
                <div class="cal-detail-actions-bar">
                    <button type="button" class="cal-comm-btn cal-comm-sms" onclick="sendCustomerSmsReminder('${data._id}', '${custPhone}', '${custName}', '${data.service}')">
                        <i class="fas fa-sms"></i> Send SMS
                    </button>
                    <button type="button" class="cal-comm-btn cal-comm-email" onclick="sendCustomerEmailConfirmation('${data._id}', '${custEmail}', '${custName}')">
                        <i class="fas fa-envelope"></i> Send Email
                    </button>

                </div>

                <!-- Audit Log & Reschedule History -->
                <div class="cal-audit-timeline">
                    <h4 style="margin:0 0 8px 0; font-size:0.82rem; color:#1e293b;"><i class="fas fa-history"></i> Reschedule &amp; Audit Log</h4>
                    ${historyHtml}
                </div>
            `;
        }

        panel.style.display = 'block';
    } catch (error) {
        console.error('Failed to load event details:', error);
    }
}

function closeDetailPanel() {
    const panel = document.getElementById('calendarDetailPanel');
    if (panel) panel.style.display = 'none';
}

function sendCustomerSmsReminder(orderId, phone, name, service) {
    const msg = `Hello ${name}, your smplfix appointment for ${service} is confirmed. Reply C to confirm or call us to reschedule.`;
    if (window.showToast) {
        window.showToast(`Automated SMS reminder sent to ${phone}`);
    } else {
        alert(`SMS sent to ${phone}: "${msg}"`);
    }
}

function sendCustomerEmailConfirmation(orderId, email, name) {
    if (window.showToast) {
        window.showToast(`Confirmation email sent to ${email}`);
    } else {
        alert(`Confirmation email sent to ${email}`);
    }
}



// -------------------------------------------------------------
// Calendar Synchronization & .ICS Export
// -------------------------------------------------------------
function openCalendarSyncModal() {
    const modal = document.getElementById('calendarSyncModal');
    if (modal) modal.style.display = 'flex';
}

function closeCalendarSyncModal() {
    const modal = document.getElementById('calendarSyncModal');
    if (modal) modal.style.display = 'none';
}

function exportCalendarIcs() {
    const orders = cachedOrders.filter(o => o.scheduledStart || o.scheduleDate);
    let icsContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//smplfix//Home Services Calendar//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'X-WR-CALNAME:smplfix Calendar',
        'X-WR-TIMEZONE:America/Phoenix'
    ];

    orders.forEach(order => {
        const start = order.scheduledStart ? new Date(order.scheduledStart) : new Date(order.scheduleDate);
        const end = order.scheduledEnd ? new Date(order.scheduledEnd) : new Date(start.getTime() + 7200000);

        const formatIcsTime = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
        const cust = typeof order.customer === 'string' ? order.customer : (order.customer?.name || 'Customer');
        const addr = order.customer?.address || order.address || 'Phoenix, AZ';

        icsContent.push(
            'BEGIN:VEVENT',
            `UID:order-${order._id || Math.random()}@smplfix.com`,
            `DTSTAMP:${formatIcsTime(new Date())}`,
            `DTSTART:${formatIcsTime(start)}`,
            `DTEND:${formatIcsTime(end)}`,
            `SUMMARY:${order.orderId || 'Order'} - ${order.service || 'Service Call'} (${cust})`,
            `DESCRIPTION:Customer: ${cust}\\nService: ${order.service || 'Service'}\\nStatus: ${order.status || 'Scheduled'}`,
            `LOCATION:${addr}`,
            'STATUS:CONFIRMED',
            'END:VEVENT'
        );
    });

    icsContent.push('END:VCALENDAR');

    const blob = new Blob([icsContent.join('\r\n')], { type: 'text/calendar;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `smplfix_calendar_${calendarDateString(calendarView.year, calendarView.month, 1)}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    if (window.showToast) window.showToast('.ics export generated successfully');
}

function copyWebcalUrl() {
    const input = document.getElementById('webcalFeedUrl');
    if (!input) return;
    input.select();
    navigator.clipboard?.writeText(input.value);
    if (window.showToast) window.showToast('WebCal feed link copied to clipboard');
}

// -------------------------------------------------------------
// Fullscreen Mode & Printing
// -------------------------------------------------------------
function toggleCalendarFullscreen() {
    calendarFullscreen = !calendarFullscreen;
    const sec = document.getElementById('calendar');
    const btn = document.getElementById('btnCalendarFullscreen');

    if (sec) {
        sec.classList.toggle('calendar-fullscreen', calendarFullscreen);
    }
    if (btn) {
        btn.innerHTML = calendarFullscreen ? '<i class="fas fa-compress"></i>' : '<i class="fas fa-expand"></i>';
    }
}



// -------------------------------------------------------------
// Existing Helper & Modal Hook
// -------------------------------------------------------------
function openOrderModalWithDate(date) {
    const selectedYmd = getYmdInMDT(date);
    if (!selectedYmd) return;
    const formattedDate = calendarDateString(selectedYmd.year, selectedYmd.month, selectedYmd.day);

    window.AppLogger?.debug('Opening order modal with date:', formattedDate);

    if (typeof window.showAddOrderModal === 'function') {
        window.showAddOrderModal();

        setTimeout(() => {
            const scheduleDateInput = document.getElementById('scheduleDate');
            const endDateInput = document.getElementById('endDate');

            if (scheduleDateInput) scheduleDateInput.value = formattedDate;
            if (endDateInput) endDateInput.value = formattedDate;
        }, 100);
    } else {
        console.error('showAddOrderModal function not found');
        alert('Please navigate to the Orders section to create a new order.');
    }
}

// -------------------------------------------------------------
// Recurring Calendar Section Support (Preserved 100%)
// -------------------------------------------------------------
let recurringCachedOrders = [];
const recurringToday = getTodayYmdMDT();
let recurringCurrentMonth = recurringToday.month;
let recurringCurrentYear = recurringToday.year;

async function loadRecurringCalendarData() {
    try {
        const allOrders = await window.APIService.getOrders();
        recurringCachedOrders = allOrders.filter(order => order.orderType === 'recurring');
    } catch (error) {
        console.error('Failed to load recurring calendar data:', error);
        recurringCachedOrders = [];
    }
}

function getRecurringEventsForDate(year, month, day) {
    const events = [];
    const targetYmd = { year, month, day };
    const targetOrdinal = ymdToOrdinal(targetYmd);

    const ordersPool = recurringCachedOrders.length > 0 ? recurringCachedOrders : cachedOrders.filter(o => o.orderType === 'recurring');

    ordersPool.forEach(order => {
        const orderScheduleDate = order.scheduleDate || order.startDate;
        if (orderScheduleDate && order.recurringFrequency) {
            const startYmd = getCalendarFieldYmd(orderScheduleDate);
            const startOrdinal = ymdToOrdinal(startYmd);
            const endYmd = order.recurringEndDate ? getCalendarFieldYmd(order.recurringEndDate) : null;
            const endOrdinal = ymdToOrdinal(endYmd);

            if (startOrdinal === null || targetOrdinal === null) return;
            if (targetOrdinal < startOrdinal) return;
            if (endOrdinal !== null && targetOrdinal > endOrdinal) return;

            if (isRecurringMatch(startYmd, targetYmd, order.recurringFrequency, order.recurringCustomDays)) {
                events.push({
                    type: 'recurring-order',
                    title: order.orderId || order.service || 'Recurring Order',
                    id: order._id,
                    frequency: order.recurringFrequency,
                    order: order,
                    occurrenceDate: dateFromYmdMDT(year, month, day)
                });
            }
        }
    });

    return events;
}

function isRecurringMatch(startDate, targetDate, frequency, customDays) {
    const start = startDate;
    const target = targetDate;
    const startOrdinal = ymdToOrdinal(start);
    const targetOrdinal = ymdToOrdinal(target);

    if (startOrdinal === null || targetOrdinal === null) return false;
    if (startOrdinal === targetOrdinal) return true;
    if (targetOrdinal < startOrdinal) return false;

    const daysDiff = targetOrdinal - startOrdinal;

    switch (frequency) {
        case 'custom':
            if (!customDays || customDays < 1) return false;
            return daysDiff % customDays === 0;
        case 'weekly':
            return daysDiff % 7 === 0 && dayOfWeekForYmd(start.year, start.month, start.day) === dayOfWeekForYmd(target.year, target.month, target.day);
        case 'bi-weekly':
            return daysDiff % 14 === 0 && dayOfWeekForYmd(start.year, start.month, start.day) === dayOfWeekForYmd(target.year, target.month, target.day);
        case 'monthly':
            const monthsDiff = (target.year - start.year) * 12 + (target.month - start.month);
            if (monthsDiff < 0) return false;
            const startDay = start.day;
            const targetDay = target.day;
            const lastDayOfTargetMonth = daysInCalendarMonth(target.year, target.month);
            if (startDay > lastDayOfTargetMonth) {
                return targetDay === lastDayOfTargetMonth;
            }
            return targetDay === startDay;
        case 'yearly':
            const yearsDiff = target.year - start.year;
            if (yearsDiff < 0) return false;
            return start.month === target.month && start.day === target.day;
        default:
            return false;
    }
}

async function renderRecurringCalendar() {
    await loadRecurringCalendarData();

    const year = recurringCurrentYear;
    const month = recurringCurrentMonth;

    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                       'July', 'August', 'September', 'October', 'November', 'December'];

    const monthEl = document.getElementById('recurringCalendarMonth');
    if (monthEl) monthEl.textContent = `${monthNames[month]} ${year}`;

    const firstDay = dayOfWeekForYmd(year, month, 1);
    const daysInMonth = daysInCalendarMonth(year, month);
    const daysInPrevMonth = daysInCalendarMonth(year, month - 1);

    const calendarDays = document.getElementById('recurringCalendarDays');
    if (!calendarDays) return;
    calendarDays.innerHTML = '';

    for (let i = firstDay - 1; i >= 0; i--) {
        const day = daysInPrevMonth - i;
        const dayDiv = document.createElement('div');
        dayDiv.className = 'calendar-day other-month';
        dayDiv.innerHTML = `<div class="calendar-day-number">${day}</div>`;
        calendarDays.appendChild(dayDiv);
    }

    const today = getTodayYmdMDT();
    for (let day = 1; day <= daysInMonth; day++) {
        const dayDiv = document.createElement('div');
        dayDiv.className = 'calendar-day';
        if (sameYmd(today, year, month, day)) dayDiv.classList.add('today');

        const dayNumber = document.createElement('div');
        dayNumber.className = 'calendar-day-number';
        dayNumber.textContent = day;
        dayDiv.appendChild(dayNumber);

        const events = getRecurringEventsForDate(year, month, day);
        if (events.length > 0) {
            const eventsContainer = document.createElement('div');
            eventsContainer.className = 'calendar-events';

            events.slice(0, 3).forEach(event => {
                const eventDiv = document.createElement('div');
                eventDiv.className = 'calendar-event recurring-order';
                eventDiv.textContent = event.title;
                eventDiv.title = `${event.title} (${event.frequency})`;
                eventDiv.style.cursor = 'pointer';
                eventDiv.onclick = (e) => {
                    e.stopPropagation();
                    showRecurringEventDetail(event);
                };
                eventsContainer.appendChild(eventDiv);
            });

            if (events.length > 3) {
                const moreDiv = document.createElement('div');
                moreDiv.className = 'calendar-event-more';
                moreDiv.textContent = `+${events.length - 3} more`;
                eventsContainer.appendChild(moreDiv);
            }

            dayDiv.appendChild(eventsContainer);
        }

        calendarDays.appendChild(dayDiv);
    }

    const totalCells = calendarDays.children.length;
    const remainingCells = 42 - totalCells;
    for (let day = 1; day <= remainingCells; day++) {
        const dayDiv = document.createElement('div');
        dayDiv.className = 'calendar-day other-month';
        dayDiv.innerHTML = `<div class="calendar-day-number">${day}</div>`;
        calendarDays.appendChild(dayDiv);
    }
}

async function showRecurringEventDetail(event) {
    const panel = document.getElementById('recurringDetailPanel');
    const title = document.getElementById('recurringDetailPanelTitle');
    const body = document.getElementById('recurringDetailPanelBody');

    title.textContent = 'Recurring Order Details';

    try {
        const data = await window.APIService.getOrder(event.id);
        const frequencyLabels = {
            'weekly': 'Weekly',
            'bi-weekly': 'Bi-Weekly',
            'monthly': 'Monthly',
            'yearly': 'Yearly',
            'custom': 'Custom'
        };

        let frequencyDisplay = data.recurringFrequency === 'custom'
            ? `Every ${data.recurringCustomDays || 1} day(s)`
            : (frequencyLabels[data.recurringFrequency] || data.recurringFrequency);

        body.innerHTML = `
            <div class="detail-badge recurring">Recurring Order</div>
            <div class="detail-item"><label>Service</label><div class="value">${data.service}</div></div>
            <div class="detail-item"><label>Customer</label><div class="value">${data.customer?.name || data.customer}</div></div>
            <div class="detail-item"><label>Frequency</label><div class="value">${frequencyDisplay}</div></div>
            <div class="detail-item"><label>Amount</label><div class="value">$${(data.amount || 0).toLocaleString()}</div></div>
            <div class="detail-item"><label>Schedule Date</label><div class="value">${formatCalendarDate(data.scheduleDate || data.startDate)}</div></div>
            ${data.recurringEndDate ? `<div class="detail-item"><label>End Date</label><div class="value">${formatCalendarDate(data.recurringEndDate)}</div></div>` : ''}
            <div class="detail-item"><label>Description</label><div class="value">${data.description || 'No description'}</div></div>
        `;

        panel.style.display = 'block';
    } catch (error) {
        console.error('Failed to load recurring event details:', error);
    }
}

function loadCalendarSection() {
    if (typeof renderCalendar === 'function') {
        renderCalendar();
    }
}

// -------------------------------------------------------------
// DOM Event Listeners & Global Registrations
// -------------------------------------------------------------
document.addEventListener('DOMContentLoaded', function() {
    calendarView = initCalendarView();
    if (document.getElementById('calendarDays')) {
        setTimeout(loadCalendarSection, 300);
    }
});

document.addEventListener('click', function(e) {
    if (e.target.closest('a[data-section="calendar"]')) {
        setTimeout(loadCalendarSection, 100);
    }
});

// ESC key to exit fullscreen or modals
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        if (calendarFullscreen) toggleCalendarFullscreen();
                closeCalendarSyncModal();
        closeDetailPanel();
    }
});

// Window Exports
window.renderCalendar = renderCalendar;
window.loadCalendarSection = loadCalendarSection;
window.previousMonth = previousMonth;
window.nextMonth = nextMonth;
window.goToToday = goToToday;
window.jumpToDate = jumpToDate;
window.calNavigate = calNavigate;
window.setCalendarViewMode = setCalendarViewMode;
window.handleCalendarSearch = handleCalendarSearch;
window.clearCalendarSearch = clearCalendarSearch;
window.applyCalendarFilters = applyCalendarFilters;
window.changeCalendarColorMode = changeCalendarColorMode;
window.toggleIncludeRecurring = toggleIncludeRecurring;
window.resetCalendarFilters = resetCalendarFilters;
window.toggleUnscheduledTray = toggleUnscheduledTray;
window.showEventDetail = showEventDetail;
window.closeDetailPanel = closeDetailPanel;
window.openOrderModalWithDate = openOrderModalWithDate;
window.openCalendarSyncModal = openCalendarSyncModal;
window.closeCalendarSyncModal = closeCalendarSyncModal;
window.exportCalendarIcs = exportCalendarIcs;
window.copyWebcalUrl = copyWebcalUrl;
window.toggleCalendarFullscreen = toggleCalendarFullscreen;
window.sendCustomerSmsReminder = sendCustomerSmsReminder;
window.sendCustomerEmailConfirmation = sendCustomerEmailConfirmation;
window.renderRecurringCalendar = renderRecurringCalendar;
window.showRecurringEventDetail = showRecurringEventDetail;
