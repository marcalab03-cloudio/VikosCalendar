// ============================================================================
// VIKOS TURNI - Logica Applicazione (Dipendente + Capo Admin)
// ============================================================================

const db = window.createDataService();
const TU = window.TimeUtils;

const state = {
  user: null,
  empYear: new Date().getFullYear(),
  empMonth: new Date().getMonth(),
  empAnnYear: new Date().getFullYear(),
  empWeekMonday: TU.getMondayOfWeek(TU.businessNowDate()),
  heroCards: [], // ultimi 7 turni (oggi + 6 precedenti)
  heroIndex: 0,
  todayContext: null,
  admYear: new Date().getFullYear(),
  admMonth: new Date().getMonth(),
  admWeekMonday: TU.getMondayOfWeek(new Date()),
  schedModalState: null, // { dateISO, dept }
  unavailTargetDate: null,
  annYear: new Date().getFullYear(),
  admEmployees: [],
  admMonthShifts: [],
  admMonthPayments: [],
  admExpandedDays: new Set(),
  // Stato modali
  shiftTarget: null, // { userId, workDate, rate, isAdminOverride, existingShift }
  detailEmp: null,
  detailShifts: [],
  detailMissingSlots: [],
  detailPendingCount: 0,
  detailBaseEuro: 0,
  detailTotalHours: 0,
  editEmpId: null,
  lastAppError: null,
  waitingSw: null,
  updateDeferredUntil: 0,
  swReg: null,
  deferredInstallPrompt: null,
  swapTargetCtx: null,
  swapColleagues: [],
  activeAdminTab: 'summary',
  activeEmpTab: 'mine',
  empChartMode: 'euro',
  admChartMode: 'euro',
  empAnnualCache: null,
  admAnnualCache: null,
  restaurantSettings: {
    default_lunch_start: '10:00',
    default_dinner_start: '18:30',
    sala_lunch_start: '12:00',
    sala_dinner_start: '19:00',
    closed_slots: {}
  },
  pinBuffer: '',
  idleTimerId: null
};

async function hashPinCode(userId, pin) {
  const raw = `vikos-pin:${userId}:${pin}`;
  if (window.crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return btoa(raw);
}

function getSavedPinHash(userId) {
  return userId ? localStorage.getItem(`vikos_pin_hash_${userId}`) : null;
}

function updatePinDotsUI() {
  const dots = document.querySelectorAll('#pin-dots .pin-dot');
  dots.forEach((d, idx) => d.classList.toggle('filled', idx < state.pinBuffer.length));
}

function lockAppWithPin() {
  if (!state.user || !getSavedPinHash(state.user.id)) return;
  state.pinBuffer = '';
  updatePinDotsUI();
  $('pin-lock-error').classList.add('hidden');
  $('pin-lock-user').textContent = `${state.user.full_name} • Inserisci il PIN a 4 cifre`;
  $('app-drawer').classList.add('hidden');
  $('pin-lock-overlay').classList.remove('hidden');
}

function resetIdleLockTimer() {
  clearTimeout(state.idleTimerId);
  state.idleTimerId = null;
  if (!state.user) return;
  const mins = Number(localStorage.getItem('vikos_idle_timeout') || 0);
  if (!mins || mins <= 0) return;
  state.idleTimerId = setTimeout(async () => {
    if (!state.user) return;
    if (getSavedPinHash(state.user.id)) {
      lockAppWithPin();
    } else {
      await db.logout();
      showAuthView();
      showToast('Sessione chiusa per inattività.');
    }
  }, mins * 60 * 1000);
}

async function renderSecurityAuditLogs() {
  if (!state.user || state.user.role !== 'admin') return;
  const listEl = $('prof-audit-list');
  listEl.innerHTML = '<div class="muted small-text">Caricamento...</div>';
  try {
    const logs = await db.getAuditLogs(30);
    if (!logs || logs.length === 0) {
      listEl.innerHTML = '<div class="muted small-text">Nessuna attività sensibile registrata finora.</div>';
      return;
    }
    listEl.innerHTML = logs.map((l) => `
      <div class="audit-row">
        <div class="audit-head">
          <span>${escapeHtml(l.action)}</span>
          <span class="muted">${TU.formatDateTimeShort(l.created_at)}</span>
        </div>
        <div class="muted">${escapeHtml(l.actor_name)}${l.details ? ` — ${escapeHtml(l.details)}` : ''}</div>
      </div>
    `).join('');
  } catch (err) {
    listEl.innerHTML = `<div class="muted small-text">Errore: ${escapeHtml(err.message)}</div>`;
  }
}

function getWeekdayIndexMon0(dateISO) {
  const [y, m, d] = dateISO.split('-').map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7; // 0=Lun .. 6=Dom
}

function isRestaurantSlotClosed(dateISO, slot) {
  const wd = String(getWeekdayIndexMon0(dateISO));
  return Boolean(state.restaurantSettings?.closed_slots?.[wd]?.[slot]);
}

function getEffectiveUnavailForDate(specificUnav, weeklyUnavailObj, dateISO) {
  const wd = String(getWeekdayIndexMon0(dateISO));
  const rec = weeklyUnavailObj?.[wd] || null;
  const recLunch = Boolean(rec?.lunch) && !isRestaurantSlotClosed(dateISO, 'lunch');
  const recDinner = Boolean(rec?.dinner) && !isRestaurantSlotClosed(dateISO, 'dinner');
  const specLunch = Boolean(specificUnav?.lunch);
  const specDinner = Boolean(specificUnav?.dinner);
  const lunch = specLunch || recLunch;
  const dinner = specDinner || recDinner;
  if (!lunch && !dinner) return null;
  return {
    lunch,
    dinner,
    reason: specificUnav?.reason || '',
    hasSpecific: Boolean(specLunch || specDinner),
    hasRecurring: Boolean(recLunch || recDinner),
    recLunch,
    recDinner,
    specLunch,
    specDinner
  };
}

function getDefaultSlotStart(slot, dept = 'cucina') {
  const rs = state.restaurantSettings || {};
  if (dept === 'sala') {
    return slot === 'lunch' ? (rs.sala_lunch_start || '12:00') : (rs.sala_dinner_start || '19:00');
  }
  return slot === 'lunch' ? (rs.default_lunch_start || '10:00') : (rs.default_dinner_start || '18:30');
}

function applyThemePreference(mode) {
  const m = mode || 'light';
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = m === 'dark' || (m === 'auto' && prefersDark);
  document.documentElement.classList.toggle('dark-theme', isDark);
  document.querySelectorAll('[data-theme-mode]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-theme-mode') === m);
  });
}

function applyTextScale(scale) {
  const s = scale || 'normal';
  document.documentElement.classList.toggle('large-text', s === 'large');
  document.documentElement.classList.toggle('xlarge-text', s === 'xlarge');
  document.querySelectorAll('[data-text-scale]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-text-scale') === s);
  });
}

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

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadCSV(filename, rows) {
  const csv = '\uFEFF' + rows.map((r) =>
    r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(';')
  ).join('\r\n');
  downloadTextFile(filename, csv, 'text/csv;charset=utf-8;');
}

function downloadTXT(filename, text) {
  downloadTextFile(filename, '\uFEFF' + text.replace(/\r?\n/g, '\r\n'), 'text/plain;charset=utf-8;');
}

function updateOnlineStatus() {
  $('offline-banner').classList.toggle('hidden', navigator.onLine);
  syncColumnTop();
}

// Allinea al pixel le colonne greche su PC esattamente sotto la fascia amaranto + greca
function syncColumnTop() {
  const header = $('app-header-sticky');
  const appView = $('app-view');
  if (!header || !appView || appView.classList.contains('hidden')) {
    const demo = $('demo-banner');
    const demoBottom = (demo && !demo.classList.contains('hidden'))
      ? Math.max(0, Math.round(demo.getBoundingClientRect().bottom))
      : 0;
    document.documentElement.style.setProperty('--columns-top', `${demoBottom + 12}px`);
    return;
  }
  const bottom = Math.max(0, Math.round(header.getBoundingClientRect().bottom));
  document.documentElement.style.setProperty('--columns-top', `${bottom}px`);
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

function formatWeekRangeLabel(mondayDate) {
  const days = TU.getWeekDays(mondayDate);
  const fmt = (iso) => {
    const [, m, d] = iso.split('-');
    return `${d}/${m}`;
  };
  return `${fmt(days[0])} – ${fmt(days[6])}`;
}

function formatShortPersonName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/);
  if (parts.length <= 1) return parts[0] || '';
  return `${parts[0]} ${parts[1].charAt(0).toUpperCase()}.`;
}

function isShiftApproved(s) {
  return !s.status || s.status === 'approved';
}

function getShiftLongWarning(s) {
  const hasLunch = Boolean(s.lunch_start && s.lunch_end);
  const hasDinner = Boolean(s.dinner_start && s.dinner_end);
  const h = Number(s.total_hours || 0);
  if (hasLunch && hasDinner) {
    return h > 12 ? '⚠️ >12h' : null;
  }
  if (hasLunch || hasDinner) {
    return h > 8 ? '⚠️ >8h' : null;
  }
  return null;
}

function openModal(id) {
  $(id).classList.remove('hidden');
}

function isUserBusyEditing() {
  const otherModalOpen = Array.from(document.querySelectorAll('.modal:not(.hidden)'))
    .some((m) => m.id !== 'update-modal');
  if (otherModalOpen) return true;
  const drawer = $('app-drawer');
  if (drawer && !drawer.classList.contains('hidden')) return true;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return false;
}

function maybeShowUpdateModal(force = false) {
  if (!state.waitingSw) return;
  if (!force && Date.now() < (state.updateDeferredUntil || 0)) return;
  if (isUserBusyEditing()) return;
  $('update-modal').classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
  if (id !== 'update-modal' && state.waitingSw) {
    setTimeout(() => maybeShowUpdateModal(false), 350);
  }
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

const LUNCH_TIME_OPTS = buildTimeOptions(10, 17);
const DINNER_TIME_OPTS = buildTimeOptions(17, 3);

function populateTimeSelects() {
  const renderOpts = (arr) => arr.map((t) => `<option value="${t}">${t}</option>`).join('');

  // Inizio Pranzo: fino alle 16:45 (così c'è sempre almeno un orario di fine valido)
  $('lunch-start').innerHTML = renderOpts(LUNCH_TIME_OPTS.slice(0, -1));
  // Inizio Cena: fino alle 02:45
  $('dinner-start').innerHTML = renderOpts(DINNER_TIME_OPTS.slice(0, -1));
  syncEndSelectOptions('lunch');
  syncEndSelectOptions('dinner');
}

// Filtra la tendina di fine turno mostrando SOLO gli orari strettamente successivi all'inizio
// preferredEnd === null -> resetta sempre su startVal ("scegli fine")
// preferredEnd === undefined -> prova a mantenere il valore attuale se ancora valido
function syncEndSelectOptions(slot, preferredEnd = undefined) {
  const startEl = $(slot === 'lunch' ? 'lunch-start' : 'dinner-start');
  const endEl = $(slot === 'lunch' ? 'lunch-end' : 'dinner-end');
  const allOpts = slot === 'lunch' ? LUNCH_TIME_OPTS : DINNER_TIME_OPTS;
  const maxHours = slot === 'lunch' ? 8 : 10;

  let startVal = startEl.value;
  let startIdx = allOpts.indexOf(startVal);
  if (startIdx < 0) {
    startIdx = 0;
    startVal = allOpts[0];
    startEl.value = startVal;
  }

  const prevEnd = preferredEnd === undefined ? endEl.value : preferredEnd;

  const validEnds = allOpts.slice(startIdx + 1).filter((t) => {
    const h = TU.calcIntervalHours(startVal, t, slot === 'dinner');
    return h > 0 && h <= maxHours;
  });

  const optsHtml = [
    `<option value="${startVal}">${startVal} (scegli fine)</option>`,
    ...validEnds.map((t) => `<option value="${t}">${t}</option>`)
  ];
  endEl.innerHTML = optsHtml.join('');

  if (prevEnd && prevEnd !== startVal && validEnds.includes(prevEnd)) {
    endEl.value = prevEnd;
  } else {
    endEl.value = startVal;
  }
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
  window.addEventListener('scroll', syncColumnTop, { passive: true });
  window.addEventListener('resize', syncColumnTop, { passive: true });

  // Cattura silenziosa dell'ultimo errore JS (allegato automaticamente se l'utente segnala un problema)
  window.addEventListener('error', (ev) => {
    const msg = ev?.message || 'Errore JS';
    const where = ev?.filename ? `${ev.filename.split('/').pop()}:${ev.lineno || 0}` : '';
    state.lastAppError = `${msg}${where ? ` (${where})` : ''}`.slice(0, 180);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason?.message || String(ev?.reason || 'Promise rifiutata');
    state.lastAppError = reason.slice(0, 180);
  });

  // Mostra versione app nei footer
  const appVer = `v${window.APP_CONFIG?.APP_VERSION || '1.0.0'}`;
  document.querySelectorAll('.app-version-label').forEach((el) => {
    el.textContent = appVer;
  });

  // Ripristina preferenze aspetto & comodità (Tema 3 scelte, Testo 3 livelli, Privacy, Swipe, Riduci animazioni)
  let savedTheme = localStorage.getItem('vikos_theme_mode');
  if (!savedTheme) savedTheme = localStorage.getItem('vikos_dark_theme') === '1' ? 'dark' : 'light';
  applyThemePreference(savedTheme);
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((localStorage.getItem('vikos_theme_mode') || 'light') === 'auto') {
        applyThemePreference('auto');
      }
    });
  }

  let savedScale = localStorage.getItem('vikos_text_scale');
  if (!savedScale) savedScale = localStorage.getItem('vikos_large_text') === '1' ? 'large' : 'normal';
  applyTextScale(savedScale);

  const privacyOn = localStorage.getItem('vikos_privacy_mode') === '1';
  document.documentElement.classList.toggle('privacy-mode', privacyOn);
  const reduceMotionOn = localStorage.getItem('vikos_reduce_motion') === '1';
  document.documentElement.classList.toggle('reduce-motion', reduceMotionOn);

  // Cattura prompt di installazione PWA nativo (Android/Chrome/Edge)
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    state.deferredInstallPrompt = ev;
    const btnInst = $('btn-pwa-install');
    if (btnInst) btnInst.classList.remove('hidden');
  });

  // Gestisce il ritorno dal link email "Password dimenticata" di Supabase
  db.onPasswordRecovery(() => {
    $('recovery-error').classList.add('hidden');
    $('recovery-form').reset();
    openModal('recovery-modal');
  });

  // Service Worker + Pop-up semi-forzato "Aggiornamento disponibile" (non interrompe mai chi sta inserendo dati)
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    let reloadingForUpdate = false;
    const showUpdateModal = (worker) => {
      if (!worker) return;
      state.waitingSw = worker;
      maybeShowUpdateModal(false);
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      window.location.reload();
    });

    navigator.serviceWorker.register('./sw.js').then((reg) => {
      state.swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) {
        showUpdateModal(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateModal(newWorker);
          }
        });
      });
      // Ricontrolla aggiornamenti ogni 5 minuti e quando l'utente riapre l'app
      setInterval(() => { reg.update().catch(() => {}); }, 5 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          reg.update().catch(() => {});
          if (state.waitingSw) maybeShowUpdateModal(true);
        }
      });
    }).catch(() => {});
  }

  // Auto-aggiornamento silenzioso dati quando si torna sull'app (così il Capo vede subito nuove ore/indisponibilità)
  let lastAutoRefresh = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !state.user) return;
    if (document.querySelector('.modal:not(.hidden)')) return; // mai disturbare un modale aperto
    const nowMs = Date.now();
    if (nowMs - lastAutoRefresh < 20000) return; // max una volta ogni 20 secondi
    lastAutoRefresh = nowMs;
    try {
      if (state.user.role === 'admin') {
        const tasks = [renderPendingAlerts()];
        if (state.activeAdminTab === 'schedule') tasks.push(renderAdminSchedule());
        else if (state.activeAdminTab === 'summary') tasks.push(renderAdminSummary());
        else if (state.activeAdminTab === 'annual') tasks.push(renderAdminAnnual());
        else if (state.activeAdminTab === 'employees') tasks.push(renderAdminEmployees());
        await Promise.all(tasks);
      } else {
        const tasks = [renderTodayHero(true), renderEmployeeWeek(), renderEmployeeMonth(), renderMissingShiftsBanner()];
        if (state.user.role === 'super') {
          tasks.push(renderPendingAlerts());
          if (state.activeEmpTab === 'schedule') tasks.push(renderAdminSchedule());
        }
        await Promise.all(tasks);
      }
    } catch { /* silenzioso */ }
  });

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
  clearTimeout(state.idleTimerId);
  state.idleTimerId = null;
  $('pin-lock-overlay').classList.add('hidden');
  $('app-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
  syncColumnTop();
  requestAnimationFrame(syncColumnTop);
}

async function enterApp(user) {
  state.user = user;
  localStorage.setItem(`vikos_last_login_${user.id}`, new Date().toISOString());
  resetIdleLockTimer();
  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');

  const roleText = user.role === 'admin'
    ? 'Capo / Admin'
    : user.role === 'super'
      ? `${user.department.toUpperCase()} • ⭐ SUPER`
      : `${user.department.toUpperCase()}`;
  $('user-badge').textContent = `${user.full_name} • ${roleText}`;
  syncColumnTop();
  requestAnimationFrame(syncColumnTop);

  const schedTabEl = $('admin-schedule-tab');
  const pendingAlertsEl = $('admin-pending-alerts');
  try {
    state.restaurantSettings = await db.getRestaurantSettings();
    if (user.role === 'admin') {
      // Riporta alert e foglio turni dentro admin-view se erano stati spostati nella vista Super
      const adminView = $('admin-view');
      const adminNav = adminView.querySelector('.admin-nav');
      if (pendingAlertsEl.parentElement !== adminView) {
        adminView.insertAdjacentElement('afterbegin', pendingAlertsEl);
      }
      if (schedTabEl.parentElement !== adminView) {
        adminNav.insertAdjacentElement('afterend', schedTabEl);
      }
      $('employee-view').classList.add('hidden');
      $('admin-view').classList.remove('hidden');
      const startTab = localStorage.getItem('vikos_admin_start_tab') === 'schedule' ? 'schedule' : 'summary';
      switchAdminTab(startTab);
      await Promise.all([
        renderPendingAlerts(),
        startTab === 'schedule' ? renderAdminSchedule() : renderAdminSummary()
      ]);
    } else {
      $('admin-view').classList.add('hidden');
      $('employee-view').classList.remove('hidden');
      const isSuper = user.role === 'super';
      $('emp-nav').classList.toggle('admin-nav-3', isSuper);
      $('nav-emp-schedule').classList.toggle('hidden', !isSuper);
      const superStart = isSuper && localStorage.getItem('vikos_super_start_tab') === 'schedule' ? 'schedule' : 'mine';
      switchEmployeeTab(superStart);
      await Promise.all([
        renderTodayHero(),
        renderEmployeeWeek(),
        renderEmployeeMonth(),
        checkNewScheduledShifts(),
        renderMissingShiftsBanner()
      ]);
      if (isSuper) {
        // Monta l'alert straordinari subito in cima a employee-view (visibile appena apre l'app!)
        const empView = $('employee-view');
        if (pendingAlertsEl.parentElement !== empView) {
          empView.insertAdjacentElement('afterbegin', pendingAlertsEl);
        }
        if (superStart === 'schedule') {
          const mount = $('super-schedule-mount');
          if (schedTabEl.parentElement !== mount) mount.appendChild(schedTabEl);
          mount.classList.add('stack-lg');
          schedTabEl.classList.remove('hidden');
          await Promise.all([renderPendingAlerts(), renderAdminSchedule()]);
        } else {
          await renderPendingAlerts();
        }
      } else {
        // Un dipendente normale non deve mai vedere l'alert
        pendingAlertsEl.classList.add('hidden');
      }
    }
  } catch (err) {
    showToast('Errore nel caricamento dati: ' + (err?.message || 'controlla la connessione'));
  }
}

// ============================================================================
// VISTA DIPENDENTE
// ============================================================================
function getSchedSignature(list) {
  return list
    .map((sc) => `${sc.work_date}:${sc.lunch ? (sc.lunch_start || '10:00') : '-'}:${sc.dinner ? (sc.dinner_start || '18:30') : '-'}`)
    .sort();
}

async function checkNewScheduledShifts() {
  const banner = $('emp-new-shifts-banner');
  const todayISO = TU.todayISO();
  const future = new Date();
  future.setDate(future.getDate() + 21);
  const endISO = TU.toDateISO(future);

  const upcoming = await db.getUserScheduledRange(state.user.id, todayISO, endISO);
  const sigKey = `vikos_seen_sched_${state.user.id}`;
  const currentSigs = getSchedSignature(upcoming);

  const savedRaw = localStorage.getItem(sigKey);
  const savedSigs = (savedRaw ? JSON.parse(savedRaw) : []).filter((sig) => sig.split(':')[0] >= todayISO);
  const savedSet = new Set(savedSigs);
  const currentSet = new Set(currentSigs);

  const addedOrChangedDates = [];
  for (const sc of upcoming) {
    const sig = `${sc.work_date}:${sc.lunch ? (sc.lunch_start || '10:00') : '-'}:${sc.dinner ? (sc.dinner_start || '18:30') : '-'}`;
    if (!savedSet.has(sig)) addedOrChangedDates.push(sc.work_date);
  }

  const currentDatesSet = new Set(upcoming.map((sc) => sc.work_date));
  const removedDates = [];
  for (const sig of savedSigs) {
    const dt = sig.split(':')[0];
    if (!currentSet.has(sig) && !currentDatesSet.has(dt) && !removedDates.includes(dt)) {
      removedDates.push(dt);
    }
  }

  if (addedOrChangedDates.length > 0 || removedDates.length > 0) {
    const lines = [];
    if (addedOrChangedDates.length > 0) {
      const uniq = Array.from(new Set(addedOrChangedDates)).sort();
      const preview = uniq.slice(0, 5).map((d) => formatDayLabel(d)).join(', ');
      const more = uniq.length > 5 ? ` (+ altri ${uniq.length - 5})` : '';
      lines.push(`<strong>🆕 ${uniq.length === 1 ? 'Nuovo turno o modifica per te!' : `${uniq.length} turni nuovi o aggiornati per te!`}</strong><div class="small-text">${preview}${more}</div>`);
    }
    if (removedDates.length > 0) {
      const uniqRem = Array.from(new Set(removedDates)).sort();
      const previewRem = uniqRem.slice(0, 5).map((d) => formatDayLabel(d)).join(', ');
      lines.push(`<strong style="color:#b45309;">⚠️ ${uniqRem.length === 1 ? 'Turno rimosso dal Capo:' : 'Turni rimossi dal Capo:'}</strong> <span class="small-text">${previewRem}</span>`);
    }
    $('emp-new-shifts-text').innerHTML = lines.join('<div style="height:4px;"></div>');
    banner.dataset.currentSigs = JSON.stringify(currentSigs);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

// Promemoria "Turni senza ore": ultimi 31 giorni (coerente con blocco saldo mensile e cambio giorno alle 03:00)
async function renderMissingShiftsBanner() {
  const banner = $('emp-missing-shifts-banner');
  const btnsEl = $('emp-missing-shifts-btns');
  const bizNow = TU.businessNowDate();
  const yest = new Date(bizNow.getFullYear(), bizNow.getMonth(), bizNow.getDate() - 1);
  const start = new Date(bizNow.getFullYear(), bizNow.getMonth(), bizNow.getDate() - 31);
  const startISO = TU.toDateISO(start);
  const yestISO = TU.toDateISO(yest);

  const [pastSched, pastShifts, yearPays, prevYearPays] = await Promise.all([
    db.getUserScheduledRange(state.user.id, startISO, yestISO),
    db.getUserShiftsRange(state.user.id, startISO, yestISO),
    db.getUserYearPayments(state.user.id, bizNow.getFullYear()),
    bizNow.getMonth() === 0 ? db.getUserYearPayments(state.user.id, bizNow.getFullYear() - 1) : Promise.resolve([])
  ]);

  const shiftByDate = new Map(
    pastShifts.filter((s) => s.status !== 'rejected').map((s) => [s.work_date, s])
  );
  const paidMonths = new Set([...yearPays, ...prevYearPays].filter((p) => p.is_paid).map((p) => p.year_month));

  const missing = [];
  for (const sc of pastSched) {
    if (paidMonths.has(sc.work_date.slice(0, 7))) continue;
    const sh = shiftByDate.get(sc.work_date);
    const missL = Boolean(sc.lunch) && !(sh && sh.lunch_start && sh.lunch_end);
    const missD = Boolean(sc.dinner) && !(sh && sh.dinner_start && sh.dinner_end);
    if (missL || missD) {
      missing.push({ work_date: sc.work_date, missL, missD });
    }
  }
  missing.sort((a, b) => b.work_date.localeCompare(a.work_date));

  if (missing.length === 0) {
    banner.classList.add('hidden');
    return;
  }

  $('emp-missing-shifts-text').innerHTML = `
    <strong>⚠️ Hai ${missing.length} ${missing.length === 1 ? 'turno senza ore da inserire' : 'turni senza ore da inserire'}</strong>
    <div class="small-text muted">Tocca un giorno qui sotto per segnarle subito (necessario per saldare il mese)</div>
  `;
  const shown = missing.slice(0, 8);
  const extraCount = missing.length - shown.length;
  btnsEl.innerHTML = shown.map((m) => {
    const slotTag = m.missL && m.missD ? '☀️+🌙' : m.missL ? '☀️ Pranzo' : '🌙 Cena';
    return `
      <button type="button" class="btn btn-secondary btn-sm" data-fill-missing="${m.work_date}">
        ⏱️ ${formatDayLabel(m.work_date)} (${slotTag})
      </button>
    `;
  }).join('') + (extraCount > 0 ? `<span class="small-text muted" style="align-self:center;">+ altri ${extraCount}</span>` : '');
  banner.classList.remove('hidden');
}

async function renderTodayHero(keepIndex = false) {
  const prevDateISO = keepIndex ? state.heroCards[state.heroIndex]?.dateISO : null;
  const todayISO = TU.todayISO();
  const businessDate = TU.businessNowDate();
  const businessTodayISO = TU.toDateISO(businessDate);
  const now = new Date();
  const monday = TU.getMondayOfWeek(businessDate);
  const weekDays = TU.getWeekDays(monday);
  const startISO = weekDays[0];
  // Carica fino a 4 settimane avanti così include TUTTI i turni già programmati anche nelle settimane successive
  const futureLimit = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 34);
  const endISO = TU.toDateISO(futureLimit);

  const [allSched, allShifts, allNotices, allCoworkers, yearPays, prevYearPays, allUnavails] = await Promise.all([
    db.getUserScheduledRange(state.user.id, startISO, endISO),
    db.getUserShiftsRange(state.user.id, startISO, endISO),
    db.getNoticesRange(startISO, endISO),
    db.getCoworkersRange(startISO, endISO),
    db.getUserYearPayments(state.user.id, now.getFullYear()),
    now.getMonth() === 0 ? db.getUserYearPayments(state.user.id, now.getFullYear() - 1) : Promise.resolve([]),
    db.getUserUnavailRange(state.user.id, startISO, endISO)
  ]);

  const paidMonths = new Set([...yearPays, ...prevYearPays].filter((p) => p.is_paid).map((p) => p.year_month));
  const unavailMap = new Map(allUnavails.map((u) => [u.work_date, u]));
  const schedMap = new Map(allSched.map((sc) => [sc.work_date, sc]));
  const shiftMap = new Map(allShifts.map((s) => [s.work_date, s]));
  const noticeMap = new Map(allNotices.map((n) => [n.work_date, n.message]));
  const cowByDate = new Map();
  for (const cw of allCoworkers) {
    if (cw.user_id === state.user.id) continue;
    if (!cowByDate.has(cw.work_date)) cowByDate.set(cw.work_date, []);
    cowByDate.get(cw.work_date).push(cw);
  }

  const relevantWeekNotices = allNotices
    .filter((n) => schedMap.has(n.work_date) && n.message)
    .sort((a, b) => a.work_date.localeCompare(b.work_date));

  // Tutti i 7 giorni della settimana corrente + tutti i turni già programmati nelle settimane successive
  const dateSet = new Set(weekDays);
  for (const sc of allSched) {
    if (sc.lunch || sc.dinner) dateSet.add(sc.work_date);
  }
  const sortedDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b));

  state.heroCards = sortedDates.map((iso) => {
    const sc = schedMap.get(iso) || null;
    const sh = shiftMap.get(iso) || null;
    const dayNotice = sc && noticeMap.get(iso) ? { work_date: iso, message: noticeMap.get(iso) } : null;
    const coworkers = sc ? (cowByDate.get(iso) || []) : [];
    const specUnav = unavailMap.get(iso) || null;
    const effUnav = iso > todayISO ? getEffectiveUnavailForDate(specUnav, state.user?.weekly_unavail, iso) : specUnav;
    return {
      dateISO: iso,
      sched: sc,
      shift: sh,
      dayNotice,
      coworkers,
      unavail: specUnav,
      effUnavail: effUnav,
      isMonthPaid: paidMonths.has(iso.slice(0, 7)),
      weekNotices: relevantWeekNotices
    };
  });

  if (prevDateISO) {
    const idx = state.heroCards.findIndex((c) => c.dateISO === prevDateISO);
    state.heroIndex = idx >= 0 ? idx : Math.max(0, sortedDates.indexOf(businessTodayISO));
  } else {
    // All'apertura mostra SEMPRE il giorno lavorativo corrente (cambia alle 03:00 di notte)
    const todayIdx = sortedDates.indexOf(businessTodayISO);
    state.heroIndex = todayIdx >= 0 ? todayIdx : 0;
  }
  drawCurrentHeroCard();
}

