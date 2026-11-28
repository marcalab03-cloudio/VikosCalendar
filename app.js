// ============================================================================
// VIKOS TURNI - Logica Applicazione (Dipendente + Capo Admin)
// ============================================================================

const db = window.createDataService();
const TU = window.TimeUtils;

const state = {
  user: null,
  empYear: new Date().getFullYear(),
  empMonth: new Date().getMonth(),
  admYear: new Date().getFullYear(),
  admMonth: new Date().getMonth(),
  annYear: new Date().getFullYear(),
  admEmployees: [],
  admMonthShifts: [],
  admMonthPayments: [],
  // Stato modali
  shiftTarget: null, // { userId, workDate, rate, isAdminOverride, existingShift }
  detailEmp: null,
  detailShifts: [],
  detailBaseEuro: 0,
  detailTotalHours: 0,
  editEmpId: null
};

// --- Utilità DOM ---
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 2800);
}

async function withLoading(btn, loadingText, fn) {
  if (!btn) return fn();
  if (btn.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = loadingText;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

function downloadCSV(filename, rows) {
  const csv = '\uFEFF' + rows.map((r) =>
    r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(';')
  ).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function updateOnlineStatus() {
  $('offline-banner').classList.toggle('hidden', navigator.onLine);
}

function deptBadge(dept) {
  const map = {
    sala: '<span class="badge badge-sala">🍽️ Sala</span>',
    cucina: '<span class="badge badge-cucina">👨‍🍳 Cucina</span>',
    altro: '<span class="badge badge-altro">Altro</span>'
  };
  return map[dept] || map.altro;
}

function formatMonthTitle(year, monthIndex) {
  const d = new Date(year, monthIndex, 1);
  return d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
}

function formatDayLabel(dateISO) {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit', month: 'short' });
}

function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

// --- Popolamento tendine orari (step 15 min) ---
function buildTimeOptions(startH, endH) {
  const options = [];
  let mins = startH * 60;
  const endMins = (endH < startH ? endH + 24 : endH) * 60;
  while (mins <= endMins) {
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    const val = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    options.push(val);
    mins += 15;
  }
  return options;
}

function populateTimeSelects() {
  const lunchOpts = buildTimeOptions(10, 17);
  const dinnerOpts = buildTimeOptions(17, 3);
  const renderOpts = (arr) => arr.map((t) => `<option value="${t}">${t}</option>`).join('');

  $('lunch-start').innerHTML = renderOpts(lunchOpts);
  $('lunch-end').innerHTML = renderOpts(lunchOpts);
  $('dinner-start').innerHTML = renderOpts(dinnerOpts);
  $('dinner-end').innerHTML = renderOpts(dinnerOpts);
}

// ============================================================================
// AUTENTICAZIONE
// ============================================================================
async function initApp() {
  populateTimeSelects();
  bindEvents();
  updateOnlineStatus();
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  if (db.isDemo) {
    $('demo-banner').classList.remove('hidden');
    $('demo-quick-login').classList.remove('hidden');
  }

  const user = await db.getCurrentUser();
  if (user) {
    enterApp(user);
  } else {
    showAuthView();
  }
}

function showAuthView() {
  state.user = null;
  $('app-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
}

async function enterApp(user) {
  state.user = user;
  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');

  const roleText = user.role === 'admin' ? 'Capo / Admin' : `${user.department.toUpperCase()}`;
  $('user-badge').textContent = `${user.full_name} • ${roleText}`;

  if (user.role === 'admin') {
    $('employee-view').classList.add('hidden');
    $('admin-view').classList.remove('hidden');
    await renderAdminSummary();
  } else {
    $('admin-view').classList.add('hidden');
    $('employee-view').classList.remove('hidden');
    await renderEmployeeMonth();
  }
}

// ============================================================================
// VISTA DIPENDENTE
// ============================================================================
async function renderEmployeeMonth() {
  $('emp-month-label').textContent = formatMonthTitle(state.empYear, state.empMonth);
  $('emp-kpi-rate').textContent = `${Number(state.user.hourly_rate || 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })} €/h`;

  const [shifts, payment] = await Promise.all([
    db.getUserShifts(state.user.id, state.empYear, state.empMonth),
    db.getUserMonthPayment(state.user.id, state.empYear, state.empMonth)
  ]);
  const shiftMap = new Map(shifts.map((s) => [s.work_date, s]));

  let totalHours = 0;
  let totalEarn = 0;
  for (const s of shifts) {
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || state.user.hourly_rate || 0);
    totalHours += h;
    totalEarn += h * rate;
  }

  $('emp-kpi-hours').textContent = `${totalHours.toFixed(2)} h`;
  $('emp-kpi-earn').textContent = TU.formatEur(totalEarn);

  // Banner stato pagamento del mese (se il capo ha inserito acconto/bonus o segnato Pagato)
  const payBanner = $('emp-payment-banner');
  if (payment && (payment.is_paid || Number(payment.advance_eur) > 0 || Number(payment.bonus_eur) > 0)) {
    const adv = Number(payment.advance_eur || 0);
    const bon = Number(payment.bonus_eur || 0);
    const net = Math.max(0, totalEarn + bon - adv);
    const extraParts = [];
    if (bon > 0) extraParts.push(`Bonus +${TU.formatEur(bon)}`);
    if (adv > 0) extraParts.push(`Acconto -${TU.formatEur(adv)}`);
    if (payment.payment_notes) extraParts.push(escapeHtml(payment.payment_notes));

    payBanner.className = `emp-payment-banner ${payment.is_paid ? '' : 'pending'}`;
    payBanner.innerHTML = `
      <div>
        <strong>${payment.is_paid ? '✅ Mese saldato dal titolare' : '💳 Aggiornamento pagamento'}</strong>
        ${extraParts.length ? `<div class="small-text">${extraParts.join(' • ')}</div>` : ''}
      </div>
      <div><strong>${payment.is_paid ? `Saldato: ${TU.formatEur(net)}` : `Saldo residuo: ${TU.formatEur(net)}`}</strong></div>
    `;
  } else {
    payBanner.classList.add('hidden');
  }

  // Costruisci elenco giorni (in ordine inverso: i più recenti in alto!)
  const { lastDay } = TU.getMonthRange(state.empYear, state.empMonth);
  const todayISO = TU.todayISO();
  const listEl = $('emp-days-list');
  listEl.innerHTML = '';

  const daysToShow = [];
  for (let d = lastDay; d >= 1; d--) {
    const iso = `${state.empYear}-${String(state.empMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (iso > todayISO) continue; // non mostrare giorni futuri
    daysToShow.push(iso);
  }

  if (daysToShow.length === 0) {
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun giorno disponibile in questo mese.</p>';
    return;
  }

  for (const iso of daysToShow) {
    const shift = shiftMap.get(iso);
    const editable = TU.isEditableByEmployee(iso);
    const row = document.createElement('div');
    row.className = `day-row ${editable ? 'editable' : 'locked'} ${shift ? 'has-shift' : ''}`;

    const badge = editable
      ? '<span class="badge badge-open">Modificabile (24h)</span>'
      : '<span class="badge badge-lock">🔒 Bloccato</span>';

    let shiftDesc = '<span class="muted">Nessun turno inserito</span>';
    let rightHtml = '<div class="day-hours muted">—</div>';

    if (shift) {
      const parts = [];
      if (shift.lunch_start && shift.lunch_end) {
        parts.push(`☀️ Pranzo ${TU.formatTimeShort(shift.lunch_start)}–${TU.formatTimeShort(shift.lunch_end)}`);
      }
      if (shift.dinner_start && shift.dinner_end) {
        parts.push(`🌙 Cena ${TU.formatTimeShort(shift.dinner_start)}–${TU.formatTimeShort(shift.dinner_end)}`);
      }
      if (shift.notes) {
        parts.push(`📝 ${escapeHtml(shift.notes)}`);
      }
      shiftDesc = parts.join(' &nbsp;•&nbsp; ');

      const h = Number(shift.total_hours || 0);
      const rate = Number(shift.hourly_rate_snapshot || state.user.hourly_rate || 0);
      rightHtml = `
        <div class="day-hours">${h.toFixed(2)} h</div>
        <div class="day-earn">${TU.formatEur(h * rate)}</div>
      `;
    }

    row.innerHTML = `
      <div class="day-main">
        <div class="day-title">${formatDayLabel(iso)} ${badge}</div>
        <div class="day-shifts-text">${shiftDesc}</div>
      </div>
      <div class="day-right">${rightHtml}</div>
    `;

    if (editable) {
      row.addEventListener('click', () => {
        openShiftModal({
          userId: state.user.id,
          empName: state.user.full_name,
          workDate: iso,
          rate: Number(shift?.hourly_rate_snapshot || state.user.hourly_rate || 0),
          isAdminOverride: false,
          existingShift: shift || null
        });
      });
    } else if (shift) {
      row.addEventListener('click', () => {
        showToast('Turno bloccato (oltre 24h). Chiedi al capo se serve una correzione.');
      });
    }

    listEl.appendChild(row);
  }
}

// ============================================================================
// VISTA CAPO (ADMIN)
// ============================================================================
async function renderAdminSummary() {
  $('adm-month-label').textContent = formatMonthTitle(state.admYear, state.admMonth);

  const [employees, shifts, payments] = await Promise.all([
    db.getAllEmployees(),
    db.getMonthShiftsAll(state.admYear, state.admMonth),
    db.getMonthPayments(state.admYear, state.admMonth)
  ]);

  state.admEmployees = employees;
  state.admMonthShifts = shifts;
  state.admMonthPayments = payments;

  const deptFilter = $('adm-dept-filter').value;
  const shiftsByUser = new Map();
  for (const s of shifts) {
    if (!shiftsByUser.has(s.user_id)) shiftsByUser.set(s.user_id, []);
    shiftsByUser.get(s.user_id).push(s);
  }
  const paymentByUser = new Map(payments.map((p) => [p.user_id, p]));

  let teamHours = 0;
  let teamEuro = 0;
  let activeWithShifts = 0;

  const listEl = $('adm-summary-list');
  listEl.innerHTML = '';

  const filtered = employees.filter((emp) => {
    if (deptFilter !== 'all' && emp.department !== deptFilter) return false;
    const empShifts = shiftsByUser.get(emp.id) || [];
    // Mostra sempre i dipendenti attivi; mostra gli archiviati solo se hanno ore in quel mese
    return emp.is_active || empShifts.length > 0;
  });

  if (filtered.length === 0) {
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun dipendente in questo reparto.</p>';
  }

  for (const emp of filtered) {
    const empShifts = shiftsByUser.get(emp.id) || [];
    const pay = paymentByUser.get(emp.id) || null;
    let empHours = 0;
    let empEuro = 0;
    let hasLongShift = false;
    let hasNotes = false;

    for (const s of empShifts) {
      const h = Number(s.total_hours || 0);
      const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      empHours += h;
      empEuro += h * r;
      if (h > 10) hasLongShift = true;
      if (s.notes && s.notes.trim()) hasNotes = true;
    }

    const adv = Number(pay?.advance_eur || 0);
    const bon = Number(pay?.bonus_eur || 0);
    const netEuro = Math.max(0, empEuro + bon - adv);

    teamHours += empHours;
    teamEuro += (empEuro + bon);
    if (empShifts.length > 0) activeWithShifts++;

    const payBadge = pay?.is_paid
      ? '<span class="badge badge-paid">✅ Pagato</span>'
      : (empShifts.length > 0 ? '<span class="badge badge-unpaid">⏳ Da pagare</span>' : '');
    const warnBadge = hasLongShift ? '<span class="badge badge-warn">⚠️ Turno &gt;10h</span>' : '';
    const notesBadge = hasNotes ? '<span class="badge badge-open">📝 Note</span>' : '';

    const extraMeta = [];
    if (bon > 0) extraMeta.push(`Extra +${TU.formatEur(bon)}`);
    if (adv > 0) extraMeta.push(`Acconto -${TU.formatEur(adv)}`);

    const row = document.createElement('div');
    row.className = 'summary-row';
    row.innerHTML = `
      <div>
        <div class="summary-name">
          ${escapeHtml(emp.full_name)}
          ${deptBadge(emp.department)}
          ${payBadge}
          ${warnBadge}
          ${notesBadge}
          ${emp.is_active ? '' : '<span class="badge badge-archived">Archiviato</span>'}
        </div>
        <div class="summary-meta">
          Paga: <strong>${TU.formatEur(emp.hourly_rate)}/h</strong> • ${empShifts.length} giorni${extraMeta.length ? ' • ' + extraMeta.join(' • ') : ''}
        </div>
      </div>
      <div class="summary-amounts">
        <div class="summary-total-eur">${TU.formatEur(netEuro)}</div>
        <div class="summary-total-h">${empHours.toFixed(2)} ore${adv > 0 ? ' (netto)' : ''}</div>
      </div>
    `;

    row.addEventListener('click', () => openEmployeeDetailModal(emp));
    listEl.appendChild(row);
  }

  $('adm-kpi-hours').textContent = `${teamHours.toFixed(2)} h`;
  $('adm-kpi-total').textContent = TU.formatEur(teamEuro);
  $('adm-kpi-active').textContent = String(activeWithShifts);
}

async function openEmployeeDetailModal(emp) {
  state.detailEmp = emp;
  $('detail-emp-name').textContent = emp.full_name;
  $('detail-emp-sub').textContent = `${formatMonthTitle(state.admYear, state.admMonth)} • Paga attuale: ${TU.formatEur(emp.hourly_rate)}/h`;

  const { start, end } = TU.getMonthRange(state.admYear, state.admMonth);
  const dateInput = $('admin-add-shift-date');
  dateInput.min = start;
  dateInput.max = end;
  dateInput.value = TU.todayISO() >= start && TU.todayISO() <= end ? TU.todayISO() : start;

  await refreshEmployeeDetailList();
  openModal('emp-detail-modal');
}

async function refreshEmployeeDetailList() {
  const emp = state.detailEmp;
  if (!emp) return;

  const [shifts, payment] = await Promise.all([
    db.getUserShifts(emp.id, state.admYear, state.admMonth),
    db.getUserMonthPayment(emp.id, state.admYear, state.admMonth)
  ]);

  state.detailShifts = shifts;
  let totH = 0;
  let totEur = 0;

  const listEl = $('detail-shifts-list');
  listEl.innerHTML = '';

  if (shifts.length === 0) {
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun turno registrato in questo mese.</p>';
  }

  for (const s of shifts) {
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
    totH += h;
    totEur += h * rate;

    const parts = [];
    if (s.lunch_start && s.lunch_end) parts.push(`☀️ ${TU.formatTimeShort(s.lunch_start)}–${TU.formatTimeShort(s.lunch_end)}`);
    if (s.dinner_start && s.dinner_end) parts.push(`🌙 ${TU.formatTimeShort(s.dinner_start)}–${TU.formatTimeShort(s.dinner_end)}`);
    if (s.notes) parts.push(`📝 ${escapeHtml(s.notes)}`);

    const auditStr = s.updated_at
      ? `Salvato ${TU.formatDateTimeShort(s.updated_at)}${s.updated_by_admin ? ' (Capo)' : ''}`
      : '';
    const longWarn = h > 10 ? '<span class="badge badge-warn">⚠️ &gt;10h</span>' : '';

    const row = document.createElement('div');
    row.className = 'day-row editable has-shift';
    row.innerHTML = `
      <div class="day-main">
        <div class="day-title">${formatDayLabel(s.work_date)} <span class="badge badge-open">Modifica Admin</span> ${longWarn}</div>
        <div class="day-shifts-text">${parts.join(' • ')} (${TU.formatEur(rate)}/h)</div>
        ${auditStr ? `<div class="muted small-text">${auditStr}</div>` : ''}
      </div>
      <div class="day-right">
        <div class="day-hours">${h.toFixed(2)} h</div>
        <div class="day-earn">${TU.formatEur(h * rate)}</div>
      </div>
    `;
    row.addEventListener('click', () => {
      openShiftModal({
        userId: emp.id,
        empName: emp.full_name,
        workDate: s.work_date,
        rate,
        isAdminOverride: true,
        existingShift: s
      });
    });
    listEl.appendChild(row);
  }

  state.detailTotalHours = totH;
  state.detailBaseEuro = totEur;

  $('detail-emp-totals').textContent = `Totale ore: ${totH.toFixed(2)} h — Lordo: ${TU.formatEur(totEur)}`;

  // Popola pannello pagamenti
  $('pay-is-paid').checked = Boolean(payment?.is_paid);
  $('pay-advance').value = Number(payment?.advance_eur || 0);
  $('pay-bonus').value = Number(payment?.bonus_eur || 0);
  $('pay-notes').value = payment?.payment_notes || '';
  updatePaymentNetPreview();
}

function updatePaymentNetPreview() {
  const adv = Math.max(0, Number($('pay-advance').value || 0));
  const bon = Math.max(0, Number($('pay-bonus').value || 0));
  const net = Math.max(0, state.detailBaseEuro + bon - adv);
  const paid = $('pay-is-paid').checked;
  $('pay-net-summary').textContent = paid
    ? `✅ Saldo finale segnato come PAGATO: ${TU.formatEur(net)}`
    : `Saldo netto da pagare: ${TU.formatEur(net)} (Lordo ${TU.formatEur(state.detailBaseEuro)} + Extra ${TU.formatEur(bon)} - Acconto ${TU.formatEur(adv)})`;
}

async function renderAdminAnnual() {
  $('adm-year-label').textContent = `Anno ${state.annYear}`;

  const [employees, shifts] = await Promise.all([
    db.getAllEmployees(),
    db.getYearShiftsAll(state.annYear)
  ]);

  const deptFilter = $('ann-dept-filter').value;
  const empMap = new Map(employees.map((e) => [e.id, e]));

  // Filtra i turni per reparto
  const filteredShifts = shifts.filter((s) => {
    const emp = empMap.get(s.user_id);
    if (!emp) return false;
    return deptFilter === 'all' || emp.department === deptFilter;
  });

  // Raggruppa per mese (0..11) e per dipendente
  const monthsData = Array.from({ length: 12 }, (_, m) => ({
    monthIndex: m,
    hours: 0,
    euro: 0,
    byEmp: new Map() // userId -> { emp, hours, euro }
  }));

  const empAnnual = new Map(); // userId -> { emp, hours, euro, monthsSet }

  let yearHours = 0;
  let yearEuro = 0;

  for (const s of filteredShifts) {
    const emp = empMap.get(s.user_id);
    if (!emp) continue;
    const monthIndex = Number(s.work_date.split('-')[1]) - 1;
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
    const eur = h * rate;

    yearHours += h;
    yearEuro += eur;

    const mObj = monthsData[monthIndex];
    mObj.hours += h;
    mObj.euro += eur;
    if (!mObj.byEmp.has(emp.id)) {
      mObj.byEmp.set(emp.id, { emp, hours: 0, euro: 0 });
    }
    const me = mObj.byEmp.get(emp.id);
    me.hours += h;
    me.euro += eur;

    if (!empAnnual.has(emp.id)) {
      empAnnual.set(emp.id, { emp, hours: 0, euro: 0, monthsSet: new Set() });
    }
    const ea = empAnnual.get(emp.id);
    ea.hours += h;
    ea.euro += eur;
    ea.monthsSet.add(monthIndex);
  }

  const activeMonthsCount = monthsData.filter((m) => m.hours > 0).length;

  $('ann-kpi-hours').textContent = `${yearHours.toFixed(2)} h`;
  $('ann-kpi-total').textContent = TU.formatEur(yearEuro);
  $('ann-kpi-months').textContent = `${activeMonthsCount} / 12`;

  // Render mese per mese (i mesi con turni in alto o in ordine cronologico inverso)
  const monthsListEl = $('ann-months-list');
  monthsListEl.innerHTML = '';

  const now = new Date();
  const maxMonth = state.annYear === now.getFullYear() ? now.getMonth() : 11;

  for (let m = maxMonth; m >= 0; m--) {
    const md = monthsData[m];
    const hasData = md.hours > 0;
    const card = document.createElement('div');
    card.className = `annual-month-card ${hasData ? '' : 'empty-month'}`;

    const monthName = new Date(state.annYear, m, 1).toLocaleDateString('it-IT', { month: 'long' });

    let breakdownHtml = '';
    if (hasData) {
      const chips = Array.from(md.byEmp.values())
        .sort((a, b) => b.euro - a.euro)
        .map((item) => `
          <span class="annual-emp-chip">
            ${escapeHtml(item.emp.full_name)}: <strong>${item.hours.toFixed(1)}h</strong> (${TU.formatEur(item.euro)})
          </span>
        `).join('');
      breakdownHtml = `<div class="annual-month-breakdown">${chips}</div>`;
    }

    card.innerHTML = `
      <div class="annual-month-head">
        <div class="annual-month-name">
          ${monthName} ${state.annYear}
          ${hasData ? `<span class="badge badge-open">${md.byEmp.size} dip.</span>` : '<span class="badge badge-lock">Nessun turno</span>'}
        </div>
        <div class="summary-amounts">
          <div class="summary-total-eur">${TU.formatEur(md.euro)}</div>
          <div class="summary-total-h">${md.hours.toFixed(2)} ore</div>
        </div>
      </div>
      ${breakdownHtml}
    `;

    card.addEventListener('click', async () => {
      state.admYear = state.annYear;
      state.admMonth = m;
      switchAdminTab('summary');
      await renderAdminSummary();
    });

    monthsListEl.appendChild(card);
  }

  // Render totale annuale per dipendente
  const empListEl = $('ann-employees-list');
  empListEl.innerHTML = '';

  const sortedEmps = Array.from(empAnnual.values()).sort((a, b) => b.euro - a.euro);
  if (sortedEmps.length === 0) {
    empListEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun turno registrato in questo anno.</p>';
    return;
  }

  for (const item of sortedEmps) {
    const row = document.createElement('div');
    row.className = 'summary-row';
    row.style.cursor = 'default';
    row.innerHTML = `
      <div>
        <div class="summary-name">
          ${escapeHtml(item.emp.full_name)}
          ${deptBadge(item.emp.department)}
          ${item.emp.is_active ? '' : '<span class="badge badge-archived">Archiviato</span>'}
        </div>
        <div class="summary-meta">
          Ha lavorato in <strong>${item.monthsSet.size}</strong> ${item.monthsSet.size === 1 ? 'mese' : 'mesi'} • Paga attuale: ${TU.formatEur(item.emp.hourly_rate)}/h
        </div>
      </div>
      <div class="summary-amounts">
        <div class="summary-total-eur">${TU.formatEur(item.euro)}</div>
        <div class="summary-total-h">${item.hours.toFixed(2)} ore</div>
      </div>
    `;
    empListEl.appendChild(row);
  }
}

function switchAdminTab(tabName) {
  $('nav-summary').classList.toggle('active', tabName === 'summary');
  $('nav-annual').classList.toggle('active', tabName === 'annual');
  $('nav-employees').classList.toggle('active', tabName === 'employees');

  $('admin-summary-tab').classList.toggle('hidden', tabName !== 'summary');
  $('admin-annual-tab').classList.toggle('hidden', tabName !== 'annual');
  $('admin-employees-tab').classList.toggle('hidden', tabName !== 'employees');
}

async function renderAdminEmployees() {
  const [employees, invites] = await Promise.all([
    db.getAllEmployees(),
    db.getPendingInvites()
  ]);

  // Inviti pendenti
  const invCard = $('pending-invites-card');
  const invList = $('pending-invites-list');
  if (invites.length > 0) {
    invCard.classList.remove('hidden');
    invList.innerHTML = '';
    for (const inv of invites) {
      const row = document.createElement('div');
      row.className = 'emp-row';
      row.innerHTML = `
        <div>
          <strong>${escapeHtml(inv.full_name)}</strong> ${deptBadge(inv.department)}
          <div class="muted small-text">Paga: ${TU.formatEur(inv.hourly_rate)}/h • Codice: <code><strong>${escapeHtml(inv.code)}</strong></code></div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-sm" data-copy-code="${escapeHtml(inv.code)}">Copia codice</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-invite="${escapeHtml(inv.code)}">Revoca</button>
        </div>
      `;
      invList.appendChild(row);
    }
  } else {
    invCard.classList.add('hidden');
  }

  // Dipendenti registrati
  const showArchived = $('show-archived').checked;
  const listEl = $('adm-employees-list');
  listEl.innerHTML = '';

  const visible = employees.filter((e) => showArchived || e.is_active);
  if (visible.length === 0) {
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:14px;">Nessun dipendente registrato.</p>';
    return;
  }

  for (const emp of visible) {
    const row = document.createElement('div');
    row.className = 'emp-row';
    row.innerHTML = `
      <div>
        <div class="summary-name">
          ${escapeHtml(emp.full_name)}
          ${deptBadge(emp.department)}
          ${emp.is_active ? '' : '<span class="badge badge-archived">Archiviato</span>'}
        </div>
        <div class="muted small-text">${escapeHtml(emp.email)} • Paga oraria: <strong>${TU.formatEur(emp.hourly_rate)}/h</strong></div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary btn-sm" data-edit-emp="${emp.id}">Modifica paga</button>
        <button type="button" class="btn ${emp.is_active ? 'btn-danger' : 'btn-primary'} btn-sm" data-toggle-emp="${emp.id}" data-next-active="${!emp.is_active}">
          ${emp.is_active ? 'Archivia' : 'Riattiva'}
        </button>
      </div>
    `;
    listEl.appendChild(row);
  }
}

// ============================================================================
// MODALE TURNO (Condivisa tra Dipendente e Capo)
// ============================================================================
function openShiftModal(target) {
  state.shiftTarget = target;
  const s = target.existingShift;

  $('shift-modal-title').textContent = `Turno del ${formatDayLabel(target.workDate)}`;
  $('shift-modal-subtitle').textContent = target.isAdminOverride
    ? `Dipendente: ${target.empName} (Modifica Admin)`
    : 'Inserisci gli orari di Pranzo e/o Cena';
  $('shift-error').classList.add('hidden');

  const hasLunch = Boolean(s && s.lunch_start && s.lunch_end);
  const hasDinner = Boolean(s && s.dinner_start && s.dinner_end);

  $('chk-lunch').checked = hasLunch;
  $('lunch-times').classList.toggle('hidden', !hasLunch);
  $('lunch-start').value = hasLunch ? TU.formatTimeShort(s.lunch_start) : '11:30';
  $('lunch-end').value = hasLunch ? TU.formatTimeShort(s.lunch_end) : '15:00';

  $('chk-dinner').checked = hasDinner;
  $('dinner-times').classList.toggle('hidden', !hasDinner);
  $('dinner-start').value = hasDinner ? TU.formatTimeShort(s.dinner_start) : '18:30';
  $('dinner-end').value = hasDinner ? TU.formatTimeShort(s.dinner_end) : '23:30';

  $('shift-notes').value = s?.notes || '';
  $('btn-delete-shift').classList.toggle('hidden', !s || Boolean(target.isTemplateOnly));

  const auditEl = $('shift-audit-info');
  if (s && s.updated_at && !target.isTemplateOnly) {
    auditEl.textContent = `Ultimo salvataggio: ${TU.formatDateTimeShort(s.updated_at)}${s.updated_by_admin ? ' (modificato dal Capo)' : ''}`;
    auditEl.classList.remove('hidden');
  } else {
    auditEl.classList.add('hidden');
  }

  updateShiftPreview();
  openModal('shift-modal');
}

function updateShiftPreview() {
  if (!state.shiftTarget) return;
  const lunchOn = $('chk-lunch').checked;
  const dinnerOn = $('chk-dinner').checked;
  const lunchStart = lunchOn ? $('lunch-start').value : null;
  const lunchEnd = lunchOn ? $('lunch-end').value : null;
  const dinnerStart = dinnerOn ? $('dinner-start').value : null;
  const dinnerEnd = dinnerOn ? $('dinner-end').value : null;

  const err = (lunchOn || dinnerOn)
    ? TU.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd })
    : null;
  if (err) {
    $('shift-preview').innerHTML = `<span style="color:var(--danger);font-weight:600;">⚠️ ${escapeHtml(err)}</span>`;
    return;
  }

  const lunchH = lunchOn ? TU.calcIntervalHours(lunchStart, lunchEnd, false) : 0;
  const dinnerH = dinnerOn ? TU.calcIntervalHours(dinnerStart, dinnerEnd, true) : 0;
  const totalH = Math.round((lunchH + dinnerH) * 100) / 100;
  const earn = totalH * Number(state.shiftTarget.rate || 0);
  $('shift-preview').innerHTML = `Totale turno: <strong>${totalH.toFixed(2)} ore</strong> — <strong>${TU.formatEur(earn)}</strong>`;
}

// ============================================================================
// EVENT LISTENERS
// ============================================================================
function bindEvents() {
  // Tab Login / Registrati
  $('tab-login').addEventListener('click', () => {
    $('tab-login').classList.add('active');
    $('tab-register').classList.remove('active');
    $('login-form').classList.remove('hidden');
    $('register-form').classList.add('hidden');
  });

  $('tab-register').addEventListener('click', () => {
    $('tab-register').classList.add('active');
    $('tab-login').classList.remove('active');
    $('register-form').classList.remove('hidden');
    $('login-form').classList.add('hidden');
  });

  // Login submit
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    const infoEl = $('login-info');
    errEl.classList.add('hidden');
    infoEl.classList.add('hidden');
    await withLoading($('btn-login-submit'), 'Accesso...', async () => {
      try {
        const user = await db.login($('login-email').value, $('login-password').value);
        await enterApp(user);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Password dimenticata
  $('btn-forgot-password').addEventListener('click', async () => {
    const errEl = $('login-error');
    const infoEl = $('login-info');
    errEl.classList.add('hidden');
    infoEl.classList.add('hidden');
    try {
      const msg = await db.resetPassword($('login-email').value);
      infoEl.textContent = msg;
      infoEl.classList.remove('hidden');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Registrazione con codice invito
  $('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('register-error');
    const okEl = $('register-success');
    errEl.classList.add('hidden');
    okEl.classList.add('hidden');
    try {
      const user = await db.registerWithInvite(
        $('reg-code').value,
        $('reg-email').value,
        $('reg-password').value
      );
      showToast(`Benvenuto ${user.full_name}!`);
      await enterApp(user);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Accesso rapido Demo
  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const email = btn.getAttribute('data-demo-email');
      const user = await db.login(email, 'demo123');
      await enterApp(user);
    });
  });

  $('btn-reset-demo').addEventListener('click', () => {
    if (confirm('Ripristinare i dati di prova iniziali?')) {
      db.resetDemo();
      location.reload();
    }
  });

  // Logout
  $('btn-logout').addEventListener('click', async () => {
    await db.logout();
    showAuthView();
  });

  // Dipendente: mese prec/succ + bottoni rapidi oggi/ieri
  $('emp-prev-month').addEventListener('click', () => {
    state.empMonth--;
    if (state.empMonth < 0) { state.empMonth = 11; state.empYear--; }
    renderEmployeeMonth();
  });

  $('emp-next-month').addEventListener('click', () => {
    state.empMonth++;
    if (state.empMonth > 11) { state.empMonth = 0; state.empYear++; }
    renderEmployeeMonth();
  });

  const openQuickDate = async (dateISO) => {
    const [y, m] = dateISO.split('-').map(Number);
    state.empYear = y;
    state.empMonth = m - 1;
    const shifts = await db.getUserShifts(state.user.id, state.empYear, state.empMonth);
    const existing = shifts.find((s) => s.work_date === dateISO) || null;
    openShiftModal({
      userId: state.user.id,
      empName: state.user.full_name,
      workDate: dateISO,
      rate: Number(existing?.hourly_rate_snapshot || state.user.hourly_rate || 0),
      isAdminOverride: false,
      existingShift: existing
    });
  };

  $('btn-add-today').addEventListener('click', () => openQuickDate(TU.todayISO()));
  $('btn-add-yesterday').addEventListener('click', () => openQuickDate(TU.yesterdayISO()));

  // ⚡ Ripeti ultimo turno su Oggi
  $('btn-repeat-last').addEventListener('click', async () => {
    const last = await db.getLastUserShift(state.user.id);
    if (!last) {
      showToast('Non hai ancora nessun turno precedente da ripetere.');
      return;
    }
    const todayISO = TU.todayISO();
    const [y, m] = todayISO.split('-').map(Number);
    state.empYear = y;
    state.empMonth = m - 1;
    const shifts = await db.getUserShifts(state.user.id, state.empYear, state.empMonth);
    const existingToday = shifts.find((s) => s.work_date === todayISO);

    openShiftModal({
      userId: state.user.id,
      empName: state.user.full_name,
      workDate: todayISO,
      rate: Number(existingToday?.hourly_rate_snapshot || state.user.hourly_rate || 0),
      isAdminOverride: false,
      isTemplateOnly: !existingToday,
      existingShift: {
        lunch_start: last.lunch_start,
        lunch_end: last.lunch_end,
        dinner_start: last.dinner_start,
        dinner_end: last.dinner_end,
        notes: ''
      }
    });
    showToast('Orari dell\'ultimo turno precompilati! Controlla e salva.');
  });

  // Modale Turno: toggle Pranzo/Cena e anteprima live
  $('chk-lunch').addEventListener('change', () => {
    $('lunch-times').classList.toggle('hidden', !$('chk-lunch').checked);
    updateShiftPreview();
  });
  $('chk-dinner').addEventListener('change', () => {
    $('dinner-times').classList.toggle('hidden', !$('chk-dinner').checked);
    updateShiftPreview();
  });
  ['lunch-start', 'lunch-end', 'dinner-start', 'dinner-end'].forEach((id) => {
    $(id).addEventListener('change', updateShiftPreview);
  });

  // Salva turno
  $('shift-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('shift-error');
    errEl.classList.add('hidden');

    const lunchOn = $('chk-lunch').checked;
    const dinnerOn = $('chk-dinner').checked;
    const lunchStart = lunchOn ? $('lunch-start').value : null;
    const lunchEnd = lunchOn ? $('lunch-end').value : null;
    const dinnerStart = dinnerOn ? $('dinner-start').value : null;
    const dinnerEnd = dinnerOn ? $('dinner-end').value : null;

    const validationErr = TU.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd });
    if (validationErr) {
      errEl.textContent = validationErr;
      errEl.classList.remove('hidden');
      return;
    }

    await withLoading($('btn-save-shift'), 'Salvataggio...', async () => {
      try {
        await db.upsertShift({
          userId: state.shiftTarget.userId,
          workDate: state.shiftTarget.workDate,
          lunchStart,
          lunchEnd,
          dinnerStart,
          dinnerEnd,
          notes: $('shift-notes').value.trim(),
          isAdminOverride: state.shiftTarget.isAdminOverride
        });
        closeModal('shift-modal');
        showToast('Turno salvato!');
        if (state.user.role === 'admin') {
          await renderAdminSummary();
          await refreshEmployeeDetailList();
        } else {
          await renderEmployeeMonth();
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Elimina turno
  $('btn-delete-shift').addEventListener('click', async () => {
    if (!confirm('Vuoi eliminare questo turno?')) return;
    try {
      await db.deleteShift({
        userId: state.shiftTarget.userId,
        workDate: state.shiftTarget.workDate,
        isAdminOverride: state.shiftTarget.isAdminOverride
      });
      closeModal('shift-modal');
      showToast('Turno eliminato.');
      if (state.user.role === 'admin') {
        await renderAdminSummary();
        await refreshEmployeeDetailList();
      } else {
        await renderEmployeeMonth();
      }
    } catch (err) {
      $('shift-error').textContent = err.message;
      $('shift-error').classList.remove('hidden');
    }
  });

  // Admin: navigazione tab
  $('nav-summary').addEventListener('click', async () => {
    switchAdminTab('summary');
    await renderAdminSummary();
  });

  $('nav-annual').addEventListener('click', async () => {
    switchAdminTab('annual');
    await renderAdminAnnual();
  });

  $('nav-employees').addEventListener('click', async () => {
    switchAdminTab('employees');
    await renderAdminEmployees();
  });

  // Admin: anno prec/succ e filtro reparto (Annuale)
  $('adm-prev-year').addEventListener('click', () => {
    state.annYear--;
    renderAdminAnnual();
  });
  $('adm-next-year').addEventListener('click', () => {
    state.annYear++;
    renderAdminAnnual();
  });
  $('ann-dept-filter').addEventListener('change', renderAdminAnnual);

  // Admin: mese prec/succ e filtro reparto
  $('adm-prev-month').addEventListener('click', () => {
    state.admMonth--;
    if (state.admMonth < 0) { state.admMonth = 11; state.admYear--; }
    renderAdminSummary();
  });
  $('adm-next-month').addEventListener('click', () => {
    state.admMonth++;
    if (state.admMonth > 11) { state.admMonth = 0; state.admYear++; }
    renderAdminSummary();
  });
  $('adm-dept-filter').addEventListener('change', renderAdminSummary);

  // Admin: aggiungi/modifica turno per data scelta nel dettaglio dipendente
  $('btn-admin-add-shift').addEventListener('click', async () => {
    const emp = state.detailEmp;
    const workDate = $('admin-add-shift-date').value;
    if (!emp || !workDate) return;
    const shifts = await db.getUserShifts(emp.id, state.admYear, state.admMonth);
    const existing = shifts.find((s) => s.work_date === workDate) || null;
    openShiftModal({
      userId: emp.id,
      empName: emp.full_name,
      workDate,
      rate: Number(existing?.hourly_rate_snapshot || emp.hourly_rate || 0),
      isAdminOverride: true,
      existingShift: existing
    });
  });

  // Admin: salva stato pagamento mensile (Pagato / Acconto / Extra)
  ['pay-is-paid', 'pay-advance', 'pay-bonus'].forEach((id) => {
    $(id).addEventListener('input', updatePaymentNetPreview);
    $(id).addEventListener('change', updatePaymentNetPreview);
  });

  $('payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.detailEmp) return;
    await withLoading($('btn-save-payment'), 'Salvo...', async () => {
      try {
        await db.upsertMonthPayment({
          userId: state.detailEmp.id,
          year: state.admYear,
          monthIndex: state.admMonth,
          isPaid: $('pay-is-paid').checked,
          advanceEur: $('pay-advance').value,
          bonusEur: $('pay-bonus').value,
          paymentNotes: $('pay-notes').value
        });
        showToast('Stato pagamento salvato!');
        await renderAdminSummary();
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  // Admin: Copia riepilogo per WhatsApp
  $('btn-copy-wa').addEventListener('click', async () => {
    const emp = state.detailEmp;
    if (!emp) return;
    const monthTitle = formatMonthTitle(state.admYear, state.admMonth);
    const lines = [
      `📋 *Riepilogo Ore — ${emp.full_name}*`,
      `📅 Mese: ${monthTitle}`,
      ''
    ];
    for (const s of state.detailShifts) {
      const p = [];
      if (s.lunch_start && s.lunch_end) p.push(`Pranzo ${TU.formatTimeShort(s.lunch_start)}-${TU.formatTimeShort(s.lunch_end)}`);
      if (s.dinner_start && s.dinner_end) p.push(`Cena ${TU.formatTimeShort(s.dinner_start)}-${TU.formatTimeShort(s.dinner_end)}`);
      lines.push(`• ${formatDayLabel(s.work_date)}: ${p.join(' + ')} (${Number(s.total_hours).toFixed(2)}h)`);
    }
    const adv = Math.max(0, Number($('pay-advance').value || 0));
    const bon = Math.max(0, Number($('pay-bonus').value || 0));
    const net = Math.max(0, state.detailBaseEuro + bon - adv);
    lines.push('');
    lines.push(`⏱️ Totale ore: *${state.detailTotalHours.toFixed(2)} h*`);
    lines.push(`💶 Importo ore: ${TU.formatEur(state.detailBaseEuro)}`);
    if (bon > 0) lines.push(`➕ Bonus/Extra: ${TU.formatEur(bon)}`);
    if (adv > 0) lines.push(`➖ Acconto: ${TU.formatEur(adv)}`);
    lines.push(`✅ *Totale netto: ${TU.formatEur(net)}*${$('pay-is-paid').checked ? ' (PAGATO)' : ''}`);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('Riepilogo copiato! Incollalo su WhatsApp.');
    } catch {
      prompt('Copia il testo per WhatsApp:', lines.join('\n'));
    }
  });

  // Admin: Scarica CSV singolo dipendente
  $('btn-export-emp-csv').addEventListener('click', () => {
    const emp = state.detailEmp;
    if (!emp) return;
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const rows = [
      ['Dipendente', 'Data', 'Inizio Pranzo', 'Fine Pranzo', 'Inizio Cena', 'Fine Cena', 'Ore Totali', 'Paga Oraria (€)', 'Importo (€)', 'Note']
    ];
    for (const s of state.detailShifts) {
      const h = Number(s.total_hours || 0);
      const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      rows.push([
        emp.full_name,
        s.work_date,
        TU.formatTimeShort(s.lunch_start),
        TU.formatTimeShort(s.lunch_end),
        TU.formatTimeShort(s.dinner_start),
        TU.formatTimeShort(s.dinner_end),
        h.toFixed(2).replace('.', ','),
        r.toFixed(2).replace('.', ','),
        (h * r).toFixed(2).replace('.', ','),
        s.notes || ''
      ]);
    }
    downloadCSV(`turni_${emp.full_name.replace(/\s+/g, '_')}_${ym}.csv`, rows);
    showToast('CSV dipendente scaricato!');
  });

  // Admin: Scarica CSV intero mese (tutta la squadra)
  $('btn-export-month-csv').addEventListener('click', () => {
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const shiftsByUser = new Map();
    for (const s of state.admMonthShifts) {
      if (!shiftsByUser.has(s.user_id)) shiftsByUser.set(s.user_id, []);
      shiftsByUser.get(s.user_id).push(s);
    }
    const payByUser = new Map(state.admMonthPayments.map((p) => [p.user_id, p]));
    const rows = [
      ['Dipendente', 'Reparto', 'Giorni', 'Ore Totali', 'Lordo (€)', 'Bonus/Extra (€)', 'Acconto (€)', 'Netto Dovuto (€)', 'Stato Pagamento', 'Note Pagamento']
    ];
    for (const emp of state.admEmployees) {
      const empShifts = shiftsByUser.get(emp.id) || [];
      if (!emp.is_active && empShifts.length === 0) continue;
      let hTot = 0;
      let eurTot = 0;
      for (const s of empShifts) {
        const h = Number(s.total_hours || 0);
        const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
        hTot += h;
        eurTot += h * r;
      }
      const pay = payByUser.get(emp.id);
      const bon = Number(pay?.bonus_eur || 0);
      const adv = Number(pay?.advance_eur || 0);
      const net = Math.max(0, eurTot + bon - adv);
      rows.push([
        emp.full_name,
        emp.department,
        empShifts.length,
        hTot.toFixed(2).replace('.', ','),
        eurTot.toFixed(2).replace('.', ','),
        bon.toFixed(2).replace('.', ','),
        adv.toFixed(2).replace('.', ','),
        net.toFixed(2).replace('.', ','),
        pay?.is_paid ? 'PAGATO' : 'DA PAGARE',
        pay?.payment_notes || ''
      ]);
    }
    downloadCSV(`riepilogo_squadra_${ym}.csv`, rows);
    showToast('CSV mensile squadra scaricato!');
  });

  // Admin: crea codice invito
  $('invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const inv = await db.createInvite({
        fullName: $('inv-name').value,
        department: $('inv-dept').value,
        hourlyRate: $('inv-rate').value
      });
      $('invite-form').reset();
      const box = $('invite-result');
      box.classList.remove('hidden');
      box.innerHTML = `
        <div>
          <strong>Invito pronto per ${escapeHtml(inv.full_name)}!</strong><br/>
          <span class="small-text">Dai questo codice al dipendente per registrarsi su "Nuovo dipendente":</span>
        </div>
        <div class="invite-code-pill">${escapeHtml(inv.code)}</div>
      `;
      await renderAdminEmployees();
    } catch (err) {
      showToast('Errore: ' + err.message);
    }
  });

  // Admin: delega click su lista inviti e dipendenti
  $('pending-invites-list').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-code]');
    if (copyBtn) {
      const code = copyBtn.getAttribute('data-copy-code');
      navigator.clipboard?.writeText(code).catch(() => {});
      showToast(`Codice ${code} copiato!`);
      return;
    }
    const delBtn = e.target.closest('[data-del-invite]');
    if (delBtn) {
      await db.deleteInvite(delBtn.getAttribute('data-del-invite'));
      showToast('Invito revocato.');
      await renderAdminEmployees();
    }
  });

  $('show-archived').addEventListener('change', renderAdminEmployees);

  $('adm-employees-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-emp]');
    if (editBtn) {
      const id = editBtn.getAttribute('data-edit-emp');
      const all = await db.getAllEmployees();
      const emp = all.find((x) => x.id === id);
      if (!emp) return;
      state.editEmpId = id;
      $('edit-emp-name').value = emp.full_name;
      $('edit-emp-dept').value = emp.department;
      $('edit-emp-rate').value = emp.hourly_rate;
      openModal('edit-emp-modal');
      return;
    }
    const toggleBtn = e.target.closest('[data-toggle-emp]');
    if (toggleBtn) {
      const id = toggleBtn.getAttribute('data-toggle-emp');
      const nextActive = toggleBtn.getAttribute('data-next-active') === 'true';
      const msg = nextActive
        ? 'Riattivare questo dipendente? Potrà di nuovo accedere.'
        : 'Archiviare questo dipendente? Non potrà più accedere, ma lo storico ore resterà salvato.';
      if (!confirm(msg)) return;
      await db.setEmployeeActive(id, nextActive);
      showToast(nextActive ? 'Dipendente riattivato.' : 'Dipendente archiviato.');
      await renderAdminEmployees();
    }
  });

  // Salva modifica dipendente
  $('edit-emp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await db.updateEmployee(state.editEmpId, {
        fullName: $('edit-emp-name').value,
        department: $('edit-emp-dept').value,
        hourlyRate: $('edit-emp-rate').value
      });
      closeModal('edit-emp-modal');
      showToast('Dipendente aggiornato!');
      await renderAdminEmployees();
      await renderAdminSummary();
    } catch (err) {
      showToast('Errore: ' + err.message);
    }
  });

  // Chiusura modali (bottone X, Annulla o click sullo sfondo)
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', () => bg.closest('.modal').classList.add('hidden'));
  });
}

// Avvio
document.addEventListener('DOMContentLoaded', initApp);