function drawCurrentHeroCard() {
  const ctx = state.heroCards[state.heroIndex];
  if (!ctx) return;
  state.todayContext = ctx;

  const todayISO = TU.todayISO();
  const bizDate = TU.businessNowDate();
  const bizTodayISO = TU.toDateISO(bizDate);
  const bizYest = new Date(bizDate.getFullYear(), bizDate.getMonth(), bizDate.getDate() - 1);
  const bizYestISO = TU.toDateISO(bizYest);
  const bizTom = new Date(bizDate.getFullYear(), bizDate.getMonth(), bizDate.getDate() + 1);
  const bizTomISO = TU.toDateISO(bizTom);
  const [y, m, d] = ctx.dateISO.split('-').map(Number);
  const dt = new Date(y, m - 1, d);

  const heroEl = $('emp-today-hero');
  heroEl.classList.toggle('is-off', !ctx.sched && !ctx.shift);

  $('today-hero-eyebrow').textContent = ctx.dateISO === bizTodayISO
    ? 'OGGI'
    : ctx.dateISO === bizYestISO
      ? 'IERI'
      : ctx.dateISO === bizTomISO
        ? 'DOMANI'
        : ctx.dateISO > bizTodayISO
          ? 'PROSSIMO GIORNO'
          : 'GIORNO PASSATO';

  $('hero-counter').textContent = `${state.heroIndex + 1} / ${state.heroCards.length}`;
  $('btn-hero-prev').disabled = state.heroIndex <= 0;
  $('btn-hero-next').disabled = state.heroIndex >= state.heroCards.length - 1;

  $('today-hero-date').textContent = dt.toLocaleDateString('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  });

  const statusEl = $('today-hero-status');
  if (ctx.shift) {
    if (ctx.shift.status === 'pending_approval') {
      statusEl.className = 'badge badge-pending';
      statusEl.textContent = ctx.shift.is_late_edit ? '🕒 In attesa (>5gg)' : '⏳ In attesa Capo';
    } else if (ctx.shift.status === 'rejected') {
      statusEl.className = 'badge badge-rejected';
      statusEl.textContent = '❌ Non approvato';
    } else {
      const h = Number(ctx.shift.total_hours || 0);
      statusEl.className = 'badge badge-paid';
      statusEl.textContent = `✅ Segnate ${h.toFixed(2)} h`;
    }
  } else if (ctx.sched) {
    statusEl.className = 'badge badge-open';
    statusEl.textContent = TU.isLateEdit(ctx.dateISO) ? '⚠️ Oltre 5gg' : 'Ore da inserire';
  } else {
    statusEl.className = 'badge badge-lock';
    statusEl.textContent = 'Giorno di riposo';
  }

  const slotsEl = $('today-hero-slots');
  if (ctx.sched) {
    const pills = [];
    if (ctx.sched.lunch) {
      pills.push(`<div class="hero-slot-pill">☀️ Pranzo dalle ${TU.formatTimeShort(ctx.sched.lunch_start || getDefaultSlotStart('lunch', state.user?.department))}</div>`);
    }
    if (ctx.sched.dinner) {
      pills.push(`<div class="hero-slot-pill">🌙 Cena dalle ${TU.formatTimeShort(ctx.sched.dinner_start || getDefaultSlotStart('dinner', state.user?.department))}</div>`);
    }
    slotsEl.innerHTML = pills.join('');
  } else if (ctx.shift) {
    const pills = [];
    if (ctx.shift.lunch_start && ctx.shift.lunch_end) {
      pills.push(`<div class="hero-slot-pill">☀️ Pranzo ${TU.formatTimeShort(ctx.shift.lunch_start)}–${TU.formatTimeShort(ctx.shift.lunch_end)}</div>`);
    }
    if (ctx.shift.dinner_start && ctx.shift.dinner_end) {
      pills.push(`<div class="hero-slot-pill">🌙 Cena ${TU.formatTimeShort(ctx.shift.dinner_start)}–${TU.formatTimeShort(ctx.shift.dinner_end)}</div>`);
    }
    slotsEl.innerHTML = pills.join('');
  } else if (ctx.effUnavail && ctx.dateISO > todayISO) {
    const u = ctx.effUnavail;
    const slotTxt = u.lunch && u.dinner ? 'Tutto il giorno' : u.lunch ? 'Pranzo' : 'Cena';
    const recSuffix = u.hasRecurring && !u.hasSpecific ? ' • 🔁 Fisso settimanale' : '';
    slotsEl.innerHTML = `<div class="hero-slot-pill">🚫 Indisponibile (${slotTxt}${recSuffix})</div>`;
  } else {
    slotsEl.innerHTML = '<div class="hero-slot-pill">🎉 Nessun turno in programma</div>';
  }

  const cowEl = $('today-hero-coworkers');
  if (ctx.sched && ctx.coworkers && ctx.coworkers.length > 0) {
    const lunchCows = ctx.sched.lunch
      ? ctx.coworkers.filter((c) => c.lunch).map((c) => `${escapeHtml(formatShortPersonName(c.full_name))} (${c.department})`)
      : [];
    const dinnerCows = ctx.sched.dinner
      ? ctx.coworkers.filter((c) => c.dinner).map((c) => `${escapeHtml(formatShortPersonName(c.full_name))} (${c.department})`)
      : [];
    const lines = [];
    if (lunchCows.length > 0) lines.push(`<div class="hero-cow-line">☀️ <strong>Pranzo:</strong> ${lunchCows.join(', ')}</div>`);
    if (dinnerCows.length > 0) lines.push(`<div class="hero-cow-line">🌙 <strong>Cena:</strong> ${dinnerCows.join(', ')}</div>`);
    if (lines.length > 0) {
      cowEl.innerHTML = `👥 <strong>Con te in turno</strong>${lines.join('')}`;
      cowEl.classList.remove('hidden');
    } else {
      cowEl.classList.add('hidden');
    }
  } else {
    cowEl.classList.add('hidden');
  }

  const hoursBtn = $('btn-hero-hours');
  const extraBtn = $('btn-hero-extra');
  const unavailBtn = $('btn-hero-unavail');
  const swapBtn = $('btn-hero-swap');

  if (ctx.dateISO > todayISO) {
    hoursBtn.disabled = true;
    hoursBtn.textContent = '📅 Turno futuro';
    extraBtn.classList.add('hidden');
    const hasLunch = Boolean(ctx.sched?.lunch);
    const hasDinner = Boolean(ctx.sched?.dinner);
    const lunchClosed = isRestaurantSlotClosed(ctx.dateISO, 'lunch');
    const dinnerClosed = isRestaurantSlotClosed(ctx.dateISO, 'dinner');
    const lunchBlocked = hasLunch || lunchClosed;
    const dinnerBlocked = hasDinner || dinnerClosed;
    const hasFreeSlot = !lunchBlocked || !dinnerBlocked;

    const effU = ctx.effUnavail;
    const effL = Boolean(effU?.lunch) && !hasLunch;
    const effD = Boolean(effU?.dinner) && !hasDinner;
    const hasEffUnav = effL || effD;

    // Indisponibilità consentita SOLO sugli slot aperti e non ancora assegnati
    if (hasFreeSlot || ctx.unavail || hasEffUnav) {
      unavailBtn.classList.remove('hidden');
      if (hasEffUnav) {
        const slotTxt = effL && effD ? 'tutto il giorno' : effL ? 'Pranzo' : 'Cena';
        const recTag = effU?.hasRecurring && !effU?.hasSpecific ? ' 🔁 fisso' : '';
        unavailBtn.classList.add('is-marked');
        unavailBtn.textContent = `🚫 Indisponibile (${slotTxt}${recTag}) — modifica`;
      } else {
        unavailBtn.classList.remove('is-marked');
        if (lunchBlocked && !dinnerBlocked) unavailBtn.textContent = '🚫 Segnala indisponibilità per Cena';
        else if (!lunchBlocked && dinnerBlocked) unavailBtn.textContent = '🚫 Segnala indisponibilità per Pranzo';
        else unavailBtn.textContent = '🚫 Segnala indisponibilità';
      }
    } else {
      unavailBtn.classList.add('hidden');
    }
    // Se il dipendente è in turno in questo giorno futuro, mostra "Proponi scambio turno"
    if (hasLunch || hasDinner) {
      swapBtn.classList.remove('hidden');
    } else {
      swapBtn.classList.add('hidden');
    }
  } else if (ctx.isMonthPaid) {
    hoursBtn.disabled = true;
    hoursBtn.textContent = '🔒 Mese saldato';
    extraBtn.classList.add('hidden');
    unavailBtn.classList.add('hidden');
    swapBtn.classList.add('hidden');
  } else {
    hoursBtn.disabled = false;
    unavailBtn.classList.add('hidden');
    // Su OGGI (se non ha ancora segnato ore) consente comunque di proporre scambio prima del turno!
    if (ctx.dateISO === todayISO && !ctx.shift && (ctx.sched?.lunch || ctx.sched?.dinner)) {
      swapBtn.classList.remove('hidden');
    } else {
      swapBtn.classList.add('hidden');
    }
    if (!ctx.sched && !ctx.shift) {
      hoursBtn.textContent = '⏱️ Inserisci orari';
    } else if (ctx.shift) {
      hoursBtn.textContent = '✏️ Modifica orari';
    } else {
      hoursBtn.textContent = '⏱️ Inserisci orari';
    }

    // Pulsante arancione sulla Hero Card SOLO sui mezzi turni:
    if (ctx.sched && ctx.sched.lunch && !ctx.sched.dinner) {
      extraBtn.textContent = '⚡ Hai lavorato anche a Cena?';
      extraBtn.classList.remove('hidden');
    } else if (ctx.sched && !ctx.sched.lunch && ctx.sched.dinner) {
      extraBtn.textContent = '⚡ Hai lavorato anche a Pranzo?';
      extraBtn.classList.remove('hidden');
    } else {
      extraBtn.classList.add('hidden');
    }
  }

  const noticeBtn = $('btn-hero-notices');
  if (ctx.dayNotice) {
    noticeBtn.classList.add('has-notice');
    noticeBtn.textContent = '📢 1 Avviso!';
  } else if (ctx.weekNotices.length > 0) {
    noticeBtn.classList.remove('has-notice');
    noticeBtn.textContent = `📢 Avvisi (${ctx.weekNotices.length})`;
  } else {
    noticeBtn.classList.remove('has-notice');
    noticeBtn.textContent = '📢 Avvisi';
  }

  syncWeekSelectedCell(ctx.dateISO);
}

function syncWeekSelectedCell(selectedISO) {
  const grid = $('emp-week-grid');
  if (!grid) return;
  grid.querySelectorAll('.emp-week-cell[data-week-iso]').forEach((el) => {
    el.classList.toggle('is-selected', el.getAttribute('data-week-iso') === selectedISO);
  });
}

function stepHeroCard(delta) {
  const next = state.heroIndex + delta;
  if (next < 0 || next >= state.heroCards.length) return;
  state.heroIndex = next;
  drawCurrentHeroCard();
}

async function focusHeroOnDate(iso) {
  const existingIdx = state.heroCards.findIndex((c) => c.dateISO === iso);
  if (existingIdx >= 0) {
    state.heroIndex = existingIdx;
    drawCurrentHeroCard();
  } else {
    const [y, m] = iso.split('-').map(Number);
    const [schedList, shiftList, noticeList, coworkers, payMonth, unavailList] = await Promise.all([
      db.getUserScheduledRange(state.user.id, iso, iso),
      db.getUserShiftsRange(state.user.id, iso, iso),
      db.getNoticesRange(iso, iso),
      db.getCoworkersRange(iso, iso),
      db.getUserMonthPayment(state.user.id, y, m - 1),
      db.getUserUnavailRange(state.user.id, iso, iso)
    ]);
    const sc = schedList[0] || null;
    const sh = shiftList[0] || null;
    const dayNotice = sc && noticeList[0]?.message ? { work_date: iso, message: noticeList[0].message } : null;
    const dayCows = sc ? coworkers.filter((c) => c.user_id !== state.user.id) : [];
    const weekNotices = state.heroCards[0]?.weekNotices || [];

    state.heroCards.push({
      dateISO: iso,
      sched: sc,
      shift: sh,
      dayNotice,
      coworkers: dayCows,
      unavail: unavailList[0] || null,
      isMonthPaid: Boolean(payMonth?.is_paid),
      weekNotices
    });
    // Mantiene sempre l'ordine cronologico (Lun -> Dom)
    state.heroCards.sort((a, b) => a.dateISO.localeCompare(b.dateISO));
    state.heroIndex = state.heroCards.findIndex((c) => c.dateISO === iso);
    drawCurrentHeroCard();
  }
  $('emp-today-hero').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function openTodayHoursAction() {
  const ctx = state.todayContext;
  if (!ctx) return;
  // Fix: blocca anche lo swipe destro su giorni futuri o mesi già saldati!
  if (ctx.dateISO > TU.todayISO()) {
    showToast('Non puoi inserire ore per un giorno futuro.');
    return;
  }
  if (ctx.isMonthPaid) {
    showToast('Questo mese è già stato saldato dal Capo e non è modificabile.');
    return;
  }
  openShiftModal({
    userId: state.user.id,
    empName: state.user.full_name,
    workDate: ctx.dateISO,
    rate: Number(ctx.shift?.hourly_rate_snapshot || state.user.hourly_rate || 0),
    isAdminOverride: false,
    isExtraRequest: !ctx.sched,
    scheduledHint: ctx.sched,
    existingShift: ctx.shift
  });
}

function openTodayUnavailModal() {
  const ctx = state.todayContext;
  if (!ctx || ctx.dateISO <= TU.todayISO()) return;
  const hasLunch = Boolean(ctx.sched?.lunch);
  const hasDinner = Boolean(ctx.sched?.dinner);
  const lunchClosed = isRestaurantSlotClosed(ctx.dateISO, 'lunch');
  const dinnerClosed = isRestaurantSlotClosed(ctx.dateISO, 'dinner');
  const lunchBlocked = hasLunch || lunchClosed;
  const dinnerBlocked = hasDinner || dinnerClosed;
  if (lunchBlocked && dinnerBlocked && !ctx.unavail) {
    showToast(hasLunch || hasDinner ? 'Sei già in turno: usa "Proponi scambio turno".' : 'Il ristorante è chiuso in questa giornata.');
    return;
  }
  state.unavailTargetDate = ctx.dateISO;
  const u = ctx.unavail;
  const effU = ctx.effUnavail;
  $('unavail-modal-title').textContent = `🚫 Indisponibilità — ${formatDayLabel(ctx.dateISO)}`;

  const chkL = $('unavail-lunch');
  const chkD = $('unavail-dinner');
  chkL.disabled = lunchBlocked;
  chkD.disabled = dinnerBlocked;
  chkL.checked = lunchBlocked ? false : (u ? Boolean(u.lunch) : (effU ? Boolean(effU.recLunch) : true));
  chkD.checked = dinnerBlocked ? false : (u ? Boolean(u.dinner) : (effU ? Boolean(effU.recDinner) : true));

  const recLHint = effU?.recLunch ? ' <span class="muted small-text">(🔁 fisso in Impostazioni)</span>' : '';
  const recDHint = effU?.recDinner ? ' <span class="muted small-text">(🔁 fisso in Impostazioni)</span>' : '';
  $('unavail-lunch-label').innerHTML = hasLunch
    ? '<span class="muted">☀️ Pranzo (già in turno — usa Scambio turno)</span>'
    : lunchClosed
      ? '<span class="muted">☀️ Pranzo (🚪 Locale chiuso)</span>'
      : `<strong>☀️ Non posso a Pranzo</strong>${recLHint}`;
  $('unavail-dinner-label').innerHTML = hasDinner
    ? '<span class="muted">🌙 Cena (già in turno — usa Scambio turno)</span>'
    : dinnerClosed
      ? '<span class="muted">🌙 Cena (🚪 Locale chiuso)</span>'
      : `<strong>🌙 Non posso a Cena</strong>${recDHint}`;

  $('unavail-reason').value = u?.reason || '';
  $('btn-remove-unavail').classList.toggle('hidden', !u);
  openModal('unavail-modal');
}

function openTodayExtraAction() {
  const ctx = state.todayContext;
  if (!ctx || ctx.dateISO > TU.todayISO() || ctx.isMonthPaid) return;
  openShiftModal({
    userId: state.user.id,
    empName: state.user.full_name,
    workDate: ctx.dateISO,
    rate: Number(ctx.shift?.hourly_rate_snapshot || state.user.hourly_rate || 0),
    isAdminOverride: false,
    isExtraRequest: true,
    scheduledHint: ctx.sched || null,
    existingShift: ctx.shift
  });
  // Se mancava solo Pranzo o solo Cena, apre subito spuntato anche lo slot mancante
  if (ctx.sched && ctx.sched.lunch && !ctx.sched.dinner) {
    $('chk-dinner').checked = true;
    $('dinner-times').classList.remove('hidden');
    syncEndSelectOptions('dinner', ctx.shift?.dinner_end ? TU.formatTimeShort(ctx.shift.dinner_end) : null);
    updateShiftPreview();
  } else if (ctx.sched && !ctx.sched.lunch && ctx.sched.dinner) {
    $('chk-lunch').checked = true;
    $('lunch-times').classList.remove('hidden');
    syncEndSelectOptions('lunch', ctx.shift?.lunch_end ? TU.formatTimeShort(ctx.shift.lunch_end) : null);
    updateShiftPreview();
  }
}

function openTodayNoticesModal() {
  const ctx = state.todayContext;
  const body = $('notice-modal-body');
  if (!ctx || (!ctx.dayNotice && ctx.weekNotices.length === 0)) {
    body.innerHTML = '<p class="muted" style="text-align:center;padding:12px;">Nessun avviso dal Capo per questo giorno o per questa settimana.</p>';
  } else {
    const blocks = [];
    if (ctx.dayNotice) {
      blocks.push(`
        <div class="week-notice-item" style="font-size:0.98rem;padding:12px 14px;">
          <strong>📢 AVVISO DEL ${formatDayLabel(ctx.dateISO).toUpperCase()}:</strong><br/>
          ${escapeHtml(ctx.dayNotice.message)}
        </div>
      `);
    }
    const others = ctx.weekNotices.filter((n) => n.work_date !== ctx.dateISO);
    if (others.length > 0) {
      blocks.push('<div class="muted small-text" style="margin-top:6px;">Altri avvisi della settimana:</div>');
      for (const n of others) {
        blocks.push(`<div class="week-notice-item"><strong>${formatDayLabel(n.work_date)}:</strong> ${escapeHtml(n.message)}</div>`);
      }
    }
    body.innerHTML = blocks.join('');
  }
  openModal('notice-modal');
}

function formatSwapSlotLabel(slot, timeLabel = '') {
  const base = slot === 'lunch' ? '☀️ Pranzo' : slot === 'dinner' ? '🌙 Cena' : '☀️ Pranzo + 🌙 Cena';
  return timeLabel ? `${base} • ${timeLabel}` : base;
}

function renderEmployeeSwapBanner(swaps) {
  const banner = $('emp-swap-banner');
  const list = $('emp-swap-list');
  const active = (swaps || []).filter((s) => s.status === 'pending_colleague');

  if (active.length === 0) {
    banner.classList.add('hidden');
    list.innerHTML = '';
    return;
  }

  banner.classList.remove('hidden');
  list.innerHTML = '';

  for (const s of active) {
    const isIncoming = s.target_id === state.user.id;
    const item = document.createElement('div');
    item.className = 'pending-item';
    const leg1Txt = `<strong>${formatDayLabel(s.work_date)}</strong> (${escapeHtml(formatSwapSlotLabel(s.slot, s.req_time_label))})`;
    const isTwoWay = Boolean(s.counter_work_date && s.counter_slot);
    const leg2Txt = isTwoWay
      ? `<strong>${formatDayLabel(s.counter_work_date)}</strong> (${escapeHtml(formatSwapSlotLabel(s.counter_slot, s.counter_time_label))})`
      : '';

    if (isIncoming) {
      const desc = isTwoWay
        ? `<strong>${escapeHtml(s.requester_name)}</strong> ti propone uno scambio: tu prendi ${leg1Txt} ↔️ lui/lei prende ${leg2Txt}`
        : `<strong>${escapeHtml(s.requester_name)}</strong> ti chiede di coprire ${leg1Txt}`;
      item.innerHTML = `
        <div>
          ${desc}
          ${s.note ? `<div class="small-text muted">📝 ${escapeHtml(s.note)}</div>` : ''}
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-approve btn-sm" data-swap-id="${s.id}" data-swap-action="accept">✅ Accetto</button>
          <button type="button" class="btn btn-danger btn-sm" data-swap-id="${s.id}" data-swap-action="reject">❌ Rifiuto</button>
        </div>
      `;
    } else {
      const desc = isTwoWay
        ? `Hai proposto a <strong>${escapeHtml(s.target_name)}</strong>: cedi ${leg1Txt} ↔️ prendi ${leg2Txt}`
        : `Hai proposto a <strong>${escapeHtml(s.target_name)}</strong> il turno di ${leg1Txt}`;
      item.innerHTML = `
        <div>
          ${desc}
          <div class="small-text muted">⏳ In attesa risposta di ${escapeHtml(s.target_name)} (appena accetta il calendario si aggiorna subito)</div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-sm" data-swap-id="${s.id}" data-swap-action="cancel">Annulla</button>
        </div>
      `;
    }
    list.appendChild(item);
  }
}

async function renderEmployeeWeek() {
  const days = TU.getWeekDays(state.empWeekMonday);
  $('emp-week-label').textContent = formatWeekRangeLabel(state.empWeekMonday);

  const [scheduled, notices, coworkers, weekShifts, weekUnavails, mySwaps] = await Promise.all([
    db.getUserScheduledRange(state.user.id, days[0], days[6]),
    db.getNoticesRange(days[0], days[6]),
    db.getCoworkersRange(days[0], days[6]),
    db.getUserShiftsRange(state.user.id, days[0], days[6]),
    db.getUserUnavailRange(state.user.id, days[0], days[6]),
    db.getMyShiftSwaps(state.user.id)
  ]);
  renderEmployeeSwapBanner(mySwaps);

  const schedMap = new Map(scheduled.map((sc) => [sc.work_date, sc]));
  const shiftMap = new Map(weekShifts.map((s) => [s.work_date, s]));
  const noticeMap = new Map(notices.map((n) => [n.work_date, n.message]));
  const unavailMap = new Map(weekUnavails.map((u) => [u.work_date, u]));
  const activeSwapDates = new Set();
  for (const s of (mySwaps || [])) {
    if (s.status === 'pending_colleague' || s.status === 'pending_approval') {
      activeSwapDates.add(s.work_date);
      if (s.counter_work_date) activeSwapDates.add(s.counter_work_date);
    }
  }
  const cowByDate = new Map();
  for (const cw of coworkers) {
    if (cw.user_id === state.user.id) continue;
    if (!cowByDate.has(cw.work_date)) cowByDate.set(cw.work_date, []);
    cowByDate.get(cw.work_date).push(cw.full_name.split(' ')[0]);
  }
  const todayISO = TU.todayISO();
  const bizTodayISO = TU.businessTodayISO();
  const selectedHeroISO = state.todayContext?.dateISO || bizTodayISO;

  const grid = $('emp-week-grid');
  grid.innerHTML = '';
  const visibleNotices = [];

  for (const iso of days) {
    const sc = schedMap.get(iso);
    const sh = shiftMap.get(iso);
    const specificUnav = unavailMap.get(iso) || null;
    const unav = iso > todayISO ? getEffectiveUnavailForDate(specificUnav, state.user?.weekly_unavail, iso) : specificUnav;
    const unavL = Boolean(unav?.lunch) && !sc?.lunch;
    const unavD = Boolean(unav?.dinner) && !sc?.dinner;
    const hasUnav = unavL || unavD;
    const isPureRecurring = hasUnav && !specificUnav;
    const hasActiveSwap = activeSwapDates.has(iso);
    const noticeMsg = sc ? noticeMap.get(iso) : null; // visibile SOLO se lavora quel giorno!
    if (noticeMsg) visibleNotices.push({ iso, msg: noticeMsg });

    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dayShort = dt.toLocaleDateString('it-IT', { weekday: 'short' });

    const needsHours = Boolean(sc && !sh && iso < todayISO);
    const hoursDone = Boolean(sh && iso <= todayISO);
    const isUnavailOnly = !sc && !sh && hasUnav;
    const isUnavailFull = isUnavailOnly && unavL && unavD;

    const stateClass = hoursDone
      ? 'hours-done'
      : needsHours
        ? 'needs-hours'
        : isUnavailOnly
          ? (isUnavailFull ? 'is-unavail is-unavail-full' : 'is-unavail')
          : (sc || sh)
            ? 'working'
            : 'is-off';

    const cell = document.createElement('div');
    cell.className = `emp-week-cell ${stateClass} ${iso === bizTodayISO ? 'today' : ''} ${iso === selectedHeroISO ? 'is-selected' : ''}`;
    cell.setAttribute('data-week-iso', iso);

    let slotsHtml = '<span class="slot-off">Riposo</span>';
    const metaBadges = [];

    if (sc) {
      const pills = [];
      if (sc.lunch) {
        const lt = sc.lunch_start ? ` ${TU.formatTimeShort(sc.lunch_start)}` : '';
        pills.push(`<span class="slot-pill slot-lunch">☀️${lt || ' Pranzo'}</span>`);
      } else if (unavL) {
        pills.push('<span class="slot-pill slot-barred">☀️ Pranzo</span>');
      }
      if (sc.dinner) {
        const dtStr = sc.dinner_start ? ` ${TU.formatTimeShort(sc.dinner_start)}` : '';
        pills.push(`<span class="slot-pill slot-dinner">🌙${dtStr || ' Cena'}</span>`);
      } else if (unavD) {
        pills.push('<span class="slot-pill slot-barred">🌙 Cena</span>');
      }
      if (sh) {
        const h = Number(sh.total_hours || 0).toFixed(1);
        metaBadges.push(`<span class="week-cell-badge-ok">✅ ${h}h</span>`);
      } else if (needsHours) {
        metaBadges.push('<span class="week-cell-badge-warn">⏰ Ore</span>');
      }
      if (hasActiveSwap) {
        metaBadges.push('<span class="week-cell-badge-swap">🔄 Scambio</span>');
      }
      if (noticeMsg) {
        metaBadges.push('<span class="slot-pill slot-notice">📢</span>');
      }
      slotsHtml = pills.join('');
    } else if (sh) {
      const h = Number(sh.total_hours || 0).toFixed(1);
      const label = sh.status === 'pending_approval' ? '⏳ Straord.' : '⚡ Straord.';
      slotsHtml = `<span class="slot-pill slot-notice">${label}</span>`;
      metaBadges.push(`<span class="week-cell-badge-ok">✅ ${h}h</span>`);
    } else if (hasUnav) {
      if (isUnavailFull) {
        slotsHtml = `<span class="week-unavail-full-label">🚫 Indisponibile</span>${isPureRecurring ? '<span class="week-unavail-rec">🔁 Fisso</span>' : ''}`;
      } else {
        const barredPills = [];
        if (unavL) barredPills.push('<span class="slot-pill slot-barred">☀️ Pranzo</span>');
        if (unavD) barredPills.push('<span class="slot-pill slot-barred">🌙 Cena</span>');
        if (isPureRecurring) barredPills.push('<span class="week-unavail-rec">🔁 Fisso</span>');
        slotsHtml = barredPills.join('');
      }
    }

    const todayPill = iso === bizTodayISO ? '<span class="week-today-tag">OGGI</span>' : '';
    cell.innerHTML = `
      <div class="emp-week-head">
        <div class="emp-week-day">${dayShort} ${todayPill}</div>
        <div class="emp-week-date">${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}</div>
      </div>
      <div class="emp-week-slots">${slotsHtml}</div>
      <div class="emp-week-meta">
        ${metaBadges.join('')}
        <span class="emp-week-chevron" aria-hidden="true">›</span>
      </div>
    `;

    // Cliccando apre il giorno nella Hero Card; tenendo premuto su un'indisponibilità chiede conferma per annullarla
    cell.style.cursor = 'pointer';
    cell.title = hasUnav
      ? (isPureRecurring
        ? 'Indisponibilità fissa settimanale (modificabile in ☰ → Impostazioni)'
        : 'Tocca per aprire in alto • Tieni premuto per annullare l\'indisponibilità')
      : 'Tocca per vedere questo giorno nella scheda in alto';

    let lpTimer = null;
    let didLongPress = false;
    let lpStartX = 0;
    let lpStartY = 0;

    if (hasUnav && iso > todayISO) {
      const triggerCancelUnavail = async () => {
        didLongPress = true;
        if (navigator.vibrate) navigator.vibrate(25);
        if (!specificUnav) {
          showToast('Indisponibilità fissa settimanale: modificala in ☰ → Impostazioni.');
          return;
        }
        if (!confirm(`Vuoi annullare la tua indisponibilità per ${formatDayLabel(iso)}?`)) return;
        try {
          await db.setUnavailability({
            userId: state.user.id,
            workDate: iso,
            lunch: false,
            dinner: false,
            reason: ''
          });
          showToast('Indisponibilità annullata!');
          await Promise.all([renderTodayHero(true), renderEmployeeWeek()]);
        } catch (err) {
          showToast('Errore: ' + err.message);
        }
      };

      const startLp = (x, y) => {
        didLongPress = false;
        lpStartX = x;
        lpStartY = y;
        clearTimeout(lpTimer);
        lpTimer = setTimeout(triggerCancelUnavail, 550);
      };
      const cancelLp = () => {
        clearTimeout(lpTimer);
        lpTimer = null;
      };

      cell.addEventListener('touchstart', (ev) => {
        if (ev.touches.length !== 1) return;
        startLp(ev.touches[0].clientX, ev.touches[0].clientY);
      }, { passive: true });
      cell.addEventListener('touchmove', (ev) => {
        if (!lpTimer || ev.touches.length !== 1) return;
        if (Math.abs(ev.touches[0].clientX - lpStartX) > 10 || Math.abs(ev.touches[0].clientY - lpStartY) > 10) {
          cancelLp();
        }
      }, { passive: true });
      cell.addEventListener('touchend', cancelLp, { passive: true });
      cell.addEventListener('touchcancel', cancelLp, { passive: true });
      cell.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        startLp(ev.clientX, ev.clientY);
      });
      cell.addEventListener('mouseup', cancelLp);
      cell.addEventListener('mouseleave', cancelLp);
      cell.addEventListener('contextmenu', (ev) => {
        if (unav) ev.preventDefault();
      });
    }

    cell.addEventListener('click', () => {
      if (didLongPress) {
        didLongPress = false;
        return;
      }
      focusHeroOnDate(iso);
    });

    grid.appendChild(cell);
  }

  const noticesBox = $('emp-week-notices');
  if (visibleNotices.length > 0) {
    noticesBox.classList.remove('hidden');
    noticesBox.innerHTML = visibleNotices
      .map((n) => `<div class="week-notice-item"><strong>📢 ${formatDayLabel(n.iso)}:</strong> ${escapeHtml(n.msg)}</div>`)
      .join('');
  } else {
    noticesBox.classList.add('hidden');
    noticesBox.innerHTML = '';
  }
}

async function renderEmployeeMonth() {
  $('emp-month-label').textContent = formatMonthTitle(state.empYear, state.empMonth);
  $('emp-kpi-rate').textContent = `${Number(state.user.hourly_rate || 0).toLocaleString('it-IT', { minimumFractionDigits: 2 })} €/h`;

  const [shifts, payment] = await Promise.all([
    db.getUserShifts(state.user.id, state.empYear, state.empMonth),
    db.getUserMonthPayment(state.user.id, state.empYear, state.empMonth)
  ]);

  let totalHours = 0;
  let totalEarn = 0;
  for (const s of shifts) {
    if (!isShiftApproved(s)) continue; // conta solo turni approvati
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
    if (bon > 0) extraParts.push(`Mance +${TU.formatEur(bon)}`);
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
}

function animateTabPanel(el, swipeDir) {
  if (!el || !swipeDir) return;
  el.classList.remove('tab-anim-next', 'tab-anim-prev');
  void el.offsetWidth;
  el.classList.add(swipeDir > 0 ? 'tab-anim-next' : 'tab-anim-prev');
}

function switchEmployeeTab(tabName, swipeDir = 0) {
  state.activeEmpTab = tabName;
  $('nav-emp-mine').classList.toggle('active', tabName === 'mine');
  $('nav-emp-annual').classList.toggle('active', tabName === 'annual');
  $('nav-emp-schedule').classList.toggle('active', tabName === 'schedule');

  const pMine = $('emp-personal-section');
  const pAnn = $('emp-annual-section');
  const pSched = $('super-schedule-mount');
  pMine.classList.toggle('hidden', tabName !== 'mine');
  pAnn.classList.toggle('hidden', tabName !== 'annual');
  pSched.classList.toggle('hidden', tabName !== 'schedule');

  const activeEl = tabName === 'mine' ? pMine : tabName === 'annual' ? pAnn : pSched;
  animateTabPanel(activeEl, swipeDir);
}

const MONTHS_SHORT_IT = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];
const WEEKDAYS_SHORT_IT = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'];

function formatCompactChartVal(val, mode) {
  if (val <= 0) return '';
  if (mode === 'hours') return `${Math.round(val)}h`;
  if (val >= 1000) return `${(val / 1000).toFixed(1).replace('.', ',')}k€`;
  return `${Math.round(val)}€`;
}

function renderAnnualBarChart(containerEl, monthsData, mode, onMonthClick) {
  containerEl.innerHTML = '';
  const values = monthsData.map((m) => (mode === 'hours' ? m.hours : m.euro));
  const maxVal = Math.max(...values, 0);
  if (maxVal <= 0) {
    containerEl.innerHTML = '<p class="muted" style="grid-column:1/-1;text-align:center;padding:30px 8px;">Nessun dato registrato per questo anno.</p>';
    return;
  }

  for (let m = 0; m < 12; m++) {
    const val = values[m];
    const pct = val > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 0;
    const isPeak = val > 0 && val === maxVal;
    const col = document.createElement('div');
    col.className = `ann-bar-col ${val <= 0 ? 'is-empty' : ''} ${isPeak ? 'is-peak' : ''}`;
    col.title = `${MONTHS_SHORT_IT[m]}: ${mode === 'hours' ? val.toFixed(1) + ' ore' : TU.formatEur(val)}`;
    col.innerHTML = `
      <div class="ann-bar-val">${formatCompactChartVal(val, mode)}</div>
      <div class="ann-bar-track">
        <div class="ann-bar-fill" style="height:${pct}%;"></div>
      </div>
      <div class="ann-bar-lbl">${MONTHS_SHORT_IT[m]}</div>
    `;
    if (val > 0 && onMonthClick) {
      col.addEventListener('click', () => onMonthClick(m));
    }
    containerEl.appendChild(col);
  }
}

function renderWeekdayHeatmap(containerEl, weekdayStats, titleText, showEuro) {
  const totalHours = weekdayStats.reduce((acc, w) => acc + w.hours, 0);
  const maxHours = Math.max(...weekdayStats.map((w) => w.hours), 0);
  if (totalHours <= 0) {
    containerEl.innerHTML = '';
    return;
  }

  const cellsHtml = weekdayStats.map((w, idx) => {
    const pct = Math.round((w.hours / totalHours) * 100);
    const intensity = maxHours > 0 ? (w.hours / maxHours) : 0;
    const alpha = (0.06 + intensity * 0.42).toFixed(2);
    const bgStyle = `background: rgba(122, 28, 51, ${alpha});`;
    const subTxt = showEuro ? TU.formatEur(w.euro) : `${w.count} ${w.count === 1 ? 'turno' : 'turni'}`;
    return `
      <div class="ann-heat-cell" style="${bgStyle}">
        <div class="ann-heat-day">${WEEKDAYS_SHORT_IT[idx]}</div>
        <div class="ann-heat-pct">${pct}%</div>
        <div class="ann-heat-sub">${w.hours.toFixed(0)}h • ${subTxt}</div>
      </div>
    `;
  }).join('');

  containerEl.innerHTML = `
    ${titleText ? `<div class="ann-heatmap-title">${titleText}</div>` : ''}
    <div class="ann-heatmap-grid">${cellsHtml}</div>
  `;
}

function formatYoYBadge(curr, prev, prevYear) {
  if (prev <= 0 && curr <= 0) return '';
  if (prev <= 0) return `<span class="yoy-pill yoy-flat">Primo anno con dati</span>`;
  const diffPct = ((curr - prev) / prev) * 100;
  const sign = diffPct > 0 ? '+' : '';
  const cls = diffPct > 1 ? 'yoy-up' : diffPct < -1 ? 'yoy-down' : 'yoy-flat';
  return `<span class="yoy-pill ${cls}">${sign}${diffPct.toFixed(1)}% vs ${prevYear}</span>`;
}

async function renderEmployeeAnnual() {
  $('emp-year-label').textContent = `Anno ${state.empAnnYear}`;

  const [shifts, payments] = await Promise.all([
    db.getUserYearShifts(state.user.id, state.empAnnYear),
    db.getUserYearPayments(state.user.id, state.empAnnYear)
  ]);

  const payMap = new Map(payments.map((p) => [p.year_month, p]));
  const monthsData = Array.from({ length: 12 }, (_, m) => ({
    monthIndex: m,
    days: 0,
    hours: 0,
    euro: 0
  }));
  const weekdayStats = Array.from({ length: 7 }, () => ({ hours: 0, euro: 0, count: 0 }));

  let totH = 0;
  let totEur = 0;
  let totDays = 0;
  let lunchCount = 0;
  let dinnerCount = 0;
  let doubleDays = 0;
  let totalTips = 0;
  let paidEuro = 0;
  let unpaidEuro = 0;

  for (const s of shifts) {
    if (!isShiftApproved(s)) continue;
    const [yy, mm, dd] = s.work_date.split('-').map(Number);
    const mIdx = mm - 1;
    const wd = (new Date(yy, mm - 1, dd).getDay() + 6) % 7; // 0=Lun .. 6=Dom
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || state.user.hourly_rate || 0);
    const eur = h * rate;
    const hasL = Boolean(s.lunch_start && s.lunch_end);
    const hasD = Boolean(s.dinner_start && s.dinner_end);

    monthsData[mIdx].days += 1;
    monthsData[mIdx].hours += h;
    monthsData[mIdx].euro += eur;
    weekdayStats[wd].hours += h;
    weekdayStats[wd].euro += eur;
    weekdayStats[wd].count += 1;

    totH += h;
    totEur += eur;
    totDays += 1;
    if (hasL) lunchCount += 1;
    if (hasD) dinnerCount += 1;
    if (hasL && hasD) doubleDays += 1;
  }

  let workedMonths = 0;
  let bestMonth = null;
  const listEl = $('emp-ann-months-list');
  listEl.innerHTML = '';

  for (let m = 11; m >= 0; m--) {
    const md = monthsData[m];
    const ym = TU.yearMonthKey(state.empAnnYear, m);
    const pay = payMap.get(ym);
    const bon = Number(pay?.bonus_eur || 0);
    const adv = Number(pay?.advance_eur || 0);
    if (md.days === 0 && bon <= 0) continue;

    workedMonths++;
    md.euro += bon;
    totEur += bon;
    totalTips += bon;

    if (pay?.is_paid) paidEuro += md.euro;
    else unpaidEuro += md.euro;

    if (!bestMonth || md.euro > bestMonth.euro) {
      bestMonth = { monthIndex: m, euro: md.euro, hours: md.hours };
    }

    const monthName = new Date(state.empAnnYear, m, 1).toLocaleDateString('it-IT', { month: 'long' });
    const payBadge = pay?.is_paid
      ? '<span class="badge badge-paid">✅ Pagato</span>'
      : '<span class="badge badge-unpaid">⏳ Da pagare</span>';

    const metaParts = [`${md.days} ${md.days === 1 ? 'giorno' : 'giorni'} lavorati`];
    if (bon > 0) metaParts.push(`Mance +${TU.formatEur(bon)}`);
    if (adv > 0) metaParts.push(`Acconto -${TU.formatEur(adv)}`);

    const row = document.createElement('div');
    row.className = 'summary-row';
    row.innerHTML = `
      <div>
        <div class="summary-name" style="text-transform:capitalize;">
          ${monthName} ${state.empAnnYear} ${payBadge}
        </div>
        <div class="summary-meta">${metaParts.join(' • ')}</div>
      </div>
      <div class="summary-amounts">
        <div class="summary-total-eur">${TU.formatEur(md.euro)}</div>
        <div class="summary-total-h">${md.hours.toFixed(2)} ore</div>
      </div>
    `;
    row.addEventListener('click', () => {
      openEmployeeMonthDetailModal(state.empAnnYear, m);
    });
    listEl.appendChild(row);
  }

  if (workedMonths === 0) {
    listEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun mese lavorato in questo anno.</p>';
  }

  $('emp-ann-hours').textContent = `${totH.toFixed(2)} h`;
  $('emp-ann-hours-sub').textContent = totDays > 0 ? `Media ${(totH / totDays).toFixed(1)} h / giorno` : '';
  $('emp-ann-earn').textContent = TU.formatEur(totEur);
  $('emp-ann-earn-sub').textContent = workedMonths > 0 ? `Media ${TU.formatEur(totEur / workedMonths)} / mese` : '';
  $('emp-ann-months').textContent = String(workedMonths);
  $('emp-ann-days-sub').textContent = `${totDays} ${totDays === 1 ? 'giorno lavorato' : 'giorni lavorati'}`;

  // Grafico 12 mesi (salvato in cache per switch rapido € / Ore)
  state.empAnnualCache = { monthsData, year: state.empAnnYear };
  renderAnnualBarChart($('emp-ann-chart'), monthsData, state.empChartMode, (m) => {
    openEmployeeMonthDetailModal(state.empAnnYear, m);
  });

  // Highlights "Il tuo anno in sintesi"
  const bestLabel = bestMonth
    ? `${MONTHS_SHORT_IT[bestMonth.monthIndex]} (${TU.formatEur(bestMonth.euro)})`
    : '—';
  $('emp-ann-highlights').innerHTML = `
    <div class="ann-hl-card">
      <div class="ann-hl-label">🏆 Mese migliore</div>
      <div class="ann-hl-val">${bestLabel}</div>
      <div class="ann-hl-sub">${bestMonth ? bestMonth.hours.toFixed(1) + ' ore lavorate' : 'Nessun turno'}</div>
    </div>
    <div class="ann-hl-card">
      <div class="ann-hl-label">📅 Giorni lavorati</div>
      <div class="ann-hl-val">${totDays}</div>
      <div class="ann-hl-sub">${doubleDays} ${doubleDays === 1 ? 'turno doppio' : 'turni doppi'} (P+C)</div>
    </div>
    <div class="ann-hl-card">
      <div class="ann-hl-label">💶 Mance ricevute</div>
      <div class="ann-hl-val">${TU.formatEur(totalTips)}</div>
      <div class="ann-hl-sub">Incluse nel totale anno</div>
    </div>
    <div class="ann-hl-card">
      <div class="ann-hl-label">📊 Media mensile</div>
      <div class="ann-hl-val">${workedMonths > 0 ? TU.formatEur(totEur / workedMonths) : '0,00 €'}</div>
      <div class="ann-hl-sub">${workedMonths > 0 ? (totH / workedMonths).toFixed(1) + ' h / mese' : '—'}</div>
    </div>
  `;

  // Barra Già incassato vs In attesa
  const payTot = paidEuro + unpaidEuro;
  const paidPct = payTot > 0 ? Math.round((paidEuro / payTot) * 100) : 0;
  const unpaidPct = payTot > 0 ? 100 - paidPct : 0;

  $('emp-ann-splits').innerHTML = `
    <div class="ann-split-box" style="grid-column:1 / -1;">
      <div class="ann-split-title">💰 Già incassato vs ⏳ In attesa</div>
      <div class="ann-split-bar">
        <div class="ann-split-seg seg-paid" style="width:${paidPct}%;"></div>
        <div class="ann-split-seg seg-unpaid" style="width:${unpaidPct}%;"></div>
      </div>
      <div class="ann-split-legend">
        <span>✅ Pagato: <strong>${TU.formatEur(paidEuro)}</strong> (${paidPct}%)</span>
        <span>⏳ In attesa: <strong>${TU.formatEur(unpaidEuro)}</strong> (${unpaidPct}%)</span>
      </div>
    </div>
  `;

  renderWeekdayHeatmap($('emp-ann-weekdays'), weekdayStats, '🔥 I giorni della settimana in cui lavori di più', false);
}

async function openEmployeeMonthDetailModal(year, monthIndex) {
  $('emp-md-title').textContent = `Turni di ${formatMonthTitle(year, monthIndex)}`;
  const shifts = await db.getUserShifts(state.user.id, year, monthIndex);
  const listEl = $('emp-md-list');
  listEl.innerHTML = '';

  let totH = 0;
  let totEur = 0;
  for (const s of shifts) {
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || state.user.hourly_rate || 0);
    if (isShiftApproved(s)) {
      totH += h;
      totEur += h * rate;
    }
    const parts = [];
    if (s.lunch_start && s.lunch_end) parts.push(`☀️ ${TU.formatTimeShort(s.lunch_start)}–${TU.formatTimeShort(s.lunch_end)}`);
    if (s.dinner_start && s.dinner_end) parts.push(`🌙 ${TU.formatTimeShort(s.dinner_start)}–${TU.formatTimeShort(s.dinner_end)}`);
    if (s.notes) parts.push(`📝 ${escapeHtml(s.notes)}`);

    const statusTag = s.status === 'pending_approval'
      ? '<span class="badge badge-pending">⏳ In attesa</span>'
      : s.status === 'rejected'
        ? '<span class="badge badge-rejected">❌ Non approvato</span>'
        : '';

    const row = document.createElement('div');
    row.className = 'day-row has-shift';
    row.innerHTML = `
      <div class="day-main">
        <div class="day-title">${formatDayLabel(s.work_date)} ${statusTag}</div>
        <div class="day-shifts-text">${parts.join(' • ')}</div>
      </div>
      <div class="day-right">
        <div class="day-hours">${h.toFixed(2)} h</div>
        <div class="day-earn">${isShiftApproved(s) ? TU.formatEur(h * rate) : '—'}</div>
      </div>
    `;
    listEl.appendChild(row);
  }

  $('emp-md-sub').textContent = `Totale confermato: ${totH.toFixed(2)} ore — ${TU.formatEur(totEur)}`;
  openModal('emp-month-detail-modal');
}

// ============================================================================
// VISTA CAPO (ADMIN)
// ============================================================================
async function renderPendingAlerts() {
  const [pending, unseenSwaps] = await Promise.all([
    db.getPendingExtraShifts(),
    db.getUnseenApprovedSwaps()
  ]);
  const card = $('admin-pending-alerts');
  const list = $('pending-alerts-list');
  const totalCount = pending.length + unseenSwaps.length;

  if (totalCount === 0) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  if (pending.length > 0 && unseenSwaps.length > 0) {
    $('pending-alert-title').textContent = `🔔 ${pending.length} da confermare • ℹ️ ${unseenSwaps.length} ${unseenSwaps.length === 1 ? 'scambio effettuato' : 'scambi effettuati'}`;
  } else if (pending.length > 0) {
    $('pending-alert-title').textContent = `🔔 ${pending.length} ${pending.length === 1 ? 'turno' : 'turni'} da confermare (straordinari / modifiche >5gg)`;
  } else {
    $('pending-alert-title').textContent = `ℹ️ ${unseenSwaps.length} ${unseenSwaps.length === 1 ? 'scambio turno effettuato' : 'scambi turno effettuati'} (calendario già aggiornato)`;
  }
  list.innerHTML = '';

  // Avvisi informativi (non bloccanti) per gli scambi già completati in automatico
  for (const sw of unseenSwaps) {
    const item = document.createElement('div');
    item.className = 'pending-item';
    const isTwoWay = Boolean(sw.counter_work_date && sw.counter_slot);
    const leg1 = `<strong>${formatDayLabel(sw.work_date)}</strong> (${escapeHtml(formatSwapSlotLabel(sw.slot, sw.req_time_label))})`;
    const leg2 = isTwoWay
      ? ` ⇄ <strong>${formatDayLabel(sw.counter_work_date)}</strong> (${escapeHtml(formatSwapSlotLabel(sw.counter_slot, sw.counter_time_label))})`
      : '';
    const arrow = isTwoWay ? '↔️' : '➔';
    item.innerHTML = `
      <div>
        <span class="badge badge-open">ℹ️ Scambio effettuato</span> ${deptBadge(sw.department)}
        <strong>${escapeHtml(sw.requester_name)}</strong> ${arrow} <strong>${escapeHtml(sw.target_name)}</strong>
        — ${leg1}${leg2}
        <div class="small-text muted">
          Calendario e orari già aggiornati automaticamente${sw.note ? ` • 📝 ${escapeHtml(sw.note)}` : ''}
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary btn-sm" data-dismiss-swap-id="${sw.id}">✅ Ho visto</button>
      </div>
    `;
    list.appendChild(item);
  }

  for (const s of pending) {
    const parts = [];
    if (s.lunch_start && s.lunch_end) parts.push(`☀️ ${TU.formatTimeShort(s.lunch_start)}–${TU.formatTimeShort(s.lunch_end)}`);
    if (s.dinner_start && s.dinner_end) parts.push(`🌙 ${TU.formatTimeShort(s.dinner_start)}–${TU.formatTimeShort(s.dinner_end)}`);
    const empName = s.employee ? s.employee.full_name : 'Dipendente';
    const reasonBadges = [];
    if (s.is_late_edit) reasonBadges.push('<span class="badge badge-warn">🕒 Modifica dopo &gt;5 giorni</span>');
    if (s.is_extra) reasonBadges.push('<span class="badge badge-pending">⚡ Turno straordinario</span>');

    const item = document.createElement('div');
    item.className = 'pending-item';
    item.innerHTML = `
      <div>
        <strong>${escapeHtml(empName)}</strong> ${s.employee ? deptBadge(s.employee.department) : ''}
        — <strong>${formatDayLabel(s.work_date)}</strong> ${reasonBadges.join(' ')}
        <div class="small-text muted">
          ${parts.join(' • ')} • <strong>${Number(s.total_hours || 0).toFixed(2)} h</strong>
          ${s.notes ? ` • 📝 ${escapeHtml(s.notes)}` : ''}
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-approve btn-sm" data-review-id="${s.id}" data-approve="true">✅ Approva</button>
        <button type="button" class="btn btn-danger btn-sm" data-review-id="${s.id}" data-approve="false">❌ Rifiuta</button>
      </div>
    `;
    list.appendChild(item);
  }
}

async function renderAdminSchedule() {
  const days = TU.getWeekDays(state.admWeekMonday);
  const todayISO = TU.todayISO();
  const weekLabelText = `Settimana ${formatWeekRangeLabel(state.admWeekMonday)}`;
  $('adm-week-label').textContent = weekLabelText;
  $('print-week-title').textContent = `Vikos Turni — ${weekLabelText}`;

  const todayInWeek = todayISO >= days[0] && todayISO <= days[6];
  const [employees, scheduled, notices, weekUnavails, todaySchedExtra, todayNoticeExtra] = await Promise.all([
    db.getSchedulableEmployees(),
    db.getAllScheduledRange(days[0], days[6]),
    db.getNoticesRange(days[0], days[6]),
    db.getAllUnavailRange(days[0], days[6]),
    todayInWeek ? Promise.resolve(null) : db.getAllScheduledRange(todayISO, todayISO),
    todayInWeek ? Promise.resolve(null) : db.getNoticesRange(todayISO, todayISO)
  ]);

  const empById = new Map(employees.map((e) => [e.id, e]));
  const noticeMap = new Map(notices.map((n) => [n.work_date, n.message]));
  const schedMap = new Map();
  for (const sc of scheduled) {
    schedMap.set(`${sc.user_id}_${sc.work_date}`, sc);
  }

  // 1) Scheda "Oggi al Vikos"
  const todaySched = todayInWeek ? scheduled.filter((sc) => sc.work_date === todayISO) : (todaySchedExtra || []);
  const todayNoticeMsg = todayInWeek ? (noticeMap.get(todayISO) || '') : (todayNoticeExtra?.[0]?.message || '');
  renderAdminTodayOverview(todayISO, employees, todaySched, todayNoticeMsg);

  // 2) Box riepilogo compatto Indisponibilità della settimana (specifiche + fisse settimanali)
  const unavBox = $('sched-week-unavails');
  const specUnavByKey = new Map();
  for (const u of (weekUnavails || [])) {
    if (u.lunch || u.dinner) specUnavByKey.set(`${u.user_id}_${u.work_date}`, u);
  }
  const activeUnav = [];
  for (const iso of days) {
    for (const emp of employees) {
      if (!emp.is_active) continue;
      const eff = getEffectiveUnavailForDate(specUnavByKey.get(`${emp.id}_${iso}`), emp.weekly_unavail, iso);
      if (eff) {
        activeUnav.push({ user_id: emp.id, work_date: iso, ...eff });
      }
    }
  }
  if (activeUnav.length === 0) {
    unavBox.classList.add('hidden');
    unavBox.innerHTML = '';
  } else {
    const pills = activeUnav.map((u) => {
      const emp = empById.get(u.user_id);
      const slotTxt = u.lunch && u.dinner ? 'tutto il giorno' : u.lunch ? 'Pranzo' : 'Cena';
      const recTag = u.hasRecurring ? ' 🔁' : '';
      const reasonTxt = u.reason ? ` — ${escapeHtml(u.reason)}` : '';
      return `<span class="week-unavail-pill">${escapeHtml(formatShortPersonName(emp.full_name))}: ${formatDayLabel(u.work_date)} (${slotTxt}${recTag})${reasonTxt}</span>`;
    }).join('');
    unavBox.innerHTML = `<strong>🚫 Indisponibilità questa settimana (${activeUnav.length}):</strong><div class="week-unavails-pills">${pills}</div>`;
    unavBox.classList.remove('hidden');
  }

  const cucinaEmps = employees.filter((e) => e.is_active && e.department === 'cucina');
  const salaEmps = employees.filter((e) => e.is_active && e.department !== 'cucina');

  // Aggiorna stato Bozza vs Pubblicato per questa settimana
  const hasDraft = scheduled.some((sc) => sc.is_draft);
  const hasAnyActive = scheduled.some((sc) => sc.eff_lunch || sc.eff_dinner);
  const pubBar = $('sched-publish-bar');
  const pubStatus = $('sched-publish-status');
  const pubBtn = $('btn-publish-week');
  const discardBtn = $('btn-discard-draft');
  if (!hasAnyActive && !hasDraft) {
    pubBar.className = 'sched-publish-bar';
    pubStatus.innerHTML = '<strong>Nessun turno inserito in questa settimana</strong>';
    pubBtn.classList.add('hidden');
    discardBtn.classList.add('hidden');
  } else if (hasDraft) {
    pubBar.className = 'sched-publish-bar has-draft';
    pubStatus.innerHTML = '<strong>🟡 Modifiche in bozza non ancora visibili ai dipendenti</strong><div class="small-text">I turni già pubblicati restano invariati finché non premi Pubblica.</div>';
    pubBtn.classList.remove('hidden');
    discardBtn.classList.remove('hidden');
  } else {
    pubBar.className = 'sched-publish-bar is-published';
    pubStatus.innerHTML = '<strong>✅ Turni pubblicati e visibili ai dipendenti</strong>';
    pubBtn.classList.add('hidden');
    discardBtn.classList.add('hidden');
  }

  renderDeptScheduleTable('sched-table-cucina', 'sched-stats-cucina', 'cucina', cucinaEmps, days, schedMap, noticeMap);
  renderDeptScheduleTable('sched-table-sala', 'sched-stats-sala', 'sala', salaEmps, days, schedMap, noticeMap);
}

function renderAdminTodayOverview(todayISO, employees, todayScheduled, todayNoticeMsg) {
  const [y, m, d] = todayISO.split('-').map(Number);
  const fullDate = new Date(y, m - 1, d).toLocaleDateString('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  });
  $('adm-today-title').textContent = fullDate;

  const noticeEl = $('adm-today-notice');
  if (todayNoticeMsg) {
    noticeEl.innerHTML = `<strong>📢 Avviso di oggi:</strong> ${escapeHtml(todayNoticeMsg)}`;
    noticeEl.classList.remove('hidden');
  } else {
    noticeEl.classList.add('hidden');
  }

  const empById = new Map(employees.map((e) => [e.id, e]));
  const lunchCucina = [];
  const lunchSala = [];
  const dinnerCucina = [];
  const dinnerSala = [];
  const uniqueWorking = new Set();

  for (const sc of todayScheduled) {
    const emp = empById.get(sc.user_id);
    if (!emp || !emp.is_active) continue;
    const name = formatShortPersonName(emp.full_name);
    if (sc.eff_lunch) {
      uniqueWorking.add(emp.id);
      const item = { name, time: TU.formatTimeShort(sc.eff_lunch_start || getDefaultSlotStart('lunch', emp.department)), draft: Boolean(sc.is_draft) };
      if (emp.department === 'cucina') lunchCucina.push(item);
      else lunchSala.push(item);
    }
    if (sc.eff_dinner) {
      uniqueWorking.add(emp.id);
      const item = { name, time: TU.formatTimeShort(sc.eff_dinner_start || getDefaultSlotStart('dinner', emp.department)), draft: Boolean(sc.is_draft) };
      if (emp.department === 'cucina') dinnerCucina.push(item);
      else dinnerSala.push(item);
    }
  }

  const totalUnique = uniqueWorking.size;
  $('adm-today-count').textContent = totalUnique === 1 ? '👥 1 persona oggi' : `👥 ${totalUnique} persone oggi`;

  const byTimeThenName = (a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name, 'it');
  const renderChips = (list, slotCls) => {
    if (list.length === 0) return '<span class="today-empty-txt">Nessuno in turno</span>';
    return list.sort(byTimeThenName).map((p) => `
      <span class="today-person-chip ${slotCls}${p.draft ? ' is-draft' : ''}">
        <span class="today-person-name">${escapeHtml(p.name)}</span>
        <span class="today-person-time">${p.time}</span>
      </span>
    `).join('');
  };

  const lunchTot = lunchCucina.length + lunchSala.length;
  const dinnerTot = dinnerCucina.length + dinnerSala.length;

  $('adm-today-grid').innerHTML = `
    <div class="today-slot-col today-slot-lunch">
      <div class="today-slot-head">
        <span class="today-slot-title">☀️ PRANZO</span>
        <span class="today-slot-badge">${lunchTot} ${lunchTot === 1 ? 'persona' : 'persone'}</span>
      </div>
      <div class="today-dept-block">
        <div class="today-dept-label">👨‍🍳 Cucina (${lunchCucina.length})</div>
        <div class="today-chips-wrap">${renderChips(lunchCucina, 'chip-lunch')}</div>
      </div>
      <div class="today-dept-block">
        <div class="today-dept-label">🍽️ Sala (${lunchSala.length})</div>
        <div class="today-chips-wrap">${renderChips(lunchSala, 'chip-lunch')}</div>
      </div>
    </div>

    <div class="today-slot-col today-slot-dinner">
      <div class="today-slot-head">
        <span class="today-slot-title">🌙 CENA</span>
        <span class="today-slot-badge">${dinnerTot} ${dinnerTot === 1 ? 'persona' : 'persone'}</span>
      </div>
      <div class="today-dept-block">
        <div class="today-dept-label">👨‍🍳 Cucina (${dinnerCucina.length})</div>
        <div class="today-chips-wrap">${renderChips(dinnerCucina, 'chip-dinner')}</div>
      </div>
      <div class="today-dept-block">
        <div class="today-dept-label">🍽️ Sala (${dinnerSala.length})</div>
        <div class="today-chips-wrap">${renderChips(dinnerSala, 'chip-dinner')}</div>
      </div>
    </div>
  `;
}

function renderDeptScheduleTable(containerId, statsId, deptKey, emps, days, schedMap, noticeMap) {
  const wrap = $(containerId);
  const statsEl = $(statsId);
  if (emps.length === 0) {
    wrap.innerHTML = '<p class="muted" style="text-align:center;padding:12px;">Nessun dipendente attivo in questo reparto.</p>';
    statsEl.innerHTML = '';
    return;
  }

  const todayISO = TU.todayISO();
  const empShiftCount = new Map(emps.map((e) => [e.id, { emp: e, shifts: 0, daysWorked: 0 }]));

  const rowsHtml = days.map((iso) => {
    const lunchPills = [];
    const dinnerPills = [];

    for (const emp of emps) {
      const sc = schedMap.get(`${emp.id}_${iso}`);
      if (!sc || (!sc.eff_lunch && !sc.eff_dinner)) continue;
      const shortName = escapeHtml(formatShortPersonName(emp.full_name));
      const draftCls = sc.is_draft ? ' sched-pill-draft' : '';
      const stat = empShiftCount.get(emp.id);
      stat.daysWorked += 1;

      if (sc.eff_lunch) {
        stat.shifts += 1;
        const lt = TU.formatTimeShort(sc.eff_lunch_start || getDefaultSlotStart('lunch', emp.department));
        lunchPills.push(`<span class="sched-pill sched-pill-lunch${draftCls}">${shortName} ${lt}</span>`);
      }
      if (sc.eff_dinner) {
        stat.shifts += 1;
        const dtStr = TU.formatTimeShort(sc.eff_dinner_start || getDefaultSlotStart('dinner', emp.department));
        dinnerPills.push(`<span class="sched-pill sched-pill-dinner${draftCls}">${shortName} ${dtStr}</span>`);
      }
    }

    const dayNotice = noticeMap.get(iso) || '';
    const noticeBadge = dayNotice ? ' <span class="badge badge-warn" title="Avviso presente">📢</span>' : '';
    const todayBadge = iso === todayISO ? ' <span class="badge badge-open">Oggi</span>' : '';

    const lunchClosed = isRestaurantSlotClosed(iso, 'lunch');
    const dinnerClosed = isRestaurantSlotClosed(iso, 'dinner');
    const covMini = `<span class="sched-cov-mini">☀️${lunchPills.length} • 🌙${dinnerPills.length}</span>`;
    const lunchEmptyHtml = lunchClosed ? '<span class="sched-closed-badge">🚪 Chiuso</span>' : '<span class="sched-empty">—</span>';
    const dinnerEmptyHtml = dinnerClosed ? '<span class="sched-closed-badge">🚪 Chiuso</span>' : '<span class="sched-empty">—</span>';

    return `
      <tr class="sched-row ${iso === todayISO ? 'today' : ''}" data-open-sched-day="${iso}" data-sched-dept="${deptKey}">
        <td class="sched-day-col">${formatDayLabel(iso)}${todayBadge}${noticeBadge}${covMini}</td>
        <td><div class="sched-pills-wrap">${lunchPills.length ? lunchPills.join('') : lunchEmptyHtml}</div></td>
        <td><div class="sched-pills-wrap">${dinnerPills.length ? dinnerPills.join('') : dinnerEmptyHtml}</div></td>
      </tr>
    `;
  }).join('');

  wrap.innerHTML = `
    <table class="sched-table">
      <thead>
        <tr>
          <th>Giorno</th>
          <th>☀️ Pranzo</th>
          <th>🌙 Cena</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;

  // Riepilogo turni e riposi settimanali per dipendente
  statsEl.innerHTML = Array.from(empShiftCount.values()).map(({ emp, shifts, daysWorked }) => {
    const daysOff = 7 - daysWorked;
    const name = escapeHtml(formatShortPersonName(emp.full_name));
    if (shifts === 0) {
      return `<span class="sched-stat-chip warn-zero-shifts"><strong>${name}</strong>: 0 turni</span>`;
    }
    if (daysOff === 0) {
      return `<span class="sched-stat-chip warn-zero-off"><strong>${name}</strong>: ${shifts} turni • ⚠️ 0 riposi</span>`;
    }
    return `<span class="sched-stat-chip"><strong>${name}</strong>: ${shifts} ${shifts === 1 ? 'turno' : 'turni'} (${daysOff} ${daysOff === 1 ? 'riposo' : 'riposi'})</span>`;
  }).join('');
}

async function openSchedDayModal(dateISO, deptKey) {
  state.schedModalState = { dateISO, deptKey };
  const deptTitle = deptKey === 'cucina' ? '👨‍🍳 Cucina' : '🍽️ Sala';
  $('sched-modal-title').textContent = `${deptTitle} — ${formatDayLabel(dateISO)}`;
  $('sched-modal-sub').textContent = 'Attiva ☀️ Pranzo o 🌙 Cena e scegli l\'orario di inizio';

  const [employees, scheduled, notices, unavails] = await Promise.all([
    db.getSchedulableEmployees(),
    db.getAllScheduledRange(dateISO, dateISO),
    db.getNoticesRange(dateISO, dateISO),
    db.getAllUnavailRange(dateISO, dateISO)
  ]);

  const deptEmps = employees.filter((e) => e.is_active && (deptKey === 'cucina' ? e.department === 'cucina' : e.department !== 'cucina'));
  const schedMap = new Map(scheduled.map((sc) => [sc.user_id, sc]));
  const unavailMap = new Map(unavails.map((u) => [u.user_id, u]));
  const notice = notices.find((n) => n.work_date === dateISO);
  $('sched-modal-notice').value = notice?.message || '';

  let lCount = 0;
  let dCount = 0;
  for (const emp of deptEmps) {
    const sc = schedMap.get(emp.id);
    if (sc?.eff_lunch) lCount++;
    if (sc?.eff_dinner) dCount++;
  }
  $('sched-modal-sub').textContent = `☀️ Pranzo: ${lCount} assegnati • 🌙 Cena: ${dCount} assegnati (tocca i nomi per aggiungere/togliere)`;

  const lunchStartOpts = buildTimeOptions(10, 15);
  const dinnerStartOpts = buildTimeOptions(17, 22);
  const makeTimeOptsHtml = (opts, selected) =>
    opts.map((t) => `<option value="${t}" ${t === selected ? 'selected' : ''}>${t}</option>`).join('');

  const listEl = $('sched-modal-list');
  listEl.innerHTML = deptEmps.map((emp) => {
    const sc = schedMap.get(emp.id);
    const lOn = Boolean(sc?.eff_lunch);
    const dOn = Boolean(sc?.eff_dinner);
    const lStart = TU.formatTimeShort(sc?.eff_lunch_start || getDefaultSlotStart('lunch', emp.department));
    const dStart = TU.formatTimeShort(sc?.eff_dinner_start || getDefaultSlotStart('dinner', emp.department));

    const lunchTimeSelect = lOn
      ? `<select class="sched-time-select" title="Orario inizio Pranzo"
           data-sched-time="lunch" data-sched-uid="${emp.id}" data-sched-date="${dateISO}"
           data-lunch="true" data-dinner="${dOn}" data-lunch-start="${lStart}" data-dinner-start="${dStart}">
           ${makeTimeOptsHtml(lunchStartOpts, lStart)}
         </select>`
      : '';

    const dinnerTimeSelect = dOn
      ? `<select class="sched-time-select" title="Orario inizio Cena"
           data-sched-time="dinner" data-sched-uid="${emp.id}" data-sched-date="${dateISO}"
           data-lunch="${lOn}" data-dinner="true" data-lunch-start="${lStart}" data-dinner-start="${dStart}">
           ${makeTimeOptsHtml(dinnerStartOpts, dStart)}
         </select>`
      : '';

    const unav = getEffectiveUnavailForDate(unavailMap.get(emp.id), emp.weekly_unavail, dateISO);
    let unavBadge = '';
    if (unav) {
      const slotDesc = unav.lunch && unav.dinner ? 'Tutto il giorno' : unav.lunch ? 'Pranzo' : 'Cena';
      const recTag = unav.hasRecurring ? ' 🔁 Fisso' : '';
      const reasonTxt = unav.reason ? ` — ${escapeHtml(unav.reason)}` : '';
      unavBadge = `<div style="margin-top:3px;"><span class="badge badge-rejected">🚫 Indisponibile (${slotDesc}${recTag}${reasonTxt})</span></div>`;
    }

    const lunchUnavWarn = Boolean(unav?.lunch) && !lOn;
    const dinnerUnavWarn = Boolean(unav?.dinner) && !dOn;
    const lunchWarnDesc = unav?.recLunch && !unav?.specLunch ? 'indisponibilità fissa settimanale' : (unav?.reason || 'indisponibilità segnalata');
    const dinnerWarnDesc = unav?.recDinner && !unav?.specDinner ? 'indisponibilità fissa settimanale' : (unav?.reason || 'indisponibilità segnalata');

    return `
      <div class="sched-emp-row">
        <div>
          <strong>${escapeHtml(emp.full_name)}</strong> ${deptBadge(emp.department)}
          ${unavBadge}
        </div>
        <div class="sched-toggle-group">
          <span class="sched-slot-wrap">
            <button type="button" class="sched-toggle ${lOn ? 'active-lunch' : (lunchUnavWarn ? 'is-unavail-slot' : '')}"
              data-sched-uid="${emp.id}" data-sched-date="${dateISO}" data-sched-slot="lunch"
              data-lunch="${lOn}" data-dinner="${dOn}" data-lunch-start="${lStart}" data-dinner-start="${dStart}"
              ${lunchUnavWarn ? `data-unavail-warn="true" data-emp-name="${escapeHtml(emp.full_name)}" data-unavail-desc="${escapeHtml(lunchWarnDesc)}"` : ''}>${lunchUnavWarn ? '🚫 ' : ''}☀️ Pranzo</button>
            ${lunchTimeSelect}
          </span>
          <span class="sched-slot-wrap">
            <button type="button" class="sched-toggle ${dOn ? 'active-dinner' : (dinnerUnavWarn ? 'is-unavail-slot' : '')}"
              data-sched-uid="${emp.id}" data-sched-date="${dateISO}" data-sched-slot="dinner"
              data-lunch="${lOn}" data-dinner="${dOn}" data-lunch-start="${lStart}" data-dinner-start="${dStart}"
              ${dinnerUnavWarn ? `data-unavail-warn="true" data-emp-name="${escapeHtml(emp.full_name)}" data-unavail-desc="${escapeHtml(dinnerWarnDesc)}"` : ''}>${dinnerUnavWarn ? '🚫 ' : ''}🌙 Cena</button>
            ${dinnerTimeSelect}
          </span>
        </div>
      </div>
    `;
  }).join('');

  openModal('sched-day-modal');
}

async function renderAdminSummary() {
  $('adm-month-label').textContent = formatMonthTitle(state.admYear, state.admMonth);

  const { start, end } = TU.getMonthRange(state.admYear, state.admMonth);
  const yestISO = TU.yesterdayISO();
  const pastEndISO = end < yestISO ? end : yestISO;

  const [employees, shifts, payments, pastScheduled] = await Promise.all([
    db.getAllEmployees(),
    db.getMonthShiftsAll(state.admYear, state.admMonth),
    db.getMonthPayments(state.admYear, state.admMonth),
    pastEndISO >= start ? db.getAllScheduledRange(start, pastEndISO) : Promise.resolve([])
  ]);

  // Calcola turni dimenticati (pianificati e pubblicati in giorni passati ma senza ore segnate)
  const loggedKeySet = new Set(shifts.map((s) => `${s.user_id}_${s.work_date}`));
  const missingByUser = new Map();
  for (const sc of pastScheduled) {
    if (sc.is_published === false || (!sc.lunch && !sc.dinner)) continue;
    if (!loggedKeySet.has(`${sc.user_id}_${sc.work_date}`)) {
      missingByUser.set(sc.user_id, (missingByUser.get(sc.user_id) || 0) + 1);
    }
  }

  state.admEmployees = employees;
  state.admMonthShifts = shifts;
  state.admMonthPayments = payments;

  const deptFilter = $('adm-dept-filter').value;
  const payFilter = $('adm-pay-filter').value;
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
    if (!emp.is_active && empShifts.length === 0) return false;
    const isPaid = Boolean(paymentByUser.get(emp.id)?.is_paid);
    if (payFilter === 'unpaid' && (isPaid || empShifts.length === 0)) return false;
    if (payFilter === 'paid' && !isPaid) return false;
    return true;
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
      if (!isShiftApproved(s)) continue;
      const h = Number(s.total_hours || 0);
      const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      empHours += h;
      empEuro += h * r;
      if (getShiftLongWarning(s)) hasLongShift = true;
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
    const warnBadge = hasLongShift ? '<span class="badge badge-warn">⚠️ Turno lungo</span>' : '';
    const missingCount = missingByUser.get(emp.id) || 0;
    const missingBadge = missingCount > 0
      ? `<span class="badge badge-pending">⏰ ${missingCount} ${missingCount === 1 ? 'turno mancante' : 'turni mancanti'}</span>`
      : '';
    const notesBadge = hasNotes ? '<span class="badge badge-open">📝 Note</span>' : '';

    const extraMeta = [];
    if (bon > 0) extraMeta.push(`Mance +${TU.formatEur(bon)}`);
    if (adv > 0) extraMeta.push(`Acconto -${TU.formatEur(adv)}`);

    const row = document.createElement('div');
    row.className = 'summary-row';
    row.innerHTML = `
      <div>
        <div class="summary-name">
          ${escapeHtml(emp.full_name)}
          ${deptBadge(emp.department)}
          ${payBadge}
          ${missingBadge}
          ${warnBadge}
          ${notesBadge}
          ${emp.is_active ? '' : '<span class="badge badge-archived">Ex dipendente</span>'}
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

  // Cronologia raggruppata per GIORNO (più recenti in alto); cliccando sul giorno si espande il resoconto dipendenti
  const empById = new Map(employees.map((e) => [e.id, e]));
  const allShiftsEl = $('adm-all-shifts-list');
  allShiftsEl.innerHTML = '';

  const filteredAllShifts = shifts
    .filter((s) => {
      const e = empById.get(s.user_id);
      return e && (deptFilter === 'all' || e.department === deptFilter);
    })
    .sort((a, b) => b.work_date.localeCompare(a.work_date));

  if (filteredAllShifts.length === 0) {
    allShiftsEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun turno registrato in questo mese.</p>';
    return;
  }

  // Raggruppa per data
  const shiftsByDate = new Map();
  for (const s of filteredAllShifts) {
    if (!shiftsByDate.has(s.work_date)) shiftsByDate.set(s.work_date, []);
    shiftsByDate.get(s.work_date).push(s);
  }

  const deptOrder = { cucina: 0, sala: 1, altro: 2 };
  const sortedDates = Array.from(shiftsByDate.keys()).sort((a, b) => b.localeCompare(a));

  for (const dateISO of sortedDates) {
    const dayShifts = shiftsByDate.get(dateISO).sort((a, b) => {
      const ea = empById.get(a.user_id);
      const eb = empById.get(b.user_id);
      const da = deptOrder[ea?.department] ?? 9;
      const db = deptOrder[eb?.department] ?? 9;
      if (da !== db) return da - db;
      return (ea?.full_name || '').localeCompare(eb?.full_name || '', 'it');
    });

    let dayHours = 0;
    let dayEuro = 0;
    let pendingCount = 0;
    let warnCount = 0;

    for (const s of dayShifts) {
      const emp = empById.get(s.user_id);
      const h = Number(s.total_hours || 0);
      const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      if (isShiftApproved(s)) {
        dayHours += h;
        dayEuro += h * rate;
      }
      if (s.status === 'pending_approval') pendingCount += 1;
      if (getShiftLongWarning(s)) warnCount += 1;
    }

    const details = document.createElement('details');
    details.className = 'adm-day-group';
    if (state.admExpandedDays.has(dateISO)) {
      details.open = true;
    }
    details.addEventListener('toggle', () => {
      if (details.open) state.admExpandedDays.add(dateISO);
      else state.admExpandedDays.delete(dateISO);
    });

    const empCountLabel = dayShifts.length === 1 ? '1 dipendente' : `${dayShifts.length} dipendenti`;
    const summaryBadges = [
      pendingCount > 0 ? `<span class="badge badge-pending">⏳ ${pendingCount} in attesa</span>` : '',
      warnCount > 0 ? `<span class="badge badge-warn">⚠️ ${warnCount} lungo</span>` : ''
    ].filter(Boolean).join(' ');

    const summary = document.createElement('summary');
    summary.className = 'adm-day-summary';
    summary.innerHTML = `
      <div class="adm-day-summary-left">
        <span class="adm-day-chevron" aria-hidden="true">▸</span>
        <div>
          <div class="day-title">${formatDayLabel(dateISO)} ${summaryBadges}</div>
          <div class="muted small-text">${empCountLabel} • tocca per espandere</div>
        </div>
      </div>
      <div class="day-right">
        <div class="day-hours">${dayHours.toFixed(2)} h</div>
        <div class="day-earn">${TU.formatEur(dayEuro)}</div>
      </div>
    `;
    details.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'adm-day-body';

    for (const s of dayShifts) {
      const emp = empById.get(s.user_id);
      const h = Number(s.total_hours || 0);
      const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      const parts = [];
      if (s.lunch_start && s.lunch_end) parts.push(`☀️ ${TU.formatTimeShort(s.lunch_start)}–${TU.formatTimeShort(s.lunch_end)}`);
      if (s.dinner_start && s.dinner_end) parts.push(`🌙 ${TU.formatTimeShort(s.dinner_start)}–${TU.formatTimeShort(s.dinner_end)}`);
      if (s.notes) parts.push(`📝 ${escapeHtml(s.notes)}`);

      const longWarnText = getShiftLongWarning(s);
      const badges = [
        deptBadge(emp.department),
        s.status === 'pending_approval' ? '<span class="badge badge-pending">⏳ In attesa</span>' : '',
        s.status === 'rejected' ? '<span class="badge badge-rejected">❌ Rifiutato</span>' : '',
        s.is_extra && isShiftApproved(s) ? '<span class="badge badge-paid">⚡ Extra</span>' : '',
        longWarnText ? `<span class="badge badge-warn">${longWarnText}</span>` : ''
      ].filter(Boolean).join(' ');

      const row = document.createElement('div');
      row.className = 'adm-day-emp-row';
      row.innerHTML = `
        <div class="day-main">
          <div class="day-title">${escapeHtml(emp.full_name)} ${badges}</div>
          <div class="day-shifts-text">${parts.join(' • ') || 'Nessun orario'}</div>
        </div>
        <div class="day-right">
          <div class="day-hours">${h.toFixed(2)} h</div>
          <div class="day-earn">${isShiftApproved(s) ? TU.formatEur(h * rate) : 'Non contato'}</div>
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
      body.appendChild(row);
    }

    details.appendChild(body);
    allShiftsEl.appendChild(details);
  }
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

  const { start, end } = TU.getMonthRange(state.admYear, state.admMonth);
  const [shifts, payment, scheduled] = await Promise.all([
    db.getUserShifts(emp.id, state.admYear, state.admMonth),
    db.getUserMonthPayment(emp.id, state.admYear, state.admMonth),
    db.getUserScheduledRange(emp.id, start, end)
  ]);

  state.detailShifts = shifts;
  const shiftByDate = new Map(shifts.filter((s) => s.status !== 'rejected').map((s) => [s.work_date, s]));
  state.detailPendingCount = shifts.filter((s) => s.status === 'pending_approval').length;
  state.detailMissingSlots = [];
  for (const sc of scheduled) {
    if (!sc.lunch && !sc.dinner) continue;
    const sh = shiftByDate.get(sc.work_date);
    const missLunch = Boolean(sc.lunch && !(sh && sh.lunch_start && sh.lunch_end));
    const missDinner = Boolean(sc.dinner && !(sh && sh.dinner_start && sh.dinner_end));
    if (missLunch || missDinner) {
      state.detailMissingSlots.push({
        work_date: sc.work_date,
        sched: sc,
        existingShift: sh || null,
        missLunch,
        missDinner
      });
    }
  }
  state.detailMissingSlots.sort((a, b) => a.work_date.localeCompare(b.work_date));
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
    if (isShiftApproved(s)) {
      totH += h;
      totEur += h * rate;
    }

    const parts = [];
    if (s.lunch_start && s.lunch_end) parts.push(`☀️ ${TU.formatTimeShort(s.lunch_start)}–${TU.formatTimeShort(s.lunch_end)}`);
    if (s.dinner_start && s.dinner_end) parts.push(`🌙 ${TU.formatTimeShort(s.dinner_start)}–${TU.formatTimeShort(s.dinner_end)}`);
    if (s.notes) parts.push(`📝 ${escapeHtml(s.notes)}`);

    const auditStr = s.updated_at
      ? `Salvato ${TU.formatDateTimeShort(s.updated_at)}${s.updated_by_admin ? ' (Capo)' : ''}`
      : '';
    const longWarnText = getShiftLongWarning(s);
    const longWarn = longWarnText ? `<span class="badge badge-warn">${longWarnText}</span>` : '';
    const extraBadge = s.status === 'pending_approval'
      ? '<span class="badge badge-pending">⏳ Straordinario in attesa</span>'
      : s.status === 'rejected'
        ? '<span class="badge badge-rejected">❌ Rifiutato</span>'
        : s.is_extra
          ? '<span class="badge badge-paid">⚡ Straordinario</span>'
          : '';

    const row = document.createElement('div');
    row.className = 'day-row editable has-shift';
    row.innerHTML = `
      <div class="day-main">
        <div class="day-title">${formatDayLabel(s.work_date)} <span class="badge badge-open">Modifica Admin</span> ${extraBadge} ${longWarn}</div>
        <div class="day-shifts-text">${parts.join(' • ')} (${TU.formatEur(rate)}/h)</div>
        ${auditStr ? `<div class="muted small-text">${auditStr}</div>` : ''}
      </div>
      <div class="day-right">
        <div class="day-hours">${h.toFixed(2)} h</div>
        <div class="day-earn">${isShiftApproved(s) ? TU.formatEur(h * rate) : 'Non contato'}</div>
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

  const box = $('pay-net-summary');
  box.classList.toggle('is-paid', paid);
  box.textContent = paid
    ? `✅ PAGATO — ${TU.formatEur(net)}`
    : `Da pagare: ${TU.formatEur(net)}`;

  const toggleBtn = $('btn-toggle-paid');
  const warnEl = $('pay-block-warning');
  const missing = state.detailMissingSlots || [];
  const pendingCnt = state.detailPendingCount || 0;
  const isBlocked = !paid && (missing.length > 0 || pendingCnt > 0);

  if (isBlocked) {
    const parts = [];
    if (missing.length > 0) {
      parts.push(`<strong>⚠️ Non puoi ancora saldare il mese:</strong> mancano le ore di <strong>${missing.length} ${missing.length === 1 ? 'turno assegnato' : 'turni assegnati'}</strong>.`);
      const rows = missing.map((m) => {
        const slotsTxt = m.missLunch && m.missDinner
          ? '☀️ Pranzo + 🌙 Cena'
          : m.missLunch ? '☀️ Pranzo' : '🌙 Cena';
        return `
          <div class="pay-missing-row">
            <span><strong>${formatDayLabel(m.work_date)}</strong> — ${slotsTxt}</span>
            <div class="btn-row">
              <button type="button" class="btn btn-primary btn-xs" data-pay-fill-date="${m.work_date}">⏱️ Inserisci ore</button>
              <button type="button" class="btn btn-secondary btn-xs" data-pay-absent-date="${m.work_date}">🚫 Era assente</button>
            </div>
          </div>
        `;
      }).join('');
      parts.push(`<div class="pay-missing-list">${rows}</div>`);
    }
    if (pendingCnt > 0) {
      parts.push(`<div>⏳ Ci sono anche <strong>${pendingCnt} ${pendingCnt === 1 ? 'turno straordinario' : 'turni straordinari'}</strong> in attesa di approvazione in cima alla schermata.</div>`);
    }
    warnEl.innerHTML = parts.join('');
    warnEl.classList.remove('hidden');
  } else {
    warnEl.classList.add('hidden');
    warnEl.innerHTML = '';
  }

  if (paid) {
    toggleBtn.disabled = false;
    toggleBtn.className = 'btn btn-danger btn-full btn-lg';
    toggleBtn.textContent = '↩️ Segna come DA PAGARE';
  } else if (isBlocked) {
    toggleBtn.disabled = true;
    toggleBtn.className = 'btn btn-secondary btn-full btn-lg';
    toggleBtn.textContent = '🚫 Completa prima tutti i turni del mese';
  } else {
    toggleBtn.disabled = false;
    toggleBtn.className = 'btn btn-approve btn-full btn-lg';
    toggleBtn.textContent = '✅ SEGNA COME PAGATO';
  }
}

async function renderAdminAnnual() {
  $('adm-year-label').textContent = `Anno ${state.annYear}`;
  const prevYear = state.annYear - 1;

  const [employees, shifts, yearPayments, prevShifts, prevPayments] = await Promise.all([
    db.getAllEmployees(),
    db.getYearShiftsAll(state.annYear),
    db.getYearPaymentsAll(state.annYear),
    db.getYearShiftsAll(prevYear),
    db.getYearPaymentsAll(prevYear)
  ]);

  const deptFilter = $('ann-dept-filter').value;
  const empMap = new Map(employees.map((e) => [e.id, e]));

  // Filtra i turni per reparto
  const filteredShifts = shifts.filter((s) => {
    const emp = empMap.get(s.user_id);
    if (!emp) return false;
    return deptFilter === 'all' || emp.department === deptFilter;
  });

  // Calcola totali anno precedente per confronto YoY
  let prevYearHours = 0;
  let prevYearEuro = 0;
  for (const s of prevShifts) {
    if (!isShiftApproved(s)) continue;
    const emp = empMap.get(s.user_id);
    if (!emp || (deptFilter !== 'all' && emp.department !== deptFilter)) continue;
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
    prevYearHours += h;
    prevYearEuro += h * rate;
  }
  for (const p of prevPayments) {
    const bon = Number(p.bonus_eur || 0);
    if (bon <= 0) continue;
    const emp = empMap.get(p.user_id);
    if (!emp || (deptFilter !== 'all' && emp.department !== deptFilter)) continue;
    prevYearEuro += bon;
  }

  // Raggruppa per mese (0..11), dipendente, reparto, slot, giorno settimana, straordinari
  const monthsData = Array.from({ length: 12 }, (_, m) => ({
    monthIndex: m,
    hours: 0,
    euro: 0,
    byEmp: new Map() // userId -> { emp, hours, euro }
  }));

  const empAnnual = new Map(); // userId -> { emp, hours, euro, tips, days, monthsSet, unpaidMonths }
  const weekdayStats = Array.from({ length: 7 }, () => ({ hours: 0, euro: 0, count: 0 }));

  let yearHours = 0;
  let yearEuro = 0;
  let yearTips = 0;
  let cucinaEuro = 0;
  let salaEuro = 0;
  let altroEuro = 0;
  let lunchHours = 0;
  let dinnerHours = 0;
  let extraHours = 0;
  let extraEuro = 0;

  for (const s of filteredShifts) {
    if (!isShiftApproved(s)) continue;
    const emp = empMap.get(s.user_id);
    if (!emp) continue;
    const [yy, mm, dd] = s.work_date.split('-').map(Number);
    const monthIndex = mm - 1;
    const wd = (new Date(yy, mm - 1, dd).getDay() + 6) % 7;
    const h = Number(s.total_hours || 0);
    const rate = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
    const eur = h * rate;

    yearHours += h;
    yearEuro += eur;
    if (emp.department === 'cucina') cucinaEuro += eur;
    else if (emp.department === 'sala') salaEuro += eur;
    else altroEuro += eur;

    const lh = s.lunch_start && s.lunch_end ? Math.max(0, TU.calcIntervalHours(s.lunch_start, s.lunch_end, false)) : 0;
    const dh = s.dinner_start && s.dinner_end ? Math.max(0, TU.calcIntervalHours(s.dinner_start, s.dinner_end, true)) : 0;
    lunchHours += lh;
    dinnerHours += dh;

    if (s.is_extra) {
      extraHours += h;
      extraEuro += eur;
    }

    weekdayStats[wd].hours += h;
    weekdayStats[wd].euro += eur;
    weekdayStats[wd].count += 1;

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
      empAnnual.set(emp.id, { emp, hours: 0, euro: 0, tips: 0, days: 0, monthsSet: new Set(), unpaidMonths: 0 });
    }
    const ea = empAnnual.get(emp.id);
    ea.hours += h;
    ea.euro += eur;
    ea.days += 1;
    ea.monthsSet.add(monthIndex);
  }

  const payByKey = new Map();
  for (const p of yearPayments) {
    payByKey.set(`${p.user_id}_${p.year_month}`, p);
    const bon = Number(p.bonus_eur || 0);
    if (bon <= 0) continue;
    const emp = empMap.get(p.user_id);
    if (!emp) continue;
    if (deptFilter !== 'all' && emp.department !== deptFilter) continue;
    const monthIndex = Number(p.year_month.split('-')[1]) - 1;
    if (monthIndex < 0 || monthIndex > 11) continue;

    yearEuro += bon;
    yearTips += bon;
    if (emp.department === 'cucina') cucinaEuro += bon;
    else if (emp.department === 'sala') salaEuro += bon;
    else altroEuro += bon;

    const mObj = monthsData[monthIndex];
    mObj.euro += bon;
    if (!mObj.byEmp.has(emp.id)) mObj.byEmp.set(emp.id, { emp, hours: 0, euro: 0 });
    mObj.byEmp.get(emp.id).euro += bon;

    if (!empAnnual.has(emp.id)) {
      empAnnual.set(emp.id, { emp, hours: 0, euro: 0, tips: 0, days: 0, monthsSet: new Set(), unpaidMonths: 0 });
    }
    empAnnual.get(emp.id).euro += bon;
    empAnnual.get(emp.id).tips += bon;
    empAnnual.get(emp.id).monthsSet.add(monthIndex);
  }

  // Calcola pagato vs da saldare su tutto l'anno (mese per mese per dipendente)
  let yearPaidEuro = 0;
  let yearUnpaidEuro = 0;
  for (let m = 0; m < 12; m++) {
    const ym = TU.yearMonthKey(state.annYear, m);
    for (const [uid, item] of monthsData[m].byEmp.entries()) {
      const pay = payByKey.get(`${uid}_${ym}`);
      if (pay?.is_paid) {
        yearPaidEuro += item.euro;
      } else {
        yearUnpaidEuro += item.euro;
        if (empAnnual.has(uid)) empAnnual.get(uid).unpaidMonths += 1;
      }
    }
  }

  const activeMonthsCount = monthsData.filter((m) => m.hours > 0 || m.euro > 0).length;
  const avgHourlyCost = yearHours > 0 ? (yearEuro / yearHours) : 0;

  $('ann-kpi-hours').textContent = `${yearHours.toFixed(2)} h`;
  $('ann-kpi-hours-yoy').innerHTML = formatYoYBadge(yearHours, prevYearHours, prevYear);
  $('ann-kpi-total').textContent = TU.formatEur(yearEuro);
  $('ann-kpi-total-yoy').innerHTML = formatYoYBadge(yearEuro, prevYearEuro, prevYear);
  $('ann-kpi-months').textContent = `${activeMonthsCount} / 12`;
  $('ann-kpi-avg-rate').textContent = avgHourlyCost > 0 ? `Costo medio ${TU.formatEur(avgHourlyCost)}/h` : 'Nessun dato';

  // Salva in cache per switch grafico & export annuale
  const sortedEmps = Array.from(empAnnual.values()).sort((a, b) => b.euro - a.euro);
  state.admAnnualCache = {
    year: state.annYear,
    deptFilter,
    monthsData,
    sortedEmps,
    yearHours,
    yearEuro,
    yearTips,
    yearPaidEuro,
    yearUnpaidEuro
  };

  // 1. Grafico a barre 12 mesi (click su barra salta al Mensile di quel mese!)
  renderAnnualBarChart($('adm-ann-chart'), monthsData, state.admChartMode, async (m) => {
    state.admYear = state.annYear;
    state.admMonth = m;
    switchAdminTab('summary');
    await renderAdminSummary();
  });

  // 2. Analisi costi e squadra (2 box puliti: Reparti e Pagamenti)
  const deptTot = cucinaEuro + salaEuro + altroEuro;
  const cucPct = deptTot > 0 ? Math.round((cucinaEuro / deptTot) * 100) : 0;
  const salPct = deptTot > 0 ? Math.round((salaEuro / deptTot) * 100) : 0;
  const altPct = deptTot > 0 ? Math.max(0, 100 - cucPct - salPct) : 0;

  const payTot = yearPaidEuro + yearUnpaidEuro;
  const paidPct = payTot > 0 ? Math.round((yearPaidEuro / payTot) * 100) : 0;
  const unpaidPct = payTot > 0 ? 100 - paidPct : 0;

  $('ann-splits-grid').innerHTML = `
    <div class="ann-split-box">
      <div class="ann-split-title">⚖️ Cucina vs Sala</div>
      <div class="ann-split-bar">
        <div class="ann-split-seg seg-cucina" style="width:${cucPct}%;"></div>
        <div class="ann-split-seg seg-sala" style="width:${salPct}%;"></div>
        <div class="ann-split-seg seg-altro" style="width:${altPct}%;"></div>
      </div>
      <div class="ann-split-legend">
        <span>👨‍🍳 Cucina: <strong>${TU.formatEur(cucinaEuro)}</strong> (${cucPct}%)</span>
        <span>🍽️ Sala: <strong>${TU.formatEur(salaEuro)}</strong> (${salPct}%)</span>
      </div>
    </div>

    <div class="ann-split-box">
      <div class="ann-split-title">💰 Pagato vs ⏳ Da saldare</div>
      <div class="ann-split-bar">
        <div class="ann-split-seg seg-paid" style="width:${paidPct}%;"></div>
        <div class="ann-split-seg seg-unpaid" style="width:${unpaidPct}%;"></div>
      </div>
      <div class="ann-split-legend">
        <span>✅ Pagato: <strong>${TU.formatEur(yearPaidEuro)}</strong> (${paidPct}%)</span>
        <span>⏳ Da pagare: <strong>${TU.formatEur(yearUnpaidEuro)}</strong></span>
      </div>
    </div>
  `;

  // 3. Heatmap giorni della settimana (Lun -> Dom)
  renderWeekdayHeatmap($('ann-weekday-heatmap'), weekdayStats, '', true);

  // 4. Render mese per mese
  const monthsListEl = $('ann-months-list');
  monthsListEl.innerHTML = '';

  const now = new Date();
  const maxMonth = state.annYear === now.getFullYear() ? now.getMonth() : 11;

  for (let m = maxMonth; m >= 0; m--) {
    const md = monthsData[m];
    const hasData = md.hours > 0 || md.euro > 0;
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

  // 5. Render totale annuale per dipendente (arricchito con giorni, mance e mesi da saldare)
  const empListEl = $('ann-employees-list');
  empListEl.innerHTML = '';

  if (sortedEmps.length === 0) {
    empListEl.innerHTML = '<p class="muted" style="text-align:center;padding:16px;">Nessun turno registrato in questo anno.</p>';
    return;
  }

  for (const item of sortedEmps) {
    const unpaidBadge = item.unpaidMonths > 0
      ? `<span class="badge badge-warn">⏳ ${item.unpaidMonths} ${item.unpaidMonths === 1 ? 'mese da pagare' : 'mesi da pagare'}</span>`
      : '<span class="badge badge-paid">✅ Tutto saldato</span>';
    const metaParts = [
      `${item.days} ${item.days === 1 ? 'giorno' : 'giorni'} in ${item.monthsSet.size} ${item.monthsSet.size === 1 ? 'mese' : 'mesi'}`,
      `Paga: ${TU.formatEur(item.emp.hourly_rate)}/h`
    ];
    if (item.tips > 0) metaParts.push(`Mance: ${TU.formatEur(item.tips)}`);

    const row = document.createElement('div');
    row.className = 'summary-row';
    row.style.cursor = 'default';
    row.innerHTML = `
      <div>
        <div class="summary-name">
          ${escapeHtml(item.emp.full_name)}
          ${deptBadge(item.emp.department)}
          ${item.emp.is_active ? '' : '<span class="badge badge-archived">Ex dipendente</span>'}
          ${unpaidBadge}
        </div>
        <div class="summary-meta">${metaParts.join(' • ')}</div>
      </div>
      <div class="summary-amounts">
        <div class="summary-total-eur">${TU.formatEur(item.euro)}</div>
        <div class="summary-total-h">${item.hours.toFixed(2)} ore</div>
      </div>
    `;
    empListEl.appendChild(row);
  }
}

function switchAdminTab(tabName, swipeDir = 0) {
  state.activeAdminTab = tabName;
  $('nav-schedule').classList.toggle('active', tabName === 'schedule');
  $('nav-summary').classList.toggle('active', tabName === 'summary');
  $('nav-annual').classList.toggle('active', tabName === 'annual');
  $('nav-employees').classList.toggle('active', tabName === 'employees');

  const pSched = $('admin-schedule-tab');
  const pSum = $('admin-summary-tab');
  const pAnn = $('admin-annual-tab');
  const pEmp = $('admin-employees-tab');
  pSched.classList.toggle('hidden', tabName !== 'schedule');
  pSum.classList.toggle('hidden', tabName !== 'summary');
  pAnn.classList.toggle('hidden', tabName !== 'annual');
  pEmp.classList.toggle('hidden', tabName !== 'employees');

  const activeEl = tabName === 'schedule' ? pSched : tabName === 'summary' ? pSum : tabName === 'annual' ? pAnn : pEmp;
  animateTabPanel(activeEl, swipeDir);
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
          ${emp.role === 'super' ? '<span class="badge badge-super">⭐ Super</span>' : ''}
          ${emp.is_active ? '' : '<span class="badge badge-archived">Ex dipendente</span>'}
        </div>
        <div class="muted small-text">${escapeHtml(emp.email)} • Paga oraria: <strong>${TU.formatEur(emp.hourly_rate)}/h</strong></div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary btn-sm" data-edit-emp="${emp.id}">Modifica</button>
        <button type="button" class="btn ${emp.is_active ? 'btn-danger' : 'btn-primary'} btn-sm" data-toggle-emp="${emp.id}" data-next-active="${!emp.is_active}">
          ${emp.is_active ? 'Disattiva' : 'Riattiva'}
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
  const hint = target.scheduledHint || null;

  const isExtraMode = Boolean(target.isExtraRequest);
  $('shift-extra-banner').classList.toggle('hidden', !isExtraMode);

  if (isExtraMode) {
    $('shift-modal-title').textContent = `Straordinario — ${formatDayLabel(target.workDate)}`;
    $('shift-modal-subtitle').textContent = 'Verrà inviato al Capo per approvazione manuale';
  } else {
    $('shift-modal-title').textContent = `Turno del ${formatDayLabel(target.workDate)}`;
    $('shift-modal-subtitle').textContent = target.isAdminOverride
      ? `Dipendente: ${target.empName} (Modifica Admin)`
      : 'Inserisci gli orari effettivi di Pranzo e/o Cena';
  }
  $('shift-error').classList.add('hidden');

  const isScheduledEmployeeMode = !target.isAdminOverride && !isExtraMode && Boolean(hint);

  // Fix: include anche eventuali slot già salvati (es. straordinario aggiunto su mezzo turno) così non spariscono riaprendo!
  const hasLunch = isScheduledEmployeeMode
    ? (Boolean(hint.lunch) || Boolean(s && s.lunch_start && s.lunch_end))
    : (s ? Boolean(s.lunch_start && s.lunch_end) : Boolean(hint?.lunch));
  const hasDinner = isScheduledEmployeeMode
    ? (Boolean(hint.dinner) || Boolean(s && s.dinner_start && s.dinner_end))
    : (s ? Boolean(s.dinner_start && s.dinner_end) : Boolean(hint?.dinner));

  // Nei turni pianificati dal Capo: mostra SOLO i blocchi assegnati senza checkbox da spuntare
  $('lunch-block').classList.toggle('hidden', isScheduledEmployeeMode && !hasLunch);
  $('dinner-block').classList.toggle('hidden', isScheduledEmployeeMode && !hasDinner);
  $('chk-lunch').classList.toggle('hidden', isScheduledEmployeeMode);
  $('chk-dinner').classList.toggle('hidden', isScheduledEmployeeMode);

  // Se era in turno solo a Pranzo o solo a Cena, permette di aggiungere l'altro turno come straordinario
  const addSlotBtn = $('btn-add-missing-slot');
  if (isScheduledEmployeeMode && (hasLunch !== hasDinner)) {
    const missingLabel = hasLunch ? 'Cena' : 'Pranzo';
    addSlotBtn.textContent = `⚡ Hai lavorato anche a ${missingLabel} (straordinario)? Aggiungilo`;
    addSlotBtn.dataset.missingSlot = hasLunch ? 'dinner' : 'lunch';
    addSlotBtn.classList.remove('hidden');
  } else {
    addSlotBtn.classList.add('hidden');
  }

  if (isScheduledEmployeeMode) {
    $('shift-modal-subtitle').textContent = 'Orario di inizio precompilato dal Capo (modificabile se sei entrato prima): scegli l\'orario di fine';
  }

  const targetDept = target.department
    || (target.isAdminOverride ? state.detailEmp?.department : state.user?.department)
    || 'cucina';

  $('chk-lunch').checked = hasLunch;
  $('lunch-times').classList.toggle('hidden', !hasLunch);
  $('lunch-start').value = (s && s.lunch_start)
    ? TU.formatTimeShort(s.lunch_start)
    : TU.formatTimeShort(hint?.lunch_start || getDefaultSlotStart('lunch', targetDept));
  syncEndSelectOptions('lunch', (s && s.lunch_end) ? TU.formatTimeShort(s.lunch_end) : null);

  $('chk-dinner').checked = hasDinner;
  $('dinner-times').classList.toggle('hidden', !hasDinner);
  $('dinner-start').value = (s && s.dinner_start)
    ? TU.formatTimeShort(s.dinner_start)
    : TU.formatTimeShort(hint?.dinner_start || getDefaultSlotStart('dinner', targetDept));
  syncEndSelectOptions('dinner', (s && s.dinner_end) ? TU.formatTimeShort(s.dinner_end) : null);

  $('shift-notes').value = s?.notes || '';
  const canDelete = Boolean(s) && !target.isTemplateOnly && (target.isAdminOverride || TU.daysSince(target.workDate) <= 5);
  $('btn-delete-shift').classList.toggle('hidden', !canDelete);

  // Campo paga oraria del singolo turno (visibile solo al Capo)
  const adminRateRow = $('shift-admin-rate-row');
  if (target.isAdminOverride) {
    adminRateRow.classList.remove('hidden');
    $('shift-admin-rate').value = Number(target.rate || 0);
  } else {
    adminRateRow.classList.add('hidden');
  }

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

  // Considera compilato un turno solo se l'utente ha scelto una fine diversa dall'inizio
  const lunchFilled = lunchOn && $('lunch-start').value !== $('lunch-end').value;
  const dinnerFilled = dinnerOn && $('dinner-start').value !== $('dinner-end').value;

  if (!lunchFilled && !dinnerFilled) {
    $('shift-preview').innerHTML = '<span class="muted">Seleziona l\'orario di fine per calcolare ore e guadagno</span>';
    return;
  }

  const lunchStart = lunchFilled ? $('lunch-start').value : null;
  const lunchEnd = lunchFilled ? $('lunch-end').value : null;
  const dinnerStart = dinnerFilled ? $('dinner-start').value : null;
  const dinnerEnd = dinnerFilled ? $('dinner-end').value : null;

  const err = TU.validateShiftTimes({
    lunchStart,
    lunchEnd,
    dinnerStart,
    dinnerEnd,
    workDate: state.shiftTarget.workDate,
    isAdminOverride: Boolean(state.shiftTarget.isAdminOverride)
  });
  if (err) {
    $('shift-preview').innerHTML = `<span style="color:var(--danger);font-weight:600;">⚠️ ${escapeHtml(err)}</span>`;
    return;
  }

  const lunchH = lunchFilled ? TU.calcIntervalHours(lunchStart, lunchEnd, false) : 0;
  const dinnerH = dinnerFilled ? TU.calcIntervalHours(dinnerStart, dinnerEnd, true) : 0;
  const totalH = Math.round((lunchH + dinnerH) * 100) / 100;
  const effectiveRate = state.shiftTarget.isAdminOverride
    ? Number($('shift-admin-rate').value || 0)
    : Number(state.shiftTarget.rate || 0);
  const earn = totalH * effectiveRate;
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
    const p1 = $('reg-password').value;
    const p2 = $('reg-password-confirm').value;
    if (p1 !== p2) {
      errEl.textContent = 'Le due password non coincidono. Controlla e riprova.';
      errEl.classList.remove('hidden');
      return;
    }
    try {
      const user = await db.registerWithInvite(
        $('reg-code').value,
        $('reg-email').value,
        p1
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

  // Logout (dal menu hamburger)
  $('btn-logout').addEventListener('click', async () => {
    $('app-drawer').classList.add('hidden');
    await db.logout();
    showAuthView();
  });

  // Notifica nuovi turni: segna come letti
  $('btn-dismiss-new-shifts').addEventListener('click', () => {
    const banner = $('emp-new-shifts-banner');
    const sigs = banner.dataset.currentSigs;
    if (sigs && state.user) {
      localStorage.setItem(`vikos_seen_sched_${state.user.id}`, sigs);
    }
    banner.classList.add('hidden');
  });

  // Imposta nuova password dopo link recupero email
  $('recovery-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('recovery-error');
    errEl.classList.add('hidden');
    const p1 = $('recovery-new-pass').value;
    const p2 = $('recovery-confirm-pass').value;
    if (p1 !== p2) {
      errEl.textContent = 'Le due password non coincidono.';
      errEl.classList.remove('hidden');
      return;
    }
    await withLoading($('btn-save-recovery'), 'Aggiorno...', async () => {
      try {
        await db.updatePassword(p1);
        closeModal('recovery-modal');
        showToast('Password aggiornata con successo!');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Promemoria turni dimenticati: click su un giorno apre subito quel giorno nella Hero Card + modale
  $('emp-missing-shifts-btns').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-fill-missing]');
    if (!btn) return;
    const iso = btn.getAttribute('data-fill-missing');
    await focusHeroOnDate(iso);
    openTodayHoursAction();
  });

  // Dipendente: Hero Card (bottoni + swipe ⬆️⬇️ ultimi 7 turni, ➡️ orari, ⬅️ avvisi)
  $('btn-hero-hours').addEventListener('click', openTodayHoursAction);
  $('btn-hero-extra').addEventListener('click', openTodayExtraAction);
  $('btn-hero-unavail').addEventListener('click', openTodayUnavailModal);
  $('btn-hero-notices').addEventListener('click', openTodayNoticesModal);

  // Salva / Rimuovi indisponibilità dipendente
  $('unavail-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dateISO = state.unavailTargetDate;
    if (!dateISO) return;
    const lunch = $('unavail-lunch').checked;
    const dinner = $('unavail-dinner').checked;
    await withLoading($('btn-save-unavail'), 'Salvo...', async () => {
      try {
        await db.setUnavailability({
          userId: state.user.id,
          workDate: dateISO,
          lunch,
          dinner,
          reason: $('unavail-reason').value.trim()
        });
        closeModal('unavail-modal');
        showToast((lunch || dinner) ? 'Indisponibilità salvata!' : 'Indisponibilità rimossa.');
        // Aggiorna la card corrente e la griglia settimanale
        const idx = state.heroCards.findIndex((c) => c.dateISO === dateISO);
        if (idx >= 0) {
          state.heroCards[idx].unavail = (lunch || dinner)
            ? { work_date: dateISO, lunch, dinner, reason: $('unavail-reason').value.trim() }
            : null;
          drawCurrentHeroCard();
        }
        await renderEmployeeWeek();
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  $('btn-remove-unavail').addEventListener('click', async () => {
    const dateISO = state.unavailTargetDate;
    if (!dateISO) return;
    await withLoading($('btn-remove-unavail'), '...', async () => {
      try {
        await db.setUnavailability({ userId: state.user.id, workDate: dateISO, lunch: false, dinner: false, reason: '' });
        closeModal('unavail-modal');
        showToast('Indisponibilità rimossa.');
        const idx = state.heroCards.findIndex((c) => c.dateISO === dateISO);
        if (idx >= 0) {
          state.heroCards[idx].unavail = null;
          drawCurrentHeroCard();
        }
        await renderEmployeeWeek();
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });
  $('btn-hero-prev').addEventListener('click', () => stepHeroCard(-1));
  $('btn-hero-next').addEventListener('click', () => stepHeroCard(1));

  let heroTouchX = null;
  let heroTouchY = null;
  $('emp-today-hero').addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    heroTouchX = e.touches[0].clientX;
    heroTouchY = e.touches[0].clientY;
  }, { passive: true });

  $('emp-today-hero').addEventListener('touchend', (e) => {
    if (heroTouchX === null || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - heroTouchX;
    const dy = e.changedTouches[0].clientY - heroTouchY;
    heroTouchX = null;
    heroTouchY = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx > 0) openTodayHoursAction(); // swipe destra -> orari
      else openTodayNoticesModal(); // swipe sinistra -> avvisi
    } else if (Math.abs(dy) > 45 && Math.abs(dy) > Math.abs(dx) * 1.2) {
      if (dy < 0) stepHeroCard(1); // swipe verso l'alto -> giorno successivo della settimana
      else stepHeroCard(-1); // swipe verso il basso -> giorno precedente della settimana
    }
  }, { passive: true });

  // Dipendente: switch tra "I miei turni", "Annuale" e (se Super) "Pianifica Turni"
  $('nav-emp-mine').addEventListener('click', async () => {
    switchEmployeeTab('mine');
    await Promise.all([
      renderTodayHero(),
      renderEmployeeWeek(),
      renderEmployeeMonth(),
      checkNewScheduledShifts(),
      renderMissingShiftsBanner()
    ]);
  });

  $('nav-emp-annual').addEventListener('click', async () => {
    switchEmployeeTab('annual');
    await renderEmployeeAnnual();
  });

  $('emp-prev-year').addEventListener('click', () => {
    state.empAnnYear--;
    renderEmployeeAnnual();
  });
  $('emp-next-year').addEventListener('click', () => {
    state.empAnnYear++;
    renderEmployeeAnnual();
  });

  // Super: apre il foglio turni montandolo dentro la vista dipendente (usato sia al click che allo swipe)
  async function openSuperScheduleTab(swipeDir = 0) {
    switchEmployeeTab('schedule', swipeDir);
    const mount = $('super-schedule-mount');
    const schedTabEl = $('admin-schedule-tab');
    if (schedTabEl.parentElement !== mount) {
      mount.appendChild(schedTabEl);
    }
    mount.classList.add('stack-lg');
    schedTabEl.classList.remove('hidden');
    await Promise.all([renderPendingAlerts(), renderAdminSchedule()]);
  }

  $('nav-emp-schedule').addEventListener('click', () => openSuperScheduleTab(0));

  // Dipendente: settimana prec/succ + mese prec/succ + turno straordinario
  $('emp-prev-week').addEventListener('click', () => {
    state.empWeekMonday.setDate(state.empWeekMonday.getDate() - 7);
    renderEmployeeWeek();
  });
  $('emp-next-week').addEventListener('click', () => {
    state.empWeekMonday.setDate(state.empWeekMonday.getDate() + 7);
    renderEmployeeWeek();
  });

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

  // Aggiungi il secondo turno non pianificato come straordinario
  $('btn-add-missing-slot').addEventListener('click', () => {
    const slot = $('btn-add-missing-slot').dataset.missingSlot;
    if (slot === 'lunch') {
      $('lunch-block').classList.remove('hidden');
      $('chk-lunch').classList.remove('hidden');
      $('chk-lunch').checked = true;
      $('lunch-times').classList.remove('hidden');
      syncEndSelectOptions('lunch', null);
    } else if (slot === 'dinner') {
      $('dinner-block').classList.remove('hidden');
      $('chk-dinner').classList.remove('hidden');
      $('chk-dinner').checked = true;
      $('dinner-times').classList.remove('hidden');
      syncEndSelectOptions('dinner', null);
    }
    $('btn-add-missing-slot').classList.add('hidden');
    $('shift-extra-banner').classList.remove('hidden');
    updateShiftPreview();
  });

  // Modale Turno: toggle Pranzo/Cena e anteprima live
  $('chk-lunch').addEventListener('change', () => {
    const on = $('chk-lunch').checked;
    $('lunch-times').classList.toggle('hidden', !on);
    if (on) syncEndSelectOptions('lunch', null);
    updateShiftPreview();
  });
  $('chk-dinner').addEventListener('change', () => {
    const on = $('chk-dinner').checked;
    $('dinner-times').classList.toggle('hidden', !on);
    if (on) syncEndSelectOptions('dinner', null);
    updateShiftPreview();
  });
  $('lunch-start').addEventListener('change', () => {
    syncEndSelectOptions('lunch');
    updateShiftPreview();
  });
  $('dinner-start').addEventListener('change', () => {
    syncEndSelectOptions('dinner');
    updateShiftPreview();
  });
  ['lunch-end', 'dinner-end', 'shift-admin-rate'].forEach((id) => {
    $(id).addEventListener('change', updateShiftPreview);
    $(id).addEventListener('input', updateShiftPreview);
  });

  // Salva turno (permette di salvare anche solo il Pranzo se la Cena non è ancora finita!)
  $('shift-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('shift-error');
    errEl.classList.add('hidden');

    const lunchOn = $('chk-lunch').checked;
    const dinnerOn = $('chk-dinner').checked;
    const lunchFilled = lunchOn && $('lunch-start').value !== $('lunch-end').value;
    const dinnerFilled = dinnerOn && $('dinner-start').value !== $('dinner-end').value;

    const lunchStart = lunchFilled ? $('lunch-start').value : null;
    const lunchEnd = lunchFilled ? $('lunch-end').value : null;
    const dinnerStart = dinnerFilled ? $('dinner-start').value : null;
    const dinnerEnd = dinnerFilled ? $('dinner-end').value : null;

    const validationErr = TU.validateShiftTimes({
      lunchStart,
      lunchEnd,
      dinnerStart,
      dinnerEnd,
      workDate: state.shiftTarget.workDate,
      isAdminOverride: Boolean(state.shiftTarget.isAdminOverride)
    });
    if (validationErr) {
      errEl.textContent = validationErr;
      errEl.classList.remove('hidden');
      return;
    }

    const rateOverride = state.shiftTarget.isAdminOverride ? $('shift-admin-rate').value : undefined;

    await withLoading($('btn-save-shift'), 'Salvataggio...', async () => {
      try {
        const res = await db.upsertShift({
          userId: state.shiftTarget.userId,
          workDate: state.shiftTarget.workDate,
          lunchStart,
          lunchEnd,
          dinnerStart,
          dinnerEnd,
          notes: $('shift-notes').value.trim(),
          isAdminOverride: state.shiftTarget.isAdminOverride,
          rateOverride
        });
        closeModal('shift-modal');
        if (res?.status === 'pending_approval') {
          showToast(res.isLateEdit
            ? 'Modifica oltre 5 giorni inviata! Alert inviato al Capo per conferma.'
            : 'Turno straordinario inviato! In attesa di conferma del Capo.');
        } else {
          showToast('Turno salvato!');
        }
        if (state.user.role === 'admin') {
          await Promise.all([renderPendingAlerts(), renderAdminSummary(), refreshEmployeeDetailList()]);
        } else {
          await Promise.all([renderTodayHero(true), renderEmployeeWeek(), renderEmployeeMonth(), renderMissingShiftsBanner()]);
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
        await Promise.all([renderPendingAlerts(), renderAdminSummary(), refreshEmployeeDetailList()]);
      } else {
        await Promise.all([renderTodayHero(true), renderEmployeeWeek(), renderEmployeeMonth(), renderMissingShiftsBanner()]);
      }
    } catch (err) {
      $('shift-error').textContent = err.message;
      $('shift-error').classList.remove('hidden');
    }
  });

  // Admin: navigazione tab
  $('nav-schedule').addEventListener('click', async () => {
    switchAdminTab('schedule');
    await renderAdminSchedule();
  });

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

  // Admin e Super: Approva / Rifiuta turni straordinari o segna "Ho visto" gli scambi turno
  $('pending-alerts-list').addEventListener('click', async (e) => {
    const dismissSwapBtn = e.target.closest('[data-dismiss-swap-id]');
    if (dismissSwapBtn) {
      const swapId = dismissSwapBtn.getAttribute('data-dismiss-swap-id');
      await withLoading(dismissSwapBtn, '...', async () => {
        try {
          await db.dismissApprovedSwap(swapId);
          await renderPendingAlerts();
        } catch (err) {
          showToast('Errore: ' + err.message);
        }
      });
      return;
    }

    const btn = e.target.closest('[data-review-id]');
    if (!btn) return;
    const shiftId = btn.getAttribute('data-review-id');
    const approve = btn.getAttribute('data-approve') === 'true';
    await withLoading(btn, '...', async () => {
      try {
        await db.reviewExtraShift(shiftId, approve);
        showToast(approve ? 'Turno straordinario approvato!' : 'Turno straordinario rifiutato.');
        if (state.user.role === 'admin') {
          await Promise.all([renderPendingAlerts(), renderAdminSummary()]);
        } else {
          await Promise.all([renderPendingAlerts(), renderEmployeeMonth()]);
        }
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  // Admin: Pianificazione settimanale (settimana prec/succ, copia Cucina/Sala, modale giorno)
  $('adm-prev-week').addEventListener('click', () => {
    state.admWeekMonday.setDate(state.admWeekMonday.getDate() - 7);
    renderAdminSchedule();
  });
  $('adm-next-week').addEventListener('click', () => {
    state.admWeekMonday.setDate(state.admWeekMonday.getDate() + 7);
    renderAdminSchedule();
  });

  async function copyDeptFromPrevWeek(deptKey, label) {
    if (!confirm(`Vuoi copiare i turni di ${label} dalla settimana scorsa? Verranno salvati in bozza.`)) return;
    const prevMon = new Date(state.admWeekMonday.getTime());
    prevMon.setDate(prevMon.getDate() - 7);
    const fromDays = TU.getWeekDays(prevMon);
    const toDays = TU.getWeekDays(state.admWeekMonday);
    const count = await db.copyWeekSchedule(fromDays, toDays, deptKey);
    if (count === 0) {
      showToast(`La settimana scorsa non ha turni per ${label}.`);
    } else {
      showToast(`Copiati ${count} turni (${label}) in bozza!`);
      await renderAdminSchedule();
    }
  }

  async function shareDeptWeekOnWhatsApp(deptKey, label, emoji) {
    const days = TU.getWeekDays(state.admWeekMonday);
    const [employees, scheduled, notices] = await Promise.all([
      db.getSchedulableEmployees(),
      db.getAllScheduledRange(days[0], days[6]),
      db.getNoticesRange(days[0], days[6])
    ]);
    const deptEmps = employees.filter((e) => e.is_active && (deptKey === 'cucina' ? e.department === 'cucina' : e.department !== 'cucina'));
    const deptIds = new Set(deptEmps.map((e) => e.id));
    const deptSched = scheduled.filter((sc) => deptIds.has(sc.user_id));

    const hasAny = deptSched.some((sc) => sc.eff_lunch || sc.eff_dinner);
    if (!hasAny) {
      showToast(`Nessun turno inserito per ${label} in questa settimana.`);
      return;
    }
    const hasDraft = deptSched.some((sc) => sc.is_draft);
    if (hasDraft && !confirm(`Hai modifiche in bozza non ancora pubblicate per ${label}. Vuoi inviare comunque questi turni su WhatsApp?`)) {
      return;
    }

    const schedMap = new Map(deptSched.map((sc) => [`${sc.user_id}_${sc.work_date}`, sc]));
    const noticeMap = new Map(notices.map((n) => [n.work_date, n.message]));
    const lines = [
      `${emoji} *TURNI ${label.toUpperCase()} — Vikos*`,
      `📅 Settimana ${formatWeekRangeLabel(state.admWeekMonday)}`,
      ''
    ];

    for (const iso of days) {
      const lunchList = [];
      const dinnerList = [];
      for (const emp of deptEmps) {
        const sc = schedMap.get(`${emp.id}_${iso}`);
        if (!sc) continue;
        const name = formatShortPersonName(emp.full_name);
        if (sc.eff_lunch) {
          const lt = TU.formatTimeShort(sc.eff_lunch_start || getDefaultSlotStart('lunch', emp.department));
          lunchList.push({ name, time: lt });
        }
        if (sc.eff_dinner) {
          const dt = TU.formatTimeShort(sc.eff_dinner_start || getDefaultSlotStart('dinner', emp.department));
          dinnerList.push({ name, time: dt });
        }
      }
      const sortFn = (a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name, 'it');
      lunchList.sort(sortFn);
      dinnerList.sort(sortFn);

      const lClosed = isRestaurantSlotClosed(iso, 'lunch');
      const dClosed = isRestaurantSlotClosed(iso, 'dinner');
      const dayTitle = formatDayLabel(iso).replace(/^./, (c) => c.toUpperCase());
      lines.push(`*${dayTitle}*`);
      if (lClosed && dClosed && lunchList.length === 0 && dinnerList.length === 0) {
        lines.push('🚪 Chiuso tutto il giorno');
      } else {
        const lStr = lunchList.length
          ? lunchList.map((p) => `${p.name} (${p.time})`).join(', ')
          : (lClosed ? '🚪 Chiuso' : '—');
        const dStr = dinnerList.length
          ? dinnerList.map((p) => `${p.name} (${p.time})`).join(', ')
          : (dClosed ? '🚪 Chiuso' : '—');
        lines.push(`☀️ Pranzo: ${lStr}`);
        lines.push(`🌙 Cena: ${dStr}`);
      }
      const dayNotice = noticeMap.get(iso);
      if (dayNotice) lines.push(`📢 Avviso: ${dayNotice}`);
      lines.push('');
    }

    const text = lines.join('\n').trim();
    state.lastSharedWaText = text;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    const waUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(waUrl, '_blank', 'noopener');
    showToast(`Turni ${label} pronti per WhatsApp (copiati anche negli appunti)!`);
  }

  $('btn-wa-cucina').addEventListener('click', () => shareDeptWeekOnWhatsApp('cucina', 'Cucina', '👨‍🍳'));
  $('btn-wa-sala').addEventListener('click', () => shareDeptWeekOnWhatsApp('sala', 'Sala', '🍽️'));
  $('btn-copy-cucina').addEventListener('click', () => copyDeptFromPrevWeek('cucina', 'Cucina'));
  $('btn-copy-sala').addEventListener('click', () => copyDeptFromPrevWeek('sala', 'Sala'));

  $('btn-print-week').addEventListener('click', () => {
    window.print();
  });

  $('btn-discard-draft').addEventListener('click', async () => {
    if (!confirm('Annullare tutte le modifiche in bozza di questa settimana e tornare ai turni già pubblicati?')) return;
    const days = TU.getWeekDays(state.admWeekMonday);
    await withLoading($('btn-discard-draft'), 'Annullo...', async () => {
      try {
        await db.discardWeekDraft(days[0], days[6]);
        showToast('Bozza annullata: ripristinati i turni pubblicati.');
        await renderAdminSchedule();
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  $('btn-publish-week').addEventListener('click', async () => {
    const days = TU.getWeekDays(state.admWeekMonday);
    await withLoading($('btn-publish-week'), 'Pubblicazione...', async () => {
      try {
        await db.publishWeekSchedule(days[0], days[6]);
        showToast('✅ Turni pubblicati! Ora i dipendenti li vedono.');
        await renderAdminSchedule();
      } catch (err) {
        showToast('Errore pubblicazione: ' + err.message);
      }
    });
  });

  // Click su una riga della tabella Cucina o Sala -> apre la modale di quel giorno
  ['sched-table-cucina', 'sched-table-sala'].forEach((tableId) => {
    $(tableId).addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-open-sched-day]');
      if (!row) return;
      openSchedDayModal(row.getAttribute('data-open-sched-day'), row.getAttribute('data-sched-dept'));
    });
  });

  // Salva avviso dalla modale del giorno
  $('btn-sched-save-notice').addEventListener('click', async () => {
    if (!state.schedModalState) return;
    const text = $('sched-modal-notice').value.trim();
    await withLoading($('btn-sched-save-notice'), '...', async () => {
      try {
        await db.setDayNotice(state.schedModalState.dateISO, text);
        showToast(text ? 'Avviso del giorno salvato!' : 'Avviso rimosso.');
        await renderAdminSchedule();
      } catch (err) {
        showToast('Errore salvataggio avviso: ' + err.message);
      }
    });
  });

  // Toggle Pranzo/Cena e cambio orario nella modale del giorno
  $('sched-modal-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-sched-uid]');
    if (!btn || !state.schedModalState) return;
    const userId = btn.getAttribute('data-sched-uid');
    const workDate = btn.getAttribute('data-sched-date');
    const slot = btn.getAttribute('data-sched-slot');
    let lunch = btn.getAttribute('data-lunch') === 'true';
    let dinner = btn.getAttribute('data-dinner') === 'true';
    const lunchStart = btn.getAttribute('data-lunch-start') || '10:00';
    const dinnerStart = btn.getAttribute('data-dinner-start') || '18:30';
    const turningOn = (slot === 'lunch' && !lunch) || (slot === 'dinner' && !dinner);
    if (turningOn && btn.getAttribute('data-unavail-warn') === 'true') {
      const empName = btn.getAttribute('data-emp-name') || 'Questo dipendente';
      const warnDesc = btn.getAttribute('data-unavail-desc') || 'indisponibilità';
      const slotLabel = slot === 'lunch' ? 'Pranzo' : 'Cena';
      if (!confirm(`⚠️ ATTENZIONE: ${empName} ha segnato di NON essere disponibile per ${slotLabel} (${warnDesc}).\n\nVuoi inserirlo/a comunque in turno?`)) {
        return;
      }
    }
    if (slot === 'lunch') lunch = !lunch;
    if (slot === 'dinner') dinner = !dinner;
    try {
      await db.setScheduledShift({ userId, workDate, lunch, lunchStart, dinner, dinnerStart });
      await Promise.all([
        openSchedDayModal(state.schedModalState.dateISO, state.schedModalState.deptKey),
        renderAdminSchedule()
      ]);
    } catch (err) {
      showToast('Errore salvataggio turno: ' + err.message);
    }
  });

  $('sched-modal-list').addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-sched-time]');
    if (!sel || !state.schedModalState) return;
    const userId = sel.getAttribute('data-sched-uid');
    const workDate = sel.getAttribute('data-sched-date');
    const slot = sel.getAttribute('data-sched-time');
    const lunch = sel.getAttribute('data-lunch') === 'true';
    const dinner = sel.getAttribute('data-dinner') === 'true';
    let lunchStart = sel.getAttribute('data-lunch-start') || '10:00';
    let dinnerStart = sel.getAttribute('data-dinner-start') || '18:30';
    if (slot === 'lunch') lunchStart = sel.value;
    if (slot === 'dinner') dinnerStart = sel.value;
    try {
      await db.setScheduledShift({ userId, workDate, lunch, lunchStart, dinner, dinnerStart });
      showToast('Orario di inizio aggiornato!');
      await Promise.all([
        openSchedDayModal(state.schedModalState.dateISO, state.schedModalState.deptKey),
        renderAdminSchedule()
      ]);
    } catch (err) {
      showToast('Errore aggiornamento orario: ' + err.message);
    }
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
  $('adm-pay-filter').addEventListener('change', renderAdminSummary);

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

  // Admin: salva stato pagamento mensile (Pagato / Acconto / Mance)
  ['pay-advance', 'pay-bonus'].forEach((id) => {
    $(id).addEventListener('input', updatePaymentNetPreview);
    $(id).addEventListener('change', updatePaymentNetPreview);
  });

  async function persistPaymentState(isPaidVal, btnEl) {
    if (!state.detailEmp) return;
    await withLoading(btnEl, 'Salvataggio...', async () => {
      try {
        await db.upsertMonthPayment({
          userId: state.detailEmp.id,
          year: state.admYear,
          monthIndex: state.admMonth,
          isPaid: isPaidVal,
          advanceEur: $('pay-advance').value,
          bonusEur: $('pay-bonus').value,
          paymentNotes: $('pay-notes').value
        });
        $('pay-is-paid').checked = isPaidVal;
        updatePaymentNetPreview();
        db.logAuditEvent(
          isPaidVal ? 'Mese saldato' : 'Pagamento aggiornato',
          `${state.detailEmp?.full_name || 'Dipendente'} (${formatMonthTitle(state.admYear, state.admMonth)})`
        );
        showToast(isPaidVal ? '✅ Segnato come PAGATO!' : 'Stato pagamento aggiornato.');
        await renderAdminSummary();
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  }

  $('btn-toggle-paid').addEventListener('click', async () => {
    const nextPaid = !$('pay-is-paid').checked;
    await persistPaymentState(nextPaid, $('btn-toggle-paid'));
  });

  // Azioni rapide dentro l'avviso "turni mancanti" del pannello pagamenti (Inserisci ore / Era assente)
  $('pay-block-warning').addEventListener('click', async (e) => {
    const emp = state.detailEmp;
    if (!emp) return;
    const fillBtn = e.target.closest('[data-pay-fill-date]');
    if (fillBtn) {
      const dateISO = fillBtn.getAttribute('data-pay-fill-date');
      const m = (state.detailMissingSlots || []).find((x) => x.work_date === dateISO);
      openShiftModal({
        userId: emp.id,
        empName: emp.full_name,
        workDate: dateISO,
        rate: Number(m?.existingShift?.hourly_rate_snapshot || emp.hourly_rate || 0),
        isAdminOverride: true,
        scheduledHint: m?.sched || null,
        existingShift: m?.existingShift || null
      });
      return;
    }
    const absentBtn = e.target.closest('[data-pay-absent-date]');
    if (absentBtn) {
      const dateISO = absentBtn.getAttribute('data-pay-absent-date');
      const m = (state.detailMissingSlots || []).find((x) => x.work_date === dateISO);
      if (!m) return;
      if (!confirm(`Segnare ${emp.full_name} come assente per lo slot mancante di ${formatDayLabel(dateISO)} e rimuoverlo dal piano turni?`)) return;
      await withLoading(absentBtn, '...', async () => {
        try {
          const keepLunch = Boolean(m.sched.lunch && !m.missLunch);
          const keepDinner = Boolean(m.sched.dinner && !m.missDinner);
          await db.setScheduledShift({
            userId: emp.id,
            workDate: dateISO,
            lunch: keepLunch,
            lunchStart: keepLunch ? m.sched.lunch_start : null,
            dinner: keepDinner,
            dinnerStart: keepDinner ? m.sched.dinner_start : null
          });
          await db.publishWeekSchedule(dateISO, dateISO);
          db.logAuditEvent('Assenza registrata', `${emp.full_name} — ${formatDayLabel(dateISO)}`);
          showToast('Turno rimosso (assenza segnata)!');
          await refreshEmployeeDetailList();
          await renderAdminSummary();
        } catch (err) {
          showToast('Errore: ' + err.message);
        }
      });
    }
  });

  $('payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await persistPaymentState($('pay-is-paid').checked, $('btn-save-payment'));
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
    if (bon > 0) lines.push(`➕ Mance: ${TU.formatEur(bon)}`);
    if (adv > 0) lines.push(`➖ Acconto: ${TU.formatEur(adv)}`);
    lines.push(`✅ *Totale netto: ${TU.formatEur(net)}*${$('pay-is-paid').checked ? ' (PAGATO)' : ''}`);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('Riepilogo copiato! Incollalo su WhatsApp.');
    } catch {
      prompt('Copia il testo per WhatsApp:', lines.join('\n'));
    }
  });

  // Admin: Scarica Resoconto leggibile (.txt) singolo dipendente
  $('btn-export-emp-txt').addEventListener('click', () => {
    const emp = state.detailEmp;
    if (!emp) return;
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const monthTitle = formatMonthTitle(state.admYear, state.admMonth);
    const adv = Number($('pay-advance').value || 0);
    const bon = Number($('pay-bonus').value || 0);
    const isPaid = $('pay-is-paid').checked;
    const payNotes = $('pay-notes').value.trim();

    const lines = [
      '============================================================',
      'VIKOS TURNI - RESOCONTO TURNI DIPENDENTE',
      `Dipendente : ${emp.full_name} (${(emp.department || '').toUpperCase()})`,
      `Mese       : ${monthTitle}`,
      '============================================================',
      ''
    ];

    let approvedDays = 0;
    let totalHours = 0;
    let totalEuro = 0;

    if (state.detailShifts.length === 0) {
      lines.push('Nessun turno registrato in questo mese.');
    } else {
      for (const s of state.detailShifts) {
        const h = Number(s.total_hours || 0);
        const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
        const approved = isShiftApproved(s);
        if (approved) {
          approvedDays += 1;
          totalHours += h;
          totalEuro += h * r;
        }
        const slots = [];
        if (s.lunch_start && s.lunch_end) slots.push(`Pranzo ${TU.formatTimeShort(s.lunch_start)}-${TU.formatTimeShort(s.lunch_end)}`);
        if (s.dinner_start && s.dinner_end) slots.push(`Cena ${TU.formatTimeShort(s.dinner_start)}-${TU.formatTimeShort(s.dinner_end)}`);
        const statusTag = s.status === 'pending_approval'
          ? ' [IN ATTESA DI APPROVAZIONE]'
          : s.status === 'rejected'
            ? ' [RIFIUTATO]'
            : '';
        const eurStr = approved ? TU.formatEur(h * r) : 'Non contato';
        lines.push(`- ${formatDayLabel(s.work_date)} : ${slots.join(' | ') || 'Orario non indicato'}`);
        lines.push(`    Ore: ${h.toFixed(2).replace('.', ',')} h  |  Importo: ${eurStr}${statusTag}`);
        if (s.notes) lines.push(`    Note: ${s.notes}`);
      }
    }

    const net = Math.max(0, totalEuro + bon - adv);
    lines.push('');
    lines.push('------------------------------------------------------------');
    lines.push('RIEPILOGO MESE');
    lines.push(`Giorni approvati : ${approvedDays}`);
    lines.push(`Ore totali       : ${totalHours.toFixed(2).replace('.', ',')} h`);
    lines.push(`Compenso ore     : ${TU.formatEur(totalEuro)}`);
    if (bon > 0) lines.push(`Mance            : + ${TU.formatEur(bon)}`);
    if (adv > 0) lines.push(`Acconto          : - ${TU.formatEur(adv)}`);
    lines.push(`NETTO DA PAGARE  : ${TU.formatEur(net)} (${isPaid ? 'PAGATO' : 'DA PAGARE'})`);
    if (payNotes) lines.push(`Note pagamento   : ${payNotes}`);
    lines.push('============================================================');

    downloadTXT(`resoconto_${emp.full_name.replace(/\s+/g, '_')}_${ym}.txt`, lines.join('\n'));
    showToast('Resoconto (.txt) dipendente scaricato!');
  });

  // Admin: Scarica CSV singolo dipendente
  $('btn-export-emp-csv').addEventListener('click', () => {
    const emp = state.detailEmp;
    if (!emp) return;
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const rows = [
      ['Dipendente', 'Data', 'Inizio Pranzo', 'Fine Pranzo', 'Inizio Cena', 'Fine Cena', 'Ore Totali', 'Paga Oraria (€)', 'Importo (€)', 'Stato', 'Note']
    ];
    for (const s of state.detailShifts) {
      const h = Number(s.total_hours || 0);
      const r = Number(s.hourly_rate_snapshot || emp.hourly_rate || 0);
      const approved = isShiftApproved(s);
      const stato = s.status === 'pending_approval' ? 'IN ATTESA' : s.status === 'rejected' ? 'RIFIUTATO' : 'APPROVATO';
      rows.push([
        emp.full_name,
        s.work_date,
        TU.formatTimeShort(s.lunch_start),
        TU.formatTimeShort(s.lunch_end),
        TU.formatTimeShort(s.dinner_start),
        TU.formatTimeShort(s.dinner_end),
        h.toFixed(2).replace('.', ','),
        r.toFixed(2).replace('.', ','),
        (approved ? h * r : 0).toFixed(2).replace('.', ','),
        stato,
        s.notes || ''
      ]);
    }
    downloadCSV(`turni_${emp.full_name.replace(/\s+/g, '_')}_${ym}.csv`, rows);
    showToast('Foglio Excel (.csv) dipendente scaricato!');
  });

  // Admin: Scarica Resoconto leggibile (.txt) intero mese (tutta la squadra)
  $('btn-export-month-txt').addEventListener('click', () => {
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const monthTitle = formatMonthTitle(state.admYear, state.admMonth);
    const shiftsByUser = new Map();
    for (const s of state.admMonthShifts) {
      if (!isShiftApproved(s)) continue;
      if (!shiftsByUser.has(s.user_id)) shiftsByUser.set(s.user_id, []);
      shiftsByUser.get(s.user_id).push(s);
    }
    const payByUser = new Map(state.admMonthPayments.map((p) => [p.user_id, p]));

    const lines = [
      '============================================================',
      'VIKOS TURNI - RESOCONTO MENSILE SQUADRA',
      `Mese: ${monthTitle}`,
      '============================================================',
      ''
    ];

    let grandHours = 0;
    let grandLordo = 0;
    let grandMance = 0;
    let grandAcconti = 0;
    let grandNetto = 0;
    let idx = 0;

    for (const emp of state.admEmployees) {
      const empShifts = shiftsByUser.get(emp.id) || [];
      if (!emp.is_active && empShifts.length === 0) continue;
      idx += 1;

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
      const stato = pay?.is_paid ? 'PAGATO' : 'DA PAGARE';

      grandHours += hTot;
      grandLordo += eurTot;
      grandMance += bon;
      grandAcconti += adv;
      grandNetto += net;

      lines.push(`${idx}) ${emp.full_name.toUpperCase()} (${(emp.department || '').toUpperCase()}) — ${stato}`);
      lines.push(`   Giorni lavorati : ${empShifts.length}`);
      lines.push(`   Ore totali      : ${hTot.toFixed(2).replace('.', ',')} h`);
      lines.push(`   Compenso ore    : ${TU.formatEur(eurTot)}`);
      if (bon > 0) lines.push(`   Mance           : + ${TU.formatEur(bon)}`);
      if (adv > 0) lines.push(`   Acconto         : - ${TU.formatEur(adv)}`);
      lines.push('   ----------------------------------------');
      lines.push(`   NETTO DA PAGARE : ${TU.formatEur(net)}`);
      if (pay?.payment_notes) lines.push(`   Note            : ${pay.payment_notes}`);
      lines.push('');
    }

    if (idx === 0) {
      lines.push('Nessun dipendente con turni approvati in questo mese.');
      lines.push('');
    }

    lines.push('============================================================');
    lines.push(`TOTALE SQUADRA (${monthTitle})`);
    lines.push(`Ore totali squadra  : ${grandHours.toFixed(2).replace('.', ',')} h`);
    lines.push(`Totale compenso ore : ${TU.formatEur(grandLordo)}`);
    if (grandMance > 0) lines.push(`Totale mance        : + ${TU.formatEur(grandMance)}`);
    if (grandAcconti > 0) lines.push(`Totale acconti      : - ${TU.formatEur(grandAcconti)}`);
    lines.push(`TOTALE NETTO DOVUTO : ${TU.formatEur(grandNetto)}`);
    lines.push('============================================================');

    downloadTXT(`resoconto_squadra_${ym}.txt`, lines.join('\n'));
    showToast('Resoconto mensile (.txt) scaricato!');
  });

  // Admin: Scarica CSV intero mese (tutta la squadra)
  $('btn-export-month-csv').addEventListener('click', () => {
    const ym = TU.yearMonthKey(state.admYear, state.admMonth);
    const shiftsByUser = new Map();
    for (const s of state.admMonthShifts) {
      if (!isShiftApproved(s)) continue;
      if (!shiftsByUser.has(s.user_id)) shiftsByUser.set(s.user_id, []);
      shiftsByUser.get(s.user_id).push(s);
    }
    const payByUser = new Map(state.admMonthPayments.map((p) => [p.user_id, p]));
    const rows = [
      ['Dipendente', 'Reparto', 'Giorni', 'Ore Totali', 'Lordo (€)', 'Mance (€)', 'Acconto (€)', 'Netto Dovuto (€)', 'Stato Pagamento', 'Note Pagamento']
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
    showToast('Foglio Excel (.csv) mensile scaricato!');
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
      $('edit-emp-super').checked = emp.role === 'super';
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
      db.logAuditEvent(nextActive ? 'Dipendente riattivato' : 'Dipendente disattivato', `ID ${id}`);
      showToast(nextActive ? 'Dipendente riattivato.' : 'Dipendente archiviato.');
      await renderAdminEmployees();
    }
  });

  // Salva modifica dipendente
  $('edit-emp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const empName = $('edit-emp-name').value;
      const empRate = $('edit-emp-rate').value;
      const isSuper = $('edit-emp-super').checked;
      await db.updateEmployee(state.editEmpId, {
        fullName: empName,
        department: $('edit-emp-dept').value,
        hourlyRate: empRate,
        isSuper
      });
      db.logAuditEvent('Profilo dipendente modificato', `${empName} — ${Number(empRate).toFixed(2)} €/h${isSuper ? ' (Super)' : ''}`);
      closeModal('edit-emp-modal');
      showToast('Dipendente aggiornato!');
      await renderAdminEmployees();
      await renderAdminSummary();
    } catch (err) {
      showToast('Errore: ' + err.message);
    }
  });

  // Aggiornamento immediato PWA dal pop-up centrale (semi-forzato)
  $('btn-apply-update').addEventListener('click', () => {
    const btn = $('btn-apply-update');
    btn.disabled = true;
    btn.textContent = 'Aggiornamento in corso...';
    if (state.waitingSw) {
      state.waitingSw.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });

  // Rimanda temporaneamente il pop-up (si ripresenta dopo 60 secondi appena non ci sono modali aperti)
  $('btn-defer-update').addEventListener('click', () => {
    $('update-modal').classList.add('hidden');
    state.updateDeferredUntil = Date.now() + 60000;
    showToast('Ricordati di aggiornare appena finisci!');
    setTimeout(() => maybeShowUpdateModal(false), 60500);
  });

  // Apertura modale "Segnala un problema" (WhatsApp sviluppatore)
  document.querySelectorAll('[data-open-support]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('support-form').reset();
      openModal('support-modal');
    });
  });

  $('support-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const category = $('support-category').value;
    const message = $('support-message').value.trim();
    if (!message) return;

    const cfg = window.APP_CONFIG || {};
    const appVer = `v${cfg.APP_VERSION || '1.0.0'}`;
    const mode = db.isDemo ? 'Demo' : 'Live';
    const u = state.user;
    const userLine = u
      ? `${u.full_name} (${u.role === 'admin' ? 'Capo / Admin' : u.role === 'super' ? 'Super' : 'Dipendente'} - ${(u.department || '').toUpperCase()})`
      : 'Non autenticato (schermata accesso)';

    // Determina schermata attiva per contesto immediato
    let screenName = 'Accesso';
    if (u) {
      if (u.role === 'admin') {
        const activeTab = document.querySelector('#admin-view .admin-nav .tab-btn.active');
        screenName = activeTab ? `Admin > ${activeTab.textContent.trim()}` : 'Admin';
      } else {
        const activeTab = document.querySelector('#emp-nav .tab-btn.active');
        screenName = activeTab ? `Dipendente > ${activeTab.textContent.trim()}` : 'Dipendente';
      }
    }

    const ua = navigator.userAgent || '';
    const os = /Android/i.test(ua) ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
      : /Windows/i.test(ua) ? 'Windows'
      : /Mac/i.test(ua) ? 'Mac'
      : 'Altro';
    const deviceLine = `${os} (${window.innerWidth}x${window.innerHeight})`;

    const lines = [
      '🆘 *Segnalazione Vikos Turni*',
      `• Tipo: ${category}`,
      `• Utente: ${userLine}`,
      `• Versione: ${appVer} (${mode})`,
      `• Schermata: ${screenName}`,
      `• Dispositivo: ${deviceLine}`
    ];
    if (state.lastAppError) {
      lines.push(`• Ultimo errore tecnico: ${state.lastAppError}`);
    }
    lines.push('');
    lines.push('*Messaggio:*');
    lines.push(message);

    const phone = String(cfg.SUPPORT_WHATSAPP || '').replace(/\D/g, '');
    const waUrl = `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');
    closeModal('support-modal');
    showToast('Apertura WhatsApp con il messaggio pronto!');
  });

  // Nascondi / mostra scheda "Oggi al Vikos"
  $('btn-today-toggle').addEventListener('click', () => {
    const grid = $('adm-today-grid');
    const hidden = grid.classList.toggle('hidden');
    $('btn-today-toggle').textContent = hidden ? 'Mostra' : 'Nascondi';
  });

  // Helper: mostra solo la sezione scelta dal menu laterale (senza tab duplicati)
  const PROFILE_SECTION_TITLES = {
    account: '👤 Il mio account',
    settings: '🎨 Impostazioni',
    security: '🔒 Sicurezza',
    app: '📲 App & Installazione'
  };

  function switchProfileTab(tabKey) {
    $('profile-modal-title').textContent = PROFILE_SECTION_TITLES[tabKey] || '👤 Il mio account';
    ['account', 'settings', 'security', 'app'].forEach((k) => {
      $(`prof-pane-${k}`).classList.toggle('hidden', k !== tabKey);
    });
  }

  $('btn-prof-back-menu').addEventListener('click', () => {
    closeModal('profile-modal');
    $('app-drawer').classList.remove('hidden');
  });

  // Helper: cambio guida installazione iPhone vs Android
  function switchInstallOs(osKey) {
    document.querySelectorAll('[data-install-os]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-install-os') === osKey);
    });
    $('install-guide-ios').classList.toggle('hidden', osKey !== 'ios');
    $('install-guide-android').classList.toggle('hidden', osKey !== 'android');
  }

  document.querySelectorAll('[data-install-os]').forEach((btn) => {
    btn.addEventListener('click', () => switchInstallOs(btn.getAttribute('data-install-os')));
  });

  // Apertura modale Profilo & Impostazioni su una sezione specifica
  function openProfileModal(initialTab = 'account') {
    if (!state.user) return;
    const u = state.user;
    const roleLabel = u.role === 'admin' ? 'Capo / Admin' : u.role === 'super' ? 'Super (Responsabile)' : 'Dipendente';
    const deptLabel = u.department === 'cucina' ? '👨‍🍳 Cucina' : u.department === 'sala' ? '🍽️ Sala' : 'Altro';
    const initials = (u.full_name || 'VT')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'VT';

    $('profile-modal-sub').textContent = `${u.full_name} • ${roleLabel}`;
    $('prof-avatar').textContent = initials;
    $('prof-full-name').textContent = u.full_name;
    $('prof-email').textContent = u.email || '—';
    $('prof-badges').innerHTML = `${deptBadge(u.department)} <span class="badge badge-open">${escapeHtml(roleLabel)}</span>`;
    $('prof-role-val').textContent = roleLabel;
    $('prof-dept-val').textContent = deptLabel;
    if (u.role === 'admin' && Number(u.hourly_rate || 0) <= 0) {
      $('prof-rate-wrap').classList.add('hidden');
    } else {
      $('prof-rate-wrap').classList.remove('hidden');
      $('prof-rate-val').textContent = `${TU.formatEur(u.hourly_rate || 0)}/h`;
    }

    // Impostazioni (Tema 3 scelte, Testo 3 livelli, Privacy, Swipe, Animazioni, Calendario .ics, Orari Ristorante)
    const themeMode = localStorage.getItem('vikos_theme_mode') || (document.documentElement.classList.contains('dark-theme') ? 'dark' : 'light');
    applyThemePreference(themeMode);
    const textScale = localStorage.getItem('vikos_text_scale') || (document.documentElement.classList.contains('xlarge-text') ? 'xlarge' : document.documentElement.classList.contains('large-text') ? 'large' : 'normal');
    applyTextScale(textScale);

    $('chk-privacy-mode').checked = document.documentElement.classList.contains('privacy-mode');
    $('chk-page-swipe').checked = localStorage.getItem('vikos_page_swipe') !== '0';
    $('chk-reduce-motion').checked = document.documentElement.classList.contains('reduce-motion');

    const isAdmin = u.role === 'admin';
    const isSuper = u.role === 'super';
    $('weekly-unavail-form').classList.toggle('hidden', isAdmin);
    $('prof-emp-calendar-box').classList.toggle('hidden', isAdmin);
    $('prof-admin-start-box').classList.toggle('hidden', !isAdmin);
    $('prof-super-start-box').classList.toggle('hidden', !isSuper);
    $('restaurant-settings-form').classList.toggle('hidden', !isAdmin);

    const fullWeekNames = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
    if (!isAdmin) {
      const wu = u.weekly_unavail || {};
      const clSlots = state.restaurantSettings?.closed_slots || {};
      $('emp-weekly-unavail-grid').innerHTML = fullWeekNames.map((dayName, idx) => {
        const dayU = wu[String(idx)] || {};
        const lClosed = Boolean(clSlots[String(idx)]?.lunch);
        const dClosed = Boolean(clSlots[String(idx)]?.dinner);
        return `
          <div class="closure-row">
            <span class="closure-day-name">${dayName}</span>
            <div class="closure-checks">
              <label><input type="checkbox" data-wunav-day="${idx}" data-wunav-slot="lunch" ${dayU.lunch ? 'checked' : ''} /> ☀️ Pranzo${lClosed ? ' <span class="muted small-text">(chiuso)</span>' : ''}</label>
              <label><input type="checkbox" data-wunav-day="${idx}" data-wunav-slot="dinner" ${dayU.dinner ? 'checked' : ''} /> 🌙 Cena${dClosed ? ' <span class="muted small-text">(chiuso)</span>' : ''}</label>
            </div>
          </div>
        `;
      }).join('');
    }

    if (isAdmin) {
      $('sel-admin-start-tab').value = localStorage.getItem('vikos_admin_start_tab') === 'schedule' ? 'schedule' : 'summary';
      // Popola orari predefiniti (Cucina + Sala) e chiusure settimanali (Lun..Dom, Pranzo/Cena separati)
      const rs = state.restaurantSettings || {
        default_lunch_start: '10:00',
        default_dinner_start: '18:30',
        sala_lunch_start: '12:00',
        sala_dinner_start: '19:00',
        closed_slots: {}
      };
      const lunchOpts = buildTimeOptions(10, 15);
      const dinnerOpts = buildTimeOptions(17, 22);
      $('rest-def-lunch').innerHTML = lunchOpts.map((t) => `<option value="${t}" ${t === rs.default_lunch_start ? 'selected' : ''}>${t}</option>`).join('');
      $('rest-def-dinner').innerHTML = dinnerOpts.map((t) => `<option value="${t}" ${t === rs.default_dinner_start ? 'selected' : ''}>${t}</option>`).join('');
      $('rest-sala-lunch').innerHTML = lunchOpts.map((t) => `<option value="${t}" ${t === (rs.sala_lunch_start || '12:00') ? 'selected' : ''}>${t}</option>`).join('');
      $('rest-sala-dinner').innerHTML = dinnerOpts.map((t) => `<option value="${t}" ${t === (rs.sala_dinner_start || '19:00') ? 'selected' : ''}>${t}</option>`).join('');
      $('rest-closures-grid').innerHTML = fullWeekNames.map((dayName, idx) => {
        const cl = rs.closed_slots?.[String(idx)] || {};
        return `
          <div class="closure-row">
            <span class="closure-day-name">${dayName}</span>
            <div class="closure-checks">
              <label><input type="checkbox" data-close-day="${idx}" data-close-slot="lunch" ${cl.lunch ? 'checked' : ''} /> ☀️ Pranzo</label>
              <label><input type="checkbox" data-close-day="${idx}" data-close-slot="dinner" ${cl.dinner ? 'checked' : ''} /> 🌙 Cena</label>
            </div>
          </div>
        `;
      }).join('');
    }
    if (isSuper) {
      $('sel-super-start-tab').value = localStorage.getItem('vikos_super_start_tab') === 'schedule' ? 'schedule' : 'mine';
    }

    // Sicurezza (PIN, Inattività, Cambio Password blindato, Cambio Email, Audit Log Admin)
    $('sel-idle-timeout').value = localStorage.getItem('vikos_idle_timeout') || '0';
    const hasPin = Boolean(getSavedPinHash(u.id));
    $('pin-status-text').textContent = hasPin
      ? '🔒 PIN a 4 cifre attivo su questo dispositivo'
      : 'Nessun PIN impostato';
    $('btn-lock-now').classList.toggle('hidden', !hasPin);
    $('btn-remove-pin').classList.toggle('hidden', !hasPin);
    $('pin-setup-form').reset();
    $('pin-setup-error').classList.add('hidden');

    $('profile-pass-form').reset();
    $('prof-pass-error').classList.add('hidden');
    $('pw-strength-fill').className = 'pw-strength-fill';
    $('pw-strength-label').textContent = '';

    $('profile-email-form').reset();
    $('prof-curr-email').textContent = u.email || '—';
    $('prof-email-error').classList.add('hidden');
    $('prof-email-success').classList.add('hidden');

    $('prof-conn-status').textContent = db.isDemo
      ? '🧪 Modalità Demo (dati salvati localmente sul browser)'
      : '☁️ Connesso al cloud live Supabase (protetto)';
    const lastLoginIso = localStorage.getItem(`vikos_last_login_${u.id}`);
    $('prof-last-login').textContent = lastLoginIso
      ? `🕒 Ultimo accesso su questo dispositivo: ${TU.formatDateTimeShort(lastLoginIso)}`
      : '';

    $('prof-audit-box').classList.toggle('hidden', !isAdmin);
    if (isAdmin && initialTab === 'security') {
      renderSecurityAuditLogs();
    }

    // Guida installazione: seleziona automaticamente iPhone o Android in base al dispositivo
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    switchInstallOs(isIos ? 'ios' : 'android');
    switchProfileTab(initialTab);
    openModal('profile-modal');
  }

  // Menu laterale Hamburger (3 righette in alto a destra)
  function closeDrawer() {
    $('app-drawer').classList.add('hidden');
  }

  $('btn-open-menu').addEventListener('click', () => {
    if (!state.user) return;
    const u = state.user;
    const roleLabel = u.role === 'admin' ? 'Capo / Admin' : u.role === 'super' ? `${(u.department || '').toUpperCase()} • ⭐ Super` : (u.department || '').toUpperCase();
    const initials = (u.full_name || 'VT')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'VT';
    $('drawer-avatar').textContent = initials;
    $('drawer-name').textContent = u.full_name;
    $('drawer-role').textContent = roleLabel;
    $('app-drawer').classList.remove('hidden');
  });

  $('btn-close-drawer').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });

  document.querySelectorAll('[data-drawer-prof]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-drawer-prof');
      closeDrawer();
      openProfileModal(tab);
    });
  });

  $('btn-drawer-support').addEventListener('click', () => {
    closeDrawer();
    $('support-form').reset();
    openModal('support-modal');
  });

  // Swipe orizzontale sinistra/destra sulla pagina per cambiare sezione/tab
  (() => {
    let sx = 0;
    let sy = 0;
    let activeSwipe = false;

    function isInsideHorizontalScrollable(el) {
      let node = el;
      while (node && node !== document.body) {
        if (node.id === 'emp-today-hero') return true;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)) return true;
        if (node.classList && (node.classList.contains('sched-table-wrap') || node.classList.contains('emp-week-grid'))) {
          if (node.scrollWidth > node.clientWidth + 6) return true;
        }
        node = node.parentElement;
      }
      return false;
    }

    document.addEventListener('touchstart', (e) => {
      if (!state.user || e.touches.length !== 1) return;
      if (localStorage.getItem('vikos_page_swipe') === '0') return;
      if ($('app-view').classList.contains('hidden')) return;
      if (!$('app-drawer').classList.contains('hidden')) return;
      if (document.querySelector('.modal:not(.hidden)')) return;
      if (isInsideHorizontalScrollable(e.target)) return;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      activeSwipe = true;
    }, { passive: true });

    document.addEventListener('touchend', async (e) => {
      if (!activeSwipe || !state.user) return;
      activeSwipe = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.6) return;

      const delta = dx < 0 ? 1 : -1; // swipe a sinistra = tab successivo, destra = precedente

      if (state.user.role === 'admin') {
        const tabs = ['schedule', 'summary', 'annual', 'employees'];
        const idx = tabs.indexOf(state.activeAdminTab);
        const nextIdx = idx + delta;
        if (nextIdx < 0 || nextIdx >= tabs.length) return;
        const nextTab = tabs[nextIdx];
        switchAdminTab(nextTab, delta);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (nextTab === 'schedule') await renderAdminSchedule();
        else if (nextTab === 'summary') await renderAdminSummary();
        else if (nextTab === 'annual') await renderAdminAnnual();
        else if (nextTab === 'employees') await renderAdminEmployees();
      } else {
        const tabs = state.user.role === 'super' ? ['mine', 'annual', 'schedule'] : ['mine', 'annual'];
        const idx = tabs.indexOf(state.activeEmpTab);
        const nextIdx = idx + delta;
        if (nextIdx < 0 || nextIdx >= tabs.length) return;
        const nextTab = tabs[nextIdx];
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (nextTab === 'schedule') {
          await openSuperScheduleTab(delta);
        } else {
          switchEmployeeTab(nextTab, delta);
          if (nextTab === 'annual') await renderEmployeeAnnual();
        }
      }
    }, { passive: true });
  })();

  // Tema a 3 scelte (Chiaro / Scuro / Auto)
  document.querySelectorAll('[data-theme-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-theme-mode');
      localStorage.setItem('vikos_theme_mode', mode);
      applyThemePreference(mode);
      showToast(mode === 'dark' ? 'Tema scuro attivato!' : mode === 'auto' ? 'Tema automatico attivo!' : 'Tema chiaro attivato!');
    });
  });

  // Dimensione testo a 3 livelli (Normale / Grande A+ / Extra A++)
  document.querySelectorAll('[data-text-scale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const scale = btn.getAttribute('data-text-scale');
      localStorage.setItem('vikos_text_scale', scale);
      applyTextScale(scale);
      syncColumnTop();
      showToast(scale === 'xlarge' ? 'Testo Extra Grande (A++) attivo!' : scale === 'large' ? 'Testo Grande (A+) attivo!' : 'Testo normale ripristinato.');
    });
  });

  $('chk-privacy-mode').addEventListener('change', (e) => {
    const on = e.target.checked;
    document.documentElement.classList.toggle('privacy-mode', on);
    localStorage.setItem('vikos_privacy_mode', on ? '1' : '0');
    showToast(on ? 'Modalità Privacy attiva (importi sfocati).' : 'Importi nuovamente visibili.');
  });

  $('chk-page-swipe').addEventListener('change', (e) => {
    const on = e.target.checked;
    localStorage.setItem('vikos_page_swipe', on ? '1' : '0');
    showToast(on ? 'Swipe laterale attivo.' : 'Swipe laterale disattivato.');
  });

  $('chk-reduce-motion').addEventListener('change', (e) => {
    const on = e.target.checked;
    document.documentElement.classList.toggle('reduce-motion', on);
    localStorage.setItem('vikos_reduce_motion', on ? '1' : '0');
    showToast(on ? 'Animazioni ridotte attive.' : 'Animazioni normali ripristinate.');
  });

  $('sel-admin-start-tab').addEventListener('change', (e) => {
    localStorage.setItem('vikos_admin_start_tab', e.target.value);
    showToast('Schermata di apertura salvata!');
  });

  $('sel-super-start-tab').addEventListener('change', (e) => {
    localStorage.setItem('vikos_super_start_tab', e.target.value);
    showToast('Schermata di apertura salvata!');
  });

  // Dipendente / Super: esporta i prossimi turni pubblicati in file .ics (Google / Apple Calendar)
  $('btn-export-ics').addEventListener('click', async () => {
    if (!state.user) return;
    await withLoading($('btn-export-ics'), 'Preparazione...', async () => {
      try {
        const startISO = TU.todayISO();
        const endDate = new Date();
        endDate.setDate(endDate.getDate() + 35);
        const endISO = TU.toDateISO(endDate);
        const sched = await db.getUserScheduledRange(state.user.id, startISO, endISO);
        const events = [];
        const pad2 = (n) => String(n).padStart(2, '0');
        const fmtIcsDt = (iso, hhmm, addHours = 0) => {
          const [y, m, d] = iso.split('-').map(Number);
          const [hh, mm] = (hhmm || '10:00').split(':').map(Number);
          const dt = new Date(y, m - 1, d, hh + addHours, mm);
          return `${dt.getFullYear()}${pad2(dt.getMonth() + 1)}${pad2(dt.getDate())}T${pad2(dt.getHours())}${pad2(dt.getMinutes())}00`;
        };
        const stamp = fmtIcsDt(startISO, '00:00');
        for (const sc of sched) {
          if (sc.lunch) {
            const st = TU.formatTimeShort(sc.lunch_start || getDefaultSlotStart('lunch', state.user?.department));
            events.push([
              'BEGIN:VEVENT',
              `UID:vikos-lunch-${sc.work_date}-${state.user.id}@vikosturni`,
              `DTSTAMP:${stamp}`,
              `DTSTART:${fmtIcsDt(sc.work_date, st, 0)}`,
              `DTEND:${fmtIcsDt(sc.work_date, st, 4)}`,
              'SUMMARY:☀️ Turno Pranzo — Vikos',
              'DESCRIPTION:Turno Pranzo pubblicato su Vikos Turni',
              'BEGIN:VALARM', 'TRIGGER:-PT60M', 'ACTION:DISPLAY', 'DESCRIPTION:Turno Pranzo Vikos tra 1 ora', 'END:VALARM',
              'END:VEVENT'
            ].join('\r\n'));
          }
          if (sc.dinner) {
            const st = TU.formatTimeShort(sc.dinner_start || getDefaultSlotStart('dinner', state.user?.department));
            events.push([
              'BEGIN:VEVENT',
              `UID:vikos-dinner-${sc.work_date}-${state.user.id}@vikosturni`,
              `DTSTAMP:${stamp}`,
              `DTSTART:${fmtIcsDt(sc.work_date, st, 0)}`,
              `DTEND:${fmtIcsDt(sc.work_date, st, 5)}`,
              'SUMMARY:🌙 Turno Cena — Vikos',
              'DESCRIPTION:Turno Cena pubblicato su Vikos Turni',
              'BEGIN:VALARM', 'TRIGGER:-PT60M', 'ACTION:DISPLAY', 'DESCRIPTION:Turno Cena Vikos tra 1 ora', 'END:VALARM',
              'END:VEVENT'
            ].join('\r\n'));
          }
        }
        if (events.length === 0) {
          showToast('Nessun turno futuro pubblicato da esportare.');
          return;
        }
        const ics = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Vikos Turni//IT',
          'CALSCALE:GREGORIAN',
          ...events,
          'END:VCALENDAR'
        ].join('\r\n');
        downloadTextFile(`turni_vikos_${startISO}.ics`, ics, 'text/calendar;charset=utf-8;');
        showToast(`${events.length} turni esportati! Apri il file per aggiungerli al calendario.`);
      } catch (err) {
        showToast('Errore export calendario: ' + err.message);
      }
    });
  });

  // Dipendente / Super: salva indisponibilità fisse settimanali
  $('weekly-unavail-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const weeklyUnavail = {};
    document.querySelectorAll('[data-wunav-day]').forEach((cb) => {
      const day = cb.getAttribute('data-wunav-day');
      const slot = cb.getAttribute('data-wunav-slot');
      if (!weeklyUnavail[day]) weeklyUnavail[day] = { lunch: false, dinner: false };
      weeklyUnavail[day][slot] = cb.checked;
    });
    // Rimuove giorni completamente vuoti per mantenere il JSON pulito
    Object.keys(weeklyUnavail).forEach((k) => {
      if (!weeklyUnavail[k].lunch && !weeklyUnavail[k].dinner) delete weeklyUnavail[k];
    });
    await withLoading($('btn-save-weekly-unavail'), 'Salvataggio...', async () => {
      try {
        const saved = await db.setMyWeeklyUnavail(state.user.id, weeklyUnavail);
        state.user.weekly_unavail = saved;
        showToast('Indisponibilità fisse salvate! Il Capo le vedrà ogni settimana.');
        const tasks = [renderTodayHero(true), renderEmployeeWeek()];
        if (state.user.role === 'super') tasks.push(renderAdminSchedule());
        await Promise.all(tasks);
      } catch (err) {
        showToast('Errore salvataggio: ' + err.message);
      }
    });
  });

  // Capo: salva orari predefiniti & chiusure Pranzo/Cena del ristorante
  $('restaurant-settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const closedSlots = {};
    document.querySelectorAll('[data-close-day]').forEach((cb) => {
      const day = cb.getAttribute('data-close-day');
      const slot = cb.getAttribute('data-close-slot');
      if (!closedSlots[day]) closedSlots[day] = { lunch: false, dinner: false };
      closedSlots[day][slot] = cb.checked;
    });
    await withLoading($('btn-save-rest-settings'), 'Salvataggio...', async () => {
      try {
        state.restaurantSettings = await db.saveRestaurantSettings({
          default_lunch_start: $('rest-def-lunch').value,
          default_dinner_start: $('rest-def-dinner').value,
          sala_lunch_start: $('rest-sala-lunch').value,
          sala_dinner_start: $('rest-sala-dinner').value,
          closed_slots: closedSlots
        });
        db.logAuditEvent(
          'Orari ristorante aggiornati',
          `Cucina ${$('rest-def-lunch').value}/${$('rest-def-dinner').value} • Sala ${$('rest-sala-lunch').value}/${$('rest-sala-dinner').value}`
        );
        showToast('Orari e chiusure del Vikos salvati!');
        if (state.user?.role === 'admin' && state.activeAdminTab === 'schedule') {
          await renderAdminSchedule();
        }
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  // Occhietto mostra/nascondi password
  document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = $(btn.getAttribute('data-toggle-pw'));
      if (!inp) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? '🙈' : '👁️';
    });
  });

  // Indicatore visivo robustezza nuova password
  $('prof-new-pass').addEventListener('input', (e) => {
    const val = e.target.value || '';
    const fill = $('pw-strength-fill');
    const lbl = $('pw-strength-label');
    if (!val) {
      fill.className = 'pw-strength-fill';
      lbl.textContent = '';
      return;
    }
    let score = 0;
    if (val.length >= 6) score++;
    if (val.length >= 10) score++;
    if (/[0-9]/.test(val) && /[a-zA-Z]/.test(val)) score++;
    if (/[^a-zA-Z0-9]/.test(val) || (/[A-Z]/.test(val) && /[a-z]/.test(val))) score++;

    if (score <= 1) {
      fill.className = 'pw-strength-fill pw-weak';
      lbl.textContent = 'Debole';
    } else if (score <= 2) {
      fill.className = 'pw-strength-fill pw-med';
      lbl.textContent = 'Media';
    } else {
      fill.className = 'pw-strength-fill pw-strong';
      lbl.textContent = 'Forte ✓';
    }
  });

  // Blocco automatico inattività
  $('sel-idle-timeout').addEventListener('change', (e) => {
    localStorage.setItem('vikos_idle_timeout', e.target.value);
    resetIdleLockTimer();
    const m = Number(e.target.value);
    showToast(m > 0 ? `Blocco automatico dopo ${m} minuti attivato.` : 'Blocco automatico disattivato.');
  });

  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((evName) => {
    document.addEventListener(evName, () => {
      if (state.user && $('pin-lock-overlay').classList.contains('hidden')) {
        resetIdleLockTimer();
      }
    }, { passive: true });
  });

  // Gestione PIN a 4 cifre (imposta, rimuovi, blocca ora, tastierino sblocco)
  $('pin-setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) return;
    const errEl = $('pin-setup-error');
    errEl.classList.add('hidden');
    const p1 = $('pin-new-input').value.trim();
    const p2 = $('pin-confirm-input').value.trim();
    if (!/^\d{4}$/.test(p1)) {
      errEl.textContent = 'Il PIN deve essere esattamente di 4 cifre numeriche.';
      errEl.classList.remove('hidden');
      return;
    }
    if (p1 !== p2) {
      errEl.textContent = 'I due PIN non coincidono.';
      errEl.classList.remove('hidden');
      return;
    }
    const hashed = await hashPinCode(state.user.id, p1);
    localStorage.setItem(`vikos_pin_hash_${state.user.id}`, hashed);
    $('pin-setup-form').reset();
    $('pin-status-text').textContent = '🔒 PIN a 4 cifre attivo su questo dispositivo';
    $('btn-lock-now').classList.remove('hidden');
    $('btn-remove-pin').classList.remove('hidden');
    showToast('PIN a 4 cifre salvato!');
  });

  $('btn-remove-pin').addEventListener('click', () => {
    if (!state.user) return;
    if (!confirm('Vuoi rimuovere il PIN rapido da questo dispositivo?')) return;
    localStorage.removeItem(`vikos_pin_hash_${state.user.id}`);
    $('pin-status-text').textContent = 'Nessun PIN impostato';
    $('btn-lock-now').classList.add('hidden');
    $('btn-remove-pin').classList.add('hidden');
    showToast('PIN rimosso.');
  });

  $('btn-lock-now').addEventListener('click', () => {
    closeModal('profile-modal');
    lockAppWithPin();
  });

  async function pushPinDigit(digit) {
    if (!state.user || $('pin-lock-overlay').classList.contains('hidden')) return;
    if (state.pinBuffer.length >= 4) return;
    $('pin-lock-error').classList.add('hidden');
    state.pinBuffer += digit;
    updatePinDotsUI();
    if (state.pinBuffer.length === 4) {
      const enteredHash = await hashPinCode(state.user.id, state.pinBuffer);
      const savedHash = getSavedPinHash(state.user.id);
      if (enteredHash === savedHash) {
        $('pin-lock-overlay').classList.add('hidden');
        state.pinBuffer = '';
        updatePinDotsUI();
        resetIdleLockTimer();
      } else {
        $('pin-lock-error').classList.remove('hidden');
        if (navigator.vibrate) navigator.vibrate([40, 40, 40]);
        setTimeout(() => {
          state.pinBuffer = '';
          updatePinDotsUI();
        }, 300);
      }
    }
  }

  document.querySelectorAll('[data-pin-digit]').forEach((btn) => {
    btn.addEventListener('click', () => pushPinDigit(btn.getAttribute('data-pin-digit')));
  });
  $('btn-pin-clear').addEventListener('click', () => {
    state.pinBuffer = '';
    updatePinDotsUI();
    $('pin-lock-error').classList.add('hidden');
  });
  $('btn-pin-back').addEventListener('click', () => {
    state.pinBuffer = state.pinBuffer.slice(0, -1);
    updatePinDotsUI();
  });
  document.addEventListener('keydown', (e) => {
    if ($('pin-lock-overlay').classList.contains('hidden')) return;
    if (/^\d$/.test(e.key)) pushPinDigit(e.key);
    else if (e.key === 'Backspace') {
      state.pinBuffer = state.pinBuffer.slice(0, -1);
      updatePinDotsUI();
    }
  });

  $('btn-pin-forgot').addEventListener('click', async () => {
    if (state.user) localStorage.removeItem(`vikos_pin_hash_${state.user.id}`);
    $('pin-lock-overlay').classList.add('hidden');
    await db.logout();
    showAuthView();
    showToast('PIN rimosso: accedi normalmente con email e password.');
  });

  // Cambio password blindato (richiede verifica password attuale)
  $('profile-pass-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('prof-pass-error');
    errEl.classList.add('hidden');
    const currPass = $('prof-curr-pass').value;
    const p1 = $('prof-new-pass').value;
    const p2 = $('prof-confirm-pass').value;
    if (p1 !== p2) {
      errEl.textContent = 'Le due nuove password non coincidono.';
      errEl.classList.remove('hidden');
      return;
    }
    await withLoading($('btn-prof-save-pass'), 'Verifica...', async () => {
      try {
        await db.verifyCurrentPassword(state.user.email, currPass);
        await db.updatePassword(p1);
        db.logAuditEvent('Password cambiata', state.user.email);
        $('profile-pass-form').reset();
        $('pw-strength-fill').className = 'pw-strength-fill';
        $('pw-strength-label').textContent = '';
        showToast('Password aggiornata con successo!');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Cambio Email dell'account
  $('profile-email-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('prof-email-error');
    const okEl = $('prof-email-success');
    errEl.classList.add('hidden');
    okEl.classList.add('hidden');
    const nextEmail = $('prof-new-email').value.trim().toLowerCase();
    if (nextEmail === (state.user.email || '').toLowerCase()) {
      errEl.textContent = 'Hai inserito la stessa email attuale.';
      errEl.classList.remove('hidden');
      return;
    }
    await withLoading($('btn-prof-save-email'), 'Invio...', async () => {
      try {
        const msg = await db.updateEmail(nextEmail);
        db.logAuditEvent('Richiesta cambio email', `${state.user.email} -> ${nextEmail}`);
        if (db.isDemo) {
          state.user.email = nextEmail;
          $('prof-curr-email').textContent = nextEmail;
          $('prof-email').textContent = nextEmail;
        }
        $('profile-email-form').reset();
        okEl.textContent = msg;
        okEl.classList.remove('hidden');
        showToast('Richiesta cambio email completata!');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  $('btn-refresh-audit').addEventListener('click', renderSecurityAuditLogs);

  $('btn-logout-all').addEventListener('click', async () => {
    if (!confirm('Vuoi disconnettere il tuo account da tutti i telefoni e PC collegati?')) return;
    try {
      await db.logoutAll();
      closeModal('profile-modal');
      showAuthView();
      showToast('Account disconnesso da tutti i dispositivi.');
    } catch (err) {
      showToast('Errore: ' + err.message);
    }
  });

  $('btn-pwa-install').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const res = await state.deferredInstallPrompt.userChoice.catch(() => null);
    if (res && res.outcome === 'accepted') {
      $('btn-pwa-install').classList.add('hidden');
      state.deferredInstallPrompt = null;
    }
  });

  $('btn-check-updates').addEventListener('click', async () => {
    const btn = $('btn-check-updates');
    await withLoading(btn, 'Controllo...', async () => {
      if (!state.swReg) {
        showToast('Hai già l\'ultima versione disponibile!');
        return;
      }
      try {
        await state.swReg.update();
        if (state.waitingSw || state.swReg.waiting) {
          state.waitingSw = state.waitingSw || state.swReg.waiting;
          closeModal('profile-modal');
          $('update-modal').classList.remove('hidden');
        } else if (state.swReg.installing) {
          showToast('Download aggiornamento in corso...');
        } else {
          showToast('App già aggiornata all\'ultima versione!');
        }
      } catch {
        showToast('Impossibile verificare adesso (controlla la connessione).');
      }
    });
  });

  $('btn-prof-support').addEventListener('click', () => {
    closeModal('profile-modal');
    $('support-form').reset();
    openModal('support-modal');
  });

  function updateSwapSummaryBox() {
    const box = $('swap-summary-box');
    const ctx = state.swapTargetCtx;
    const targetSel = $('swap-target');
    const counterSel = $('swap-counter-shift');
    if (!ctx || !targetSel.value) {
      box.classList.add('hidden');
      return;
    }
    const slot = $('swap-slot').value;
    const colName = targetSel.options[targetSel.selectedIndex]?.getAttribute('data-col-name') || 'il collega';
    const lTime = TU.formatTimeShort(ctx.sched?.lunch_start || getDefaultSlotStart('lunch', state.user?.department));
    const dTime = TU.formatTimeShort(ctx.sched?.dinner_start || getDefaultSlotStart('dinner', state.user?.department));
    const myTimeLbl = slot === 'both' ? `${lTime} + ${dTime}` : slot === 'lunch' ? lTime : dTime;
    const myDesc = `${formatDayLabel(ctx.dateISO)} • ${formatSwapSlotLabel(slot, myTimeLbl)}`;
    const cVal = counterSel.value;
    if (cVal) {
      const cLabel = counterSel.options[counterSel.selectedIndex]?.textContent || '';
      box.innerHTML = `🔄 <strong>Scambio confermato all'accettazione:</strong><br>• ${escapeHtml(colName)} farà: ${escapeHtml(myDesc)}<br>• Tu farai: ${escapeHtml(cLabel)}`;
    } else {
      box.innerHTML = `➡️ <strong>Cessione turno:</strong> ${escapeHtml(colName)} coprirà ${escapeHtml(myDesc)}`;
    }
    box.classList.remove('hidden');
  }

  async function loadColleagueCounterShifts() {
    const counterSel = $('swap-counter-shift');
    const targetId = $('swap-target').value;
    const ctx = state.swapTargetCtx;
    const mySlot = $('swap-slot').value;
    const selectedCol = (state.swapColleagues || []).find((c) => c.id === targetId);
    const moveLunch = mySlot === 'lunch' || mySlot === 'both';
    const moveDinner = mySlot === 'dinner' || mySlot === 'both';
    const targetBusyOnMySlot = Boolean(selectedCol && ((moveLunch && selectedCol.busy_lunch) || (moveDinner && selectedCol.busy_dinner)));

    if (!targetId || !ctx) {
      counterSel.innerHTML = '<option value="">— Solo cessione (nessun turno in cambio) —</option>';
      updateSwapSummaryBox();
      return;
    }

    counterSel.innerHTML = '<option value="">Caricamento turni del collega...</option>';
    try {
      const list = await db.getColleagueSwappableShifts(state.user.id, targetId);
      const dept = state.user?.department || 'sala';
      const opts = [];
      if (!targetBusyOnMySlot) {
        opts.push('<option value="">— Solo cessione (nessun turno in cambio) —</option>');
      }
      for (const sc of list) {
        const isSameDay = sc.work_date === ctx.dateISO;
        const lTime = TU.formatTimeShort(sc.lunch_start || getDefaultSlotStart('lunch', dept));
        const dTime = TU.formatTimeShort(sc.dinner_start || getDefaultSlotStart('dinner', dept));

        // Se il collega è già occupato nello stesso slot quel giorno, mostra solo lo scambio compatibile su quel giorno
        if (targetBusyOnMySlot && !isSameDay) continue;

        if (sc.lunch && (!sc.my_lunch || (isSameDay && moveLunch))) {
          const val = `${sc.work_date}|lunch`;
          opts.push(`<option value="${val}">${formatDayLabel(sc.work_date)} • ☀️ Pranzo • ${lTime}</option>`);
        }
        if (sc.dinner && (!sc.my_dinner || (isSameDay && moveDinner))) {
          const val = `${sc.work_date}|dinner`;
          opts.push(`<option value="${val}">${formatDayLabel(sc.work_date)} • 🌙 Cena • ${dTime}</option>`);
        }
        if (sc.lunch && sc.dinner && ((!sc.my_lunch && !sc.my_dinner) || (isSameDay && moveLunch && moveDinner))) {
          const val = `${sc.work_date}|both`;
          opts.push(`<option value="${val}">${formatDayLabel(sc.work_date)} • ☀️ Pranzo + 🌙 Cena • ${lTime} + ${dTime}</option>`);
        }
      }
      if (opts.length === 0) {
        opts.push('<option value="">Nessun turno scambiabile disponibile per questo collega</option>');
      }
      counterSel.innerHTML = opts.join('');
    } catch (_) {
      counterSel.innerHTML = '<option value="">— Solo cessione (nessun turno in cambio) —</option>';
    }
    updateSwapSummaryBox();
  }

  function populateSwapColleaguesSelect() {
    const slot = $('swap-slot').value;
    const moveLunch = slot === 'lunch' || slot === 'both';
    const moveDinner = slot === 'dinner' || slot === 'both';
    const targetSel = $('swap-target');
    const colleagues = state.swapColleagues || [];

    if (colleagues.length === 0) {
      targetSel.innerHTML = '<option value="">Nessun collega attivo nel tuo reparto</option>';
      loadColleagueCounterShifts();
      return;
    }

    const free = colleagues.filter((c) => !((moveLunch && c.busy_lunch) || (moveDinner && c.busy_dinner)));

    if (free.length === 0) {
      targetSel.innerHTML = '<option value="">Nessun collega libero nel tuo reparto per questo turno</option>';
    } else {
      targetSel.innerHTML = free
        .map((c) => `<option value="${c.id}" data-col-name="${escapeHtml(c.full_name)}">${escapeHtml(c.full_name)}</option>`)
        .join('');
    }
    loadColleagueCounterShifts();
  }

  $('swap-slot').addEventListener('change', populateSwapColleaguesSelect);
  $('swap-target').addEventListener('change', loadColleagueCounterShifts);
  $('swap-counter-shift').addEventListener('change', updateSwapSummaryBox);

  // Dipendente: Proponi Scambio Turno dalla Hero Card (oggi se senza ore + giorni futuri)
  $('btn-hero-swap').addEventListener('click', async () => {
    const ctx = state.todayContext;
    if (!ctx || !ctx.sched || ctx.dateISO < TU.todayISO() || ctx.shift) return;
    state.swapTargetCtx = ctx;
    state.swapColleagues = [];
    $('swap-modal-title').textContent = `🔄 Scambio turno — ${formatDayLabel(ctx.dateISO)}`;
    $('swap-error').classList.add('hidden');
    $('swap-summary-box').classList.add('hidden');
    $('swap-note').value = '';

    const dept = state.user?.department || 'sala';
    const lTime = TU.formatTimeShort(ctx.sched.lunch_start || getDefaultSlotStart('lunch', dept));
    const dTime = TU.formatTimeShort(ctx.sched.dinner_start || getDefaultSlotStart('dinner', dept));

    const slotSel = $('swap-slot');
    const slotOpts = [];
    if (ctx.sched.lunch && ctx.sched.dinner) {
      slotOpts.push(`<option value="both">☀️ Pranzo (${lTime}) + 🌙 Cena (${dTime})</option>`);
      slotOpts.push(`<option value="lunch">☀️ Solo Pranzo (dalle ${lTime})</option>`);
      slotOpts.push(`<option value="dinner">🌙 Solo Cena (dalle ${dTime})</option>`);
    } else if (ctx.sched.lunch) {
      slotOpts.push(`<option value="lunch">☀️ Pranzo (dalle ${lTime})</option>`);
    } else if (ctx.sched.dinner) {
      slotOpts.push(`<option value="dinner">🌙 Cena (dalle ${dTime})</option>`);
    }
    slotSel.innerHTML = slotOpts.join('');

    const targetSel = $('swap-target');
    targetSel.innerHTML = '<option value="">Caricamento colleghi...</option>';
    $('swap-counter-shift').innerHTML = '<option value="">— Solo cessione (nessun turno in cambio) —</option>';
    openModal('swap-modal');
    try {
      state.swapColleagues = await db.getSameDeptColleagues(state.user.id, ctx.dateISO);
      populateSwapColleaguesSelect();
    } catch (err) {
      targetSel.innerHTML = '<option value="">Errore caricamento colleghi</option>';
    }
  });

  $('swap-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('swap-error');
    errEl.classList.add('hidden');
    const ctx = state.swapTargetCtx;
    const targetId = $('swap-target').value;
    if (!ctx || !targetId) {
      errEl.textContent = 'Seleziona un collega a cui proporre lo scambio.';
      errEl.classList.remove('hidden');
      return;
    }
    const counterVal = $('swap-counter-shift').value || '';
    let counterWorkDate = null;
    let counterSlot = null;
    if (counterVal.includes('|')) {
      [counterWorkDate, counterSlot] = counterVal.split('|');
    }
    await withLoading($('btn-save-swap'), 'Invio...', async () => {
      try {
        await db.createShiftSwap({
          requesterId: state.user.id,
          targetId,
          workDate: ctx.dateISO,
          slot: $('swap-slot').value,
          note: $('swap-note').value,
          counterWorkDate,
          counterSlot
        });
        closeModal('swap-modal');
        showToast('Proposta di scambio inviata al collega!');
        await renderEmployeeWeek();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Dipendente: Accetta (aggiorna subito calendario) / Rifiuta / Annulla scambio turno dal banner in alto
  $('emp-swap-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-swap-action]');
    if (!btn) return;
    const swapId = btn.getAttribute('data-swap-id');
    const action = btn.getAttribute('data-swap-action');
    await withLoading(btn, '...', async () => {
      try {
        await db.respondShiftSwap(swapId, action);
        if (action === 'accept') showToast('Scambio confermato! Il calendario è stato aggiornato.');
        else if (action === 'reject') showToast('Scambio rifiutato.');
        else showToast('Richiesta di scambio annullata.');
        await Promise.all([renderEmployeeWeek(), renderTodayHero(true)]);
        if (state.user.role === 'super') {
          await Promise.all([renderPendingAlerts(), renderAdminSchedule()]);
        }
      } catch (err) {
        showToast('Errore: ' + err.message);
      }
    });
  });

  // Switch modalità grafico annuale (€ vs Ore) + Export Annuale (.txt / .csv)
  document.querySelectorAll('[data-emp-chart-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.empChartMode = btn.getAttribute('data-emp-chart-mode');
      document.querySelectorAll('[data-emp-chart-mode]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (state.empAnnualCache) {
        renderAnnualBarChart($('emp-ann-chart'), state.empAnnualCache.monthsData, state.empChartMode, (m) => {
          openEmployeeMonthDetailModal(state.empAnnualCache.year, m);
        });
      }
    });
  });

  document.querySelectorAll('[data-adm-chart-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.admChartMode = btn.getAttribute('data-adm-chart-mode');
      document.querySelectorAll('[data-adm-chart-mode]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (state.admAnnualCache) {
        renderAnnualBarChart($('adm-ann-chart'), state.admAnnualCache.monthsData, state.admChartMode, async (m) => {
          state.admYear = state.admAnnualCache.year;
          state.admMonth = m;
          switchAdminTab('summary');
          await renderAdminSummary();
        });
      }
    });
  });

  $('btn-export-year-txt').addEventListener('click', () => {
    const c = state.admAnnualCache;
    if (!c) return;
    const lines = [
      '============================================================',
      `VIKOS TURNI - BILANCIO ANNUALE ${c.year}`,
      `Reparto: ${c.deptFilter === 'all' ? 'TUTTI I REPARTI' : c.deptFilter.toUpperCase()}`,
      '============================================================',
      `Ore totali anno   : ${c.yearHours.toFixed(2).replace('.', ',')} h`,
      `Totale dovuto     : ${TU.formatEur(c.yearEuro)} (incl. mance ${TU.formatEur(c.yearTips)})`,
      `Già pagato        : ${TU.formatEur(c.yearPaidEuro)}`,
      `Ancora da saldare : ${TU.formatEur(c.yearUnpaidEuro)}`,
      '',
      '--- RIEPILOGO PER MESE ---'
    ];
    for (let m = 0; m < 12; m++) {
      const md = c.monthsData[m];
      if (md.hours <= 0 && md.euro <= 0) continue;
      const mName = new Date(c.year, m, 1).toLocaleDateString('it-IT', { month: 'long' }).toUpperCase();
      lines.push(`- ${mName.padEnd(10, ' ')} : ${md.hours.toFixed(2).replace('.', ',').padStart(7, ' ')} h  |  ${TU.formatEur(md.euro)} (${md.byEmp.size} dip.)`);
    }
    lines.push('');
    lines.push('--- RIEPILOGO PER DIPENDENTE ---');
    c.sortedEmps.forEach((item, idx) => {
      lines.push(`${idx + 1}) ${item.emp.full_name.toUpperCase()} (${(item.emp.department || '').toUpperCase()})`);
      lines.push(`   Giorni: ${item.days} | Mesi: ${item.monthsSet.size} | Ore: ${item.hours.toFixed(2).replace('.', ',')} h | Totale: ${TU.formatEur(item.euro)}${item.tips > 0 ? ` (di cui mance ${TU.formatEur(item.tips)})` : ''}`);
    });
    lines.push('============================================================');
    downloadTXT(`bilancio_annuale_${c.year}.txt`, lines.join('\n'));
    showToast(`Resoconto annuale ${c.year} (.txt) scaricato!`);
  });

  $('btn-export-year-csv').addEventListener('click', () => {
    const c = state.admAnnualCache;
    if (!c) return;
    const rows = [
      ['Dipendente', 'Reparto', 'Stato', 'Giorni Lavorati', 'Mesi Lavorati', 'Ore Totali', 'Mance (€)', 'Totale Anno (€)', 'Mesi Da Saldare']
    ];
    for (const item of c.sortedEmps) {
      rows.push([
        item.emp.full_name,
        item.emp.department,
        item.emp.is_active ? 'Attivo' : 'Ex dipendente',
        item.days,
        item.monthsSet.size,
        item.hours.toFixed(2).replace('.', ','),
        item.tips.toFixed(2).replace('.', ','),
        item.euro.toFixed(2).replace('.', ','),
        item.unpaidMonths
      ]);
    }
    downloadCSV(`bilancio_annuale_${c.year}.csv`, rows);
    showToast(`Foglio Excel annuale ${c.year} (.csv) scaricato!`);
  });

  // Chiusura modali (bottone X, Annulla o click sullo sfondo)
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bg) => {
    bg.addEventListener('click', () => {
      const modal = bg.closest('.modal');
      if (!modal || modal.id === 'update-modal') return; // il pop-up aggiornamento non si chiude cliccando fuori
      closeModal(modal.id);
    });
  });
}

// Avvio
document.addEventListener('DOMContentLoaded', initApp);
