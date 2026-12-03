// ============================================================================
// VIKOS TURNI - Layer Dati (Supabase + Modalità Demo locale)
// Questa astrazione permette di:
//  1) Testare subito l'app in locale senza configurazioni (Modalità Demo)
//  2) Usare Supabase gratis (Opzione A) inserendo URL e ANON_KEY in config.js
//  3) Migrare in futuro a un backend proprio (Opzione B) cambiando solo questo file!
// ============================================================================

window.TimeUtils = {
  toDateISO(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  },

  todayISO() {
    return this.toDateISO(new Date());
  },

  // Giornata lavorativa ristorazione: fino alle 03:00 di notte conta ancora il giorno precedente
  businessNowDate(cutoffHour = 3) {
    const d = new Date();
    if (d.getHours() < cutoffHour) {
      d.setDate(d.getDate() - 1);
    }
    return d;
  },

  businessTodayISO(cutoffHour = 3) {
    return this.toDateISO(this.businessNowDate(cutoffHour));
  },

  yesterdayISO() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.toDateISO(d);
  },

  daysSince(workDateISO) {
    const [y, m, d] = workDateISO.split('-').map(Number);
    const shiftDay = new Date(y, m - 1, d);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((today - shiftDay) / (1000 * 60 * 60 * 24));
  },

  // Il dipendente può modificare turni degli ultimi 31 giorni; se > 5 giorni scatta alert all'Admin!
  isEditableByEmployee(workDateISO) {
    const diff = this.daysSince(workDateISO);
    return diff >= 0 && diff <= 31;
  },

  isLateEdit(workDateISO) {
    return this.daysSince(workDateISO) > 5;
  },

  calcIntervalHours(startStr, endStr, allowMidnightWrap = true) {
    if (!startStr || !endStr) return 0;
    const [sh, sm] = startStr.split(':').map(Number);
    const [eh, em] = endStr.split(':').map(Number);
    let mins = (eh * 60 + em) - (sh * 60 + sm);
    if (mins < 0) {
      if (!allowMidnightWrap) return -1;
      mins += 24 * 60; // turno oltre mezzanotte
    }
    return Math.round((mins / 60) * 100) / 100;
  },

  validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd, workDate = null, isAdminOverride = false }) {
    if (!lunchStart && !dinnerStart) {
      return 'Seleziona almeno un turno (Pranzo o Cena), oppure clicca Elimina.';
    }
    if (lunchStart && lunchEnd) {
      const lh = this.calcIntervalHours(lunchStart, lunchEnd, false);
      if (lh <= 0) return 'L\'orario di fine Pranzo deve essere dopo l\'inizio.';
      if (lh > 8) return 'Il turno Pranzo non può superare le 8 ore.';
    }
    if (dinnerStart && dinnerEnd) {
      const dh = this.calcIntervalHours(dinnerStart, dinnerEnd, true);
      if (dh <= 0 || dh > 10) {
        return 'Il turno Cena deve durare tra 15 minuti e 10 ore (controlla inizio e fine).';
      }
    }
    if (lunchEnd && dinnerStart && dinnerStart < lunchEnd) {
      return 'Il turno Cena non può iniziare prima della fine del Pranzo.';
    }
    // Blocco anti-anticipo: sul giorno corrente consente fino al quarto d'ora successivo
    // (es. :00-:14 -> max :15; :15-:29 -> max :30; :30-:44 -> max :45; :45-:59 -> ora successiva :00)
    if (!isAdminOverride && workDate && workDate === this.todayISO()) {
      const now = new Date();
      const nowMins = now.getHours() * 60 + now.getMinutes();
      const maxAllowedMins = (Math.floor(nowMins / 15) + 1) * 15;
      const nowStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const maxH = Math.floor(maxAllowedMins / 60) % 24;
      const maxM = maxAllowedMins % 60;
      const maxStr = `${String(maxH).padStart(2, '0')}:${String(maxM).padStart(2, '0')}`;
      const toMins = (t, isDinner) => {
        if (!t) return null;
        const [h, m] = t.split(':').map(Number);
        let tot = h * 60 + m;
        if (isDinner && h < 4) tot += 24 * 60; // 00:00-03:45 appartengono alla notte successiva
        return tot;
      };
      const checks = [
        toMins(lunchStart, false),
        toMins(lunchEnd, false),
        toMins(dinnerStart, true),
        toMins(dinnerEnd, true)
      ];
      if (checks.some((m) => m !== null && m > maxAllowedMins)) {
        return `Non puoi inserire un orario oltre le ${maxStr} (adesso sono le ${nowStr}).`;
      }
    }
    return null;
  },

  calcShiftTotalHours(shift) {
    const lunch = Math.max(0, this.calcIntervalHours(shift.lunch_start, shift.lunch_end, false));
    const dinner = Math.max(0, this.calcIntervalHours(shift.dinner_start, shift.dinner_end, true));
    return Math.round((lunch + dinner) * 100) / 100;
  },

  yearMonthKey(year, monthIndex) {
    return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  },

  formatDateTimeShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' }) +
      ' alle ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  },

  getMonthRange(year, monthIndex) {
    const start = `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(year, monthIndex + 1, 0).getDate();
    const end = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    return { start, end, lastDay };
  },

  getMondayOfWeek(dateObj) {
    const d = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    const day = d.getDay(); // 0=Dom, 1=Lun...
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return d;
  },

  getWeekDays(mondayDate) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mondayDate.getFullYear(), mondayDate.getMonth(), mondayDate.getDate() + i);
      days.push(this.toDateISO(d));
    }
    return days;
  },

  formatEur(value) {
    return Number(value || 0).toLocaleString('it-IT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }) + ' €';
  },

  formatTimeShort(t) {
    if (!t) return '';
    return t.slice(0, 5);
  }
};

// ============================================================================
// 1. DEMO DATA SERVICE (localStorage - dati realistici per test e demo al capo)
// ============================================================================
class DemoDataService {
  constructor() {
    this.isDemo = true;
    this.STORAGE_KEY = 'vikos_turni_demo_v8';
    this.SESSION_KEY = 'vikos_turni_demo_session';
    this._ensureSeed();
  }

  _load() {
    const raw = localStorage.getItem(this.STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  }

  _save(db) {
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(db));
  }

  resetDemo() {
    localStorage.removeItem(this.STORAGE_KEY);
    localStorage.removeItem(this.SESSION_KEY);
    this._ensureSeed();
  }

  _ensureSeed() {
    if (this._load()) return;

    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const todayDay = now.getDate();

    const makeDate = (dayOffset) => {
      const d = new Date(y, m, Math.max(1, todayDay - dayOffset));
      return window.TimeUtils.toDateISO(d);
    };

    const makePrevMonthDate = (monthsBack, dayNum) => {
      const targetMonth = m - monthsBack;
      if (targetMonth < 0) return null; // resta nell'anno corrente per la demo annuale
      const d = new Date(y, targetMonth, dayNum);
      return window.TimeUtils.toDateISO(d);
    };

    const profiles = [
      { id: 'u-admin', full_name: 'Titolare Vikos', email: 'capo@vikos.demo', role: 'admin', department: 'altro', hourly_rate: 0, is_active: true },
      { id: 'u-marco', full_name: 'Marco Rossi', email: 'marco@vikos.demo', role: 'super', department: 'sala', hourly_rate: 9.50, is_active: true },
      { id: 'u-luca', full_name: 'Luca Bianchi', email: 'luca@vikos.demo', role: 'employee', department: 'cucina', hourly_rate: 11.50, is_active: true },
      { id: 'u-sofia', full_name: 'Sofia Conti', email: 'sofia@vikos.demo', role: 'employee', department: 'sala', hourly_rate: 8.50, is_active: true },
      { id: 'u-ex', full_name: 'Matteo Ex-Cameriere', email: 'matteo@vikos.demo', role: 'employee', department: 'sala', hourly_rate: 8.50, is_active: false }
    ];

    const rawShifts = [
      // Marco: turni bloccati + turno di ieri modificabile
      { id: 's-1', user_id: 'u-marco', work_date: makeDate(6), lunch_start: '11:30', lunch_end: '15:00', dinner_start: '18:30', dinner_end: '23:30', hourly_rate_snapshot: 9.50, notes: 'Sabato pieno' },
      { id: 's-2', user_id: 'u-marco', work_date: makeDate(4), lunch_start: null, lunch_end: null, dinner_start: '19:00', dinner_end: '00:30', hourly_rate_snapshot: 9.50, notes: 'Chiusura sala' },
      { id: 's-3', user_id: 'u-marco', work_date: makeDate(1), lunch_start: '12:00', lunch_end: '15:00', dinner_start: '19:00', dinner_end: '23:00', hourly_rate_snapshot: 9.50, notes: '' },

      // Luca (Cucina)
      { id: 's-4', user_id: 'u-luca', work_date: makeDate(6), lunch_start: '10:30', lunch_end: '15:30', dinner_start: '18:00', dinner_end: '23:30', hourly_rate_snapshot: 11.50, notes: 'Preparazione linea' },
      { id: 's-5', user_id: 'u-luca', work_date: makeDate(3), lunch_start: null, lunch_end: null, dinner_start: '18:00', dinner_end: '00:00', hourly_rate_snapshot: 11.50, notes: '' },
      { id: 's-6', user_id: 'u-luca', work_date: makeDate(1), lunch_start: '11:00', lunch_end: '15:00', dinner_start: null, dinner_end: null, hourly_rate_snapshot: 11.50, notes: '' },

      // Sofia (Sala) - incluso un turno straordinario in attesa di conferma!
      { id: 's-7', user_id: 'u-sofia', work_date: makeDate(5), lunch_start: null, lunch_end: null, dinner_start: '19:00', dinner_end: '23:30', hourly_rate_snapshot: 8.50, notes: '' },
      { id: 's-8', user_id: 'u-sofia', work_date: makeDate(2), lunch_start: '12:00', lunch_end: '15:30', dinner_start: '19:00', dinner_end: '23:30', hourly_rate_snapshot: 8.50, notes: '' },
      { id: 's-extra-demo', user_id: 'u-sofia', work_date: window.TimeUtils.todayISO(), lunch_start: null, lunch_end: null, dinner_start: '19:00', dinner_end: '23:00', hourly_rate_snapshot: 8.50, notes: 'Sostituzione collega all\'ultimo', is_extra: true, status: 'pending_approval' },

      // Matteo (archiviato, ma ha ore nello storico del mese!)
      { id: 's-9', user_id: 'u-ex', work_date: makeDate(7), lunch_start: null, lunch_end: null, dinner_start: '19:00', dinner_end: '23:00', hourly_rate_snapshot: 8.50, notes: 'Ultimo turno' }
    ];

    // Turni demo nei mesi precedenti dell'anno corrente (per testare subito la vista Annuale)
    const pastDemos = [
      { mBack: 1, day: 5, uid: 'u-marco', ls: '11:30', le: '15:00', ds: '18:30', de: '23:30', rate: 9.50 },
      { mBack: 1, day: 12, uid: 'u-marco', ls: null, le: null, ds: '19:00', de: '00:00', rate: 9.50 },
      { mBack: 1, day: 5, uid: 'u-luca', ls: '10:30', le: '15:30', ds: '18:00', de: '23:30', rate: 11.50 },
      { mBack: 1, day: 19, uid: 'u-luca', ls: '11:00', le: '15:00', ds: '18:30', de: '23:30', rate: 11.50 },
      { mBack: 1, day: 12, uid: 'u-sofia', ls: '12:00', le: '15:30', ds: '19:00', de: '23:30', rate: 8.50 },
      { mBack: 1, day: 18, uid: 'u-ex', ls: null, le: null, ds: '19:00', de: '23:30', rate: 8.50 },
      { mBack: 2, day: 8, uid: 'u-marco', ls: '11:30', le: '15:00', ds: '19:00', de: '23:30', rate: 9.00 },
      { mBack: 2, day: 15, uid: 'u-luca', ls: '10:30', le: '15:00', ds: '18:00', de: '23:30', rate: 11.00 },
      { mBack: 2, day: 22, uid: 'u-ex', ls: '12:00', le: '15:00', ds: '19:00', de: '23:00', rate: 8.50 }
    ];
    pastDemos.forEach((p, idx) => {
      const wd = makePrevMonthDate(p.mBack, p.day);
      if (wd) {
        rawShifts.push({
          id: `s-past-${idx}`,
          user_id: p.uid,
          work_date: wd,
          lunch_start: p.ls,
          lunch_end: p.le,
          dinner_start: p.ds,
          dinner_end: p.de,
          hourly_rate_snapshot: p.rate,
          notes: ''
        });
      }
    });

    // Evita date duplicate se siamo nei primi giorni del mese
    const uniqueMap = new Map();
    const nowIso = new Date().toISOString();
    for (const s of rawShifts) {
      const key = `${s.user_id}_${s.work_date}`;
      if (!uniqueMap.has(key)) {
        s.total_hours = window.TimeUtils.calcShiftTotalHours(s);
        s.updated_at = s.updated_at || nowIso;
        s.updated_by_admin = Boolean(s.updated_by_admin);
        s.is_extra = Boolean(s.is_extra);
        s.status = s.status || 'approved';
        uniqueMap.set(key, s);
      }
    }

    // Pianificazione settimanale demo (questa settimana)
    const monday = window.TimeUtils.getMondayOfWeek(now);
    const weekDays = window.TimeUtils.getWeekDays(monday);
    const todayISO = window.TimeUtils.todayISO();
    const yesterdayISO = window.TimeUtils.yesterdayISO();

    const scheduledMap = new Map();
    const addSched = (uid, wd, lunch, dinner, lunchStart = '11:30', dinnerStart = '18:30') => {
      if (!wd) return;
      scheduledMap.set(`${uid}_${wd}`, {
        id: `sc-${uid}-${wd}`,
        user_id: uid,
        work_date: wd,
        lunch,
        lunch_start: lunch ? lunchStart : null,
        dinner,
        dinner_start: dinner ? dinnerStart : null,
        is_published: true
      });
    };

    // Marco lavora oggi, ieri e ven/sab/dom
    addSched('u-marco', todayISO, true, true, '11:30', '18:30');
    addSched('u-marco', yesterdayISO, true, true, '12:00', '19:00');
    addSched('u-marco', weekDays[4], false, true, null, '19:00');
    addSched('u-marco', weekDays[5], true, true, '11:30', '18:30');
    addSched('u-marco', weekDays[6], true, false, '11:30', null);
    // Luca (Cucina) entra un po' prima
    addSched('u-luca', todayISO, true, true, '10:30', '18:00');
    addSched('u-luca', yesterdayISO, true, false, '10:30', null);
    addSched('u-luca', weekDays[2], false, true, null, '18:00');
    addSched('u-luca', weekDays[4], true, true, '10:30', '18:00');
    addSched('u-luca', weekDays[5], true, true, '10:30', '18:00');
    // Sofia lavora ven/sab (NON oggi -> così il suo turno di oggi è uno straordinario in attesa!)
    addSched('u-sofia', weekDays[4], false, true, null, '19:00');
    addSched('u-sofia', weekDays[5], true, true, '12:00', '19:00');
    if (todayISO === weekDays[4] || todayISO === weekDays[5]) {
      scheduledMap.delete(`u-sofia_${todayISO}`);
    }

    const ymNow = window.TimeUtils.yearMonthKey(y, m);
    const ymPrev = m > 0 ? window.TimeUtils.yearMonthKey(y, m - 1) : null;
    const payments = [
      { user_id: 'u-marco', year_month: ymNow, is_paid: false, paid_at: null, advance_eur: 50, bonus_eur: 0, payment_notes: 'Acconto contanti' }
    ];
    if (ymPrev) {
      payments.push(
        { user_id: 'u-marco', year_month: ymPrev, is_paid: true, paid_at: nowIso, advance_eur: 0, bonus_eur: 20, payment_notes: 'Bonifico + extra sabato' },
        { user_id: 'u-luca', year_month: ymPrev, is_paid: true, paid_at: nowIso, advance_eur: 0, bonus_eur: 0, payment_notes: 'Bonifico' }
      );
    }

    const db = {
      profiles,
      shifts: Array.from(uniqueMap.values()),
      scheduled_shifts: Array.from(scheduledMap.values()),
      day_notices: [
        { work_date: todayISO, message: 'Tavolata da 28 persone alle 20:30 — preparare sala grande!' }
      ],
      unavailabilities: [
        { id: 'unav-demo-1', user_id: 'u-sofia', work_date: weekDays[3], lunch: false, dinner: true, reason: 'Esame università' }
      ],
      payments,
      invites: [
        { code: 'VIK-1234', full_name: 'Giulia Nuova', department: 'sala', hourly_rate: 8.50, used: false, created_at: nowIso }
      ]
    };
    this._save(db);
  }

  async getCurrentUser() {
    const uid = localStorage.getItem(this.SESSION_KEY);
    if (!uid) return null;
    const db = this._load();
    const profile = db.profiles.find((p) => p.id === uid);
    if (!profile || !profile.is_active) {
      localStorage.removeItem(this.SESSION_KEY);
      return null;
    }
    profile.weekly_unavail = profile.weekly_unavail || {};
    return profile;
  }

  async login(email, password) {
    if (!password || password.length < 3) throw new Error('Inserisci una password valida.');
    const db = this._load();
    const user = db.profiles.find((p) => p.email.toLowerCase() === email.trim().toLowerCase());
    if (!user) throw new Error('Account non trovato. Usa i pulsanti rapidi demo o registrati con un codice invito.');
    if (!user.is_active) throw new Error('Questo account è stato disattivato dal titolare.');
    localStorage.setItem(this.SESSION_KEY, user.id);
    user.weekly_unavail = user.weekly_unavail || {};
    return user;
  }

  async registerWithInvite(code, email, password) {
    if (!password || password.length < 6) throw new Error('La password deve avere almeno 6 caratteri.');
    const db = this._load();
    const inv = db.invites.find((i) => i.code.toUpperCase() === code.trim().toUpperCase() && !i.used);
    if (!inv) throw new Error('Codice invito non valido o già utilizzato.');
    if (db.profiles.some((p) => p.email.toLowerCase() === email.trim().toLowerCase())) {
      throw new Error('Questa email è già registrata.');
    }
    const newProfile = {
      id: 'u-' + Date.now(),
      full_name: inv.full_name,
      email: email.trim().toLowerCase(),
      role: 'employee',
      department: inv.department,
      hourly_rate: Number(inv.hourly_rate),
      is_active: true
    };
    db.profiles.push(newProfile);
    inv.used = true;
    inv.used_by = newProfile.id;
    this._save(db);
    localStorage.setItem(this.SESSION_KEY, newProfile.id);
    return newProfile;
  }

  async logout() {
    localStorage.removeItem(this.SESSION_KEY);
  }

  async logoutAll() {
    localStorage.removeItem(this.SESSION_KEY);
  }

  async resetPassword(email) {
    if (!email || !email.includes('@')) throw new Error('Inserisci un indirizzo email valido.');
    return 'In Modalità Demo la password è sempre "demo123". Con Supabase verrà inviata una vera email di reset!';
  }

  onPasswordRecovery() {
    // Non necessario in demo
  }

  async updatePassword(newPassword) {
    if (!newPassword || newPassword.length < 6) throw new Error('La password deve avere almeno 6 caratteri.');
    const db = this._load();
    const uid = localStorage.getItem(this.SESSION_KEY);
    if (uid) {
      db.demo_passwords = db.demo_passwords || {};
      db.demo_passwords[uid] = newPassword;
      this._save(db);
    }
  }

  async verifyCurrentPassword(email, currentPassword) {
    if (!currentPassword) throw new Error('Inserisci la tua password attuale.');
    const db = this._load();
    const user = (db.profiles || []).find((p) => p.email.toLowerCase() === String(email || '').trim().toLowerCase());
    const expected = (user && db.demo_passwords?.[user.id]) || 'demo123';
    if (currentPassword !== expected) {
      throw new Error('La password attuale non è corretta.');
    }
  }

  async updateEmail(newEmail) {
    const clean = String(newEmail || '').trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      throw new Error('Inserisci un indirizzo email valido.');
    }
    const db = this._load();
    const uid = localStorage.getItem(this.SESSION_KEY);
    const me = (db.profiles || []).find((p) => p.id === uid);
    if (!me) throw new Error('Sessione non valida.');
    if (db.profiles.some((p) => p.id !== uid && p.email.toLowerCase() === clean)) {
      throw new Error('Questa email è già in uso da un altro account.');
    }
    me.email = clean;
    this._save(db);
    return 'Email aggiornata (in Modalità Demo è attiva subito; con Supabase arriverà un link di conferma).';
  }

  async logAuditEvent(action, details = '') {
    const db = this._load();
    const uid = localStorage.getItem(this.SESSION_KEY);
    const me = (db.profiles || []).find((p) => p.id === uid);
    db.audit_logs = db.audit_logs || [];
    db.audit_logs.unshift({
      id: 'aud-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
      actor_id: uid || null,
      actor_name: me?.full_name || 'Utente',
      action: String(action || '').slice(0, 80),
      details: String(details || '').slice(0, 240),
      created_at: new Date().toISOString()
    });
    if (db.audit_logs.length > 60) db.audit_logs.length = 60;
    this._save(db);
  }

  async getAuditLogs(limit = 30) {
    const db = this._load();
    return (db.audit_logs || []).slice(0, limit);
  }

  async getLastUserShift(userId) {
    const db = this._load();
    const list = db.shifts
      .filter((s) => s.user_id === userId)
      .sort((a, b) => b.work_date.localeCompare(a.work_date));
    return list[0] || null;
  }

  async getUserShiftsRange(userId, startISO, endISO) {
    const db = this._load();
    return db.shifts
      .filter((s) => s.user_id === userId && s.work_date >= startISO && s.work_date <= endISO)
      .sort((a, b) => b.work_date.localeCompare(a.work_date));
  }

  async getUserShifts(userId, year, monthIndex) {
    const db = this._load();
    const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
    return db.shifts
      .filter((s) => s.user_id === userId && s.work_date >= start && s.work_date <= end)
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  async getUserYearShifts(userId, year) {
    const db = this._load();
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    return db.shifts
      .filter((s) => s.user_id === userId && s.work_date >= start && s.work_date <= end)
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  async getUserYearPayments(userId, year) {
    const db = this._load();
    const prefix = `${year}-`;
    return (db.payments || []).filter((p) => p.user_id === userId && p.year_month.startsWith(prefix));
  }

  async upsertShift({ userId, workDate, lunchStart, lunchEnd, dinnerStart, dinnerEnd, notes, isAdminOverride, rateOverride }) {
    const validationErr = window.TimeUtils.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd, workDate, isAdminOverride });
    if (validationErr) throw new Error(validationErr);

    const db = this._load();
    if (!isAdminOverride && !window.TimeUtils.isEditableByEmployee(workDate)) {
      throw new Error('Turno non modificabile (oltre 31 giorni).');
    }
    if (!isAdminOverride) {
      const ym = workDate.slice(0, 7);
      const isPaid = (db.payments || []).some((p) => p.user_id === userId && p.year_month === ym && p.is_paid);
      if (isPaid) {
        throw new Error('Questo mese è già stato segnato come PAGATO dal Capo e non è più modificabile.');
      }
    }
    const profile = db.profiles.find((p) => p.id === userId);
    if (!profile) throw new Error('Dipendente non trovato.');

    const existing = db.shifts.find((s) => s.user_id === userId && s.work_date === workDate);
    const totalHours = window.TimeUtils.calcShiftTotalHours({
      lunch_start: lunchStart,
      lunch_end: lunchEnd,
      dinner_start: dinnerStart,
      dinner_end: dinnerEnd
    });

    const nowIso = new Date().toISOString();
    let isExtra = false;
    let isLateEdit = false;
    let status = 'approved';
    if (!isAdminOverride) {
      const sc = (db.scheduled_shifts || []).find(
        (x) => x.user_id === userId && x.work_date === workDate && x.is_published !== false && (x.lunch || x.dinner)
      );
      const lunchCovered = !lunchStart || Boolean(sc?.lunch);
      const dinnerCovered = !dinnerStart || Boolean(sc?.dinner);
      isExtra = !sc || !lunchCovered || !dinnerCovered;
      isLateEdit = window.TimeUtils.isLateEdit(workDate);
      if (isExtra || isLateEdit) {
        status = 'pending_approval';
      }
    }

    if (existing) {
      existing.lunch_start = lunchStart || null;
      existing.lunch_end = lunchEnd || null;
      existing.dinner_start = dinnerStart || null;
      existing.dinner_end = dinnerEnd || null;
      existing.total_hours = totalHours;
      existing.notes = notes || '';
      existing.updated_at = nowIso;
      existing.updated_by_admin = Boolean(isAdminOverride);
      if (isAdminOverride && rateOverride !== undefined && rateOverride !== null && rateOverride !== '') {
        existing.hourly_rate_snapshot = Math.max(0, Number(rateOverride));
      }
      if (!isAdminOverride) {
        existing.is_extra = isExtra;
        existing.is_late_edit = isLateEdit;
        existing.status = status;
      } else {
        existing.status = 'approved';
      }
    } else {
      const snapRate = (isAdminOverride && rateOverride !== undefined && rateOverride !== null && rateOverride !== '')
        ? Math.max(0, Number(rateOverride))
        : Number(profile.hourly_rate || 0);
      db.shifts.push({
        id: 's-' + Date.now(),
        user_id: userId,
        work_date: workDate,
        lunch_start: lunchStart || null,
        lunch_end: lunchEnd || null,
        dinner_start: dinnerStart || null,
        dinner_end: dinnerEnd || null,
        total_hours: totalHours,
        hourly_rate_snapshot: snapRate,
        notes: notes || '',
        is_extra: isExtra,
        is_late_edit: isLateEdit,
        status,
        updated_at: nowIso,
        updated_by_admin: Boolean(isAdminOverride)
      });
    }
    this._save(db);
    return { isExtra, isLateEdit, status };
  }

  async deleteShift({ userId, workDate, isAdminOverride }) {
    const db = this._load();
    if (!isAdminOverride && window.TimeUtils.daysSince(workDate) > 5) {
      throw new Error('Puoi eliminare un turno solo entro 5 giorni: chiedi al Capo.');
    }
    if (!isAdminOverride) {
      const ym = workDate.slice(0, 7);
      const isPaid = (db.payments || []).some((p) => p.user_id === userId && p.year_month === ym && p.is_paid);
      if (isPaid) {
        throw new Error('Mese già pagato: non puoi eliminare turni.');
      }
    }
    db.shifts = db.shifts.filter((s) => !(s.user_id === userId && s.work_date === workDate));
    this._save(db);
  }

  async getAllEmployees() {
    const db = this._load();
    return db.profiles.filter((p) => p.role !== 'admin').sort((a, b) => a.full_name.localeCompare(b.full_name));
  }

  async getSchedulableEmployees() {
    const db = this._load();
    return db.profiles
      .filter((p) => p.role !== 'admin' && p.is_active)
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .map(({ id, full_name, department, is_active, weekly_unavail }) => ({
        id,
        full_name,
        department,
        is_active,
        weekly_unavail: weekly_unavail || {}
      }));
  }

  async getMonthShiftsAll(year, monthIndex) {
    const db = this._load();
    const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
    return db.shifts.filter((s) => s.work_date >= start && s.work_date <= end);
  }

  async getYearShiftsAll(year) {
    const db = this._load();
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    return db.shifts.filter((s) => s.work_date >= start && s.work_date <= end);
  }

  async createInvite({ fullName, department, hourlyRate }) {
    const db = this._load();
    const rand = Math.floor(1000 + Math.random() * 9000);
    const code = `VIK-${rand}`;
    const inv = {
      code,
      full_name: fullName.trim(),
      department,
      hourly_rate: Number(hourlyRate),
      used: false,
      created_at: new Date().toISOString()
    };
    db.invites.unshift(inv);
    this._save(db);
    return inv;
  }

  async getPendingInvites() {
    const db = this._load();
    return db.invites.filter((i) => !i.used);
  }

  async deleteInvite(code) {
    const db = this._load();
    db.invites = db.invites.filter((i) => i.code !== code);
    this._save(db);
  }

  async updateEmployee(userId, { fullName, department, hourlyRate, isSuper }) {
    const db = this._load();
    const emp = db.profiles.find((p) => p.id === userId);
    if (!emp) throw new Error('Dipendente non trovato');
    emp.full_name = fullName.trim();
    emp.department = department;
    emp.hourly_rate = Number(hourlyRate);
    if (typeof isSuper === 'boolean' && emp.role !== 'admin') {
      emp.role = isSuper ? 'super' : 'employee';
    }
    this._save(db);
  }

  async setEmployeeActive(userId, isActive) {
    const db = this._load();
    const emp = db.profiles.find((p) => p.id === userId);
    if (!emp) throw new Error('Dipendente non trovato');
    emp.is_active = Boolean(isActive);
    // Se disattivato ("Ex dipendente"), rimuove eventuali turni futuri fantasma lasciando intatto lo storico
    if (!emp.is_active) {
      const todayISO = window.TimeUtils.todayISO();
      db.scheduled_shifts = (db.scheduled_shifts || []).filter(
        (sc) => !(sc.user_id === userId && sc.work_date >= todayISO)
      );
    }
    this._save(db);
  }

  async getMonthPayments(year, monthIndex) {
    const db = this._load();
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
    return (db.payments || []).filter((p) => p.year_month === ym);
  }

  async getYearPaymentsAll(year) {
    const db = this._load();
    const prefix = `${year}-`;
    return (db.payments || []).filter((p) => p.year_month.startsWith(prefix));
  }

  async getUserMonthPayment(userId, year, monthIndex) {
    const list = await this.getMonthPayments(year, monthIndex);
    return list.find((p) => p.user_id === userId) || null;
  }

  async upsertMonthPayment({ userId, year, monthIndex, isPaid, advanceEur, bonusEur, paymentNotes }) {
    const db = this._load();
    db.payments = db.payments || [];
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);

    // Blocco: non si può saldare il mese se il dipendente ha ancora turni pianificati senza ore o in attesa di approvazione
    if (Boolean(isPaid)) {
      const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
      const userShifts = (db.shifts || []).filter((s) => s.user_id === userId && s.work_date >= start && s.work_date <= end);
      const pendingCnt = userShifts.filter((s) => s.status === 'pending_approval').length;
      if (pendingCnt > 0) {
        throw new Error(`Impossibile saldare il mese: ci sono ${pendingCnt} turni ancora in attesa di approvazione.`);
      }
      const shiftByDate = new Map(userShifts.filter((s) => s.status !== 'rejected').map((s) => [s.work_date, s]));
      const schedList = (db.scheduled_shifts || []).filter(
        (sc) => sc.user_id === userId && sc.work_date >= start && sc.work_date <= end && sc.is_published !== false && (sc.lunch || sc.dinner)
      );
      const missingDays = schedList.filter((sc) => {
        const sh = shiftByDate.get(sc.work_date);
        const missL = sc.lunch && !(sh && sh.lunch_start && sh.lunch_end);
        const missD = sc.dinner && !(sh && sh.dinner_start && sh.dinner_end);
        return missL || missD;
      });
      if (missingDays.length > 0) {
        throw new Error(`Impossibile saldare il mese: mancano ancora le ore di ${missingDays.length} ${missingDays.length === 1 ? 'turno assegnato' : 'turni assegnati'}.`);
      }
    }

    let p = db.payments.find((x) => x.user_id === userId && x.year_month === ym);
    const nowIso = new Date().toISOString();
    if (!p) {
      p = { user_id: userId, year_month: ym };
      db.payments.push(p);
    }
    p.is_paid = Boolean(isPaid);
    p.paid_at = p.is_paid ? (p.paid_at || nowIso) : null;
    p.advance_eur = Math.max(0, Number(advanceEur || 0));
    p.bonus_eur = Math.max(0, Number(bonusEur || 0));
    p.payment_notes = (paymentNotes || '').trim();
    p.updated_at = nowIso;
    this._save(db);
    return p;
  }

  // --- Pianificazione Turni Settimanali & Straordinari (Demo) ---
  async getUserScheduledRange(userId, startISO, endISO) {
    const db = this._load();
    return (db.scheduled_shifts || []).filter(
      (sc) => sc.user_id === userId && sc.work_date >= startISO && sc.work_date <= endISO && sc.is_published !== false && (sc.lunch || sc.dinner)
    );
  }

  async getAllScheduledRange(startISO, endISO) {
    const db = this._load();
    return (db.scheduled_shifts || [])
      .filter((sc) => sc.work_date >= startISO && sc.work_date <= endISO)
      .map((sc) => {
        const isDraft = Boolean(sc.has_draft || sc.is_published === false);
        return {
          ...sc,
          is_draft: isDraft,
          eff_lunch: sc.has_draft ? Boolean(sc.draft_lunch) : Boolean(sc.lunch),
          eff_lunch_start: sc.has_draft ? sc.draft_lunch_start : sc.lunch_start,
          eff_dinner: sc.has_draft ? Boolean(sc.draft_dinner) : Boolean(sc.dinner),
          eff_dinner_start: sc.has_draft ? sc.draft_dinner_start : sc.dinner_start
        };
      });
  }

  async setScheduledShift({ userId, workDate, lunch, lunchStart, dinner, dinnerStart }) {
    const db = this._load();
    const currentUid = localStorage.getItem(this.SESSION_KEY);
    const currentUser = db.profiles.find((p) => p.id === currentUid);
    if (currentUser?.role !== 'admin' && userId === currentUid && workDate < window.TimeUtils.todayISO()) {
      throw new Error('Non puoi modificare i tuoi turni passati: può farlo solo il Capo.');
    }
    db.scheduled_shifts = db.scheduled_shifts || [];
    const idx = db.scheduled_shifts.findIndex((sc) => sc.user_id === userId && sc.work_date === workDate);
    const dLunch = Boolean(lunch);
    const dDinner = Boolean(dinner);
    const dLunchStart = dLunch ? (lunchStart || '10:00') : null;
    const dDinnerStart = dDinner ? (dinnerStart || '18:30') : null;

    if (idx >= 0) {
      const row = db.scheduled_shifts[idx];
      if (!row.is_published && !dLunch && !dDinner) {
        // Era solo una bozza mai pubblicata: possiamo rimuoverla subito
        db.scheduled_shifts.splice(idx, 1);
      } else {
        // Mantiene intatti i campi live pubblicati e salva la modifica solo in BOZZA!
        row.has_draft = true;
        row.draft_lunch = dLunch;
        row.draft_lunch_start = dLunchStart;
        row.draft_dinner = dDinner;
        row.draft_dinner_start = dDinnerStart;
      }
    } else if (dLunch || dDinner) {
      db.scheduled_shifts.push({
        id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        user_id: userId,
        work_date: workDate,
        lunch: false,
        lunch_start: null,
        dinner: false,
        dinner_start: null,
        is_published: false,
        has_draft: true,
        draft_lunch: dLunch,
        draft_lunch_start: dLunchStart,
        draft_dinner: dDinner,
        draft_dinner_start: dDinnerStart
      });
    }
    this._save(db);
  }

  async publishWeekSchedule(startISO, endISO) {
    const db = this._load();
    const nextList = [];
    for (const sc of (db.scheduled_shifts || [])) {
      if (sc.work_date >= startISO && sc.work_date <= endISO) {
        if (sc.has_draft || !sc.is_published) {
          sc.lunch = Boolean(sc.has_draft ? sc.draft_lunch : sc.lunch);
          sc.lunch_start = sc.lunch ? (sc.has_draft ? sc.draft_lunch_start : sc.lunch_start) : null;
          sc.dinner = Boolean(sc.has_draft ? sc.draft_dinner : sc.dinner);
          sc.dinner_start = sc.dinner ? (sc.has_draft ? sc.draft_dinner_start : sc.dinner_start) : null;
          sc.is_published = true;
          sc.has_draft = false;
        }
        if (sc.lunch || sc.dinner) {
          nextList.push(sc);
        }
      } else {
        nextList.push(sc);
      }
    }
    db.scheduled_shifts = nextList;
    this._save(db);
  }

  async discardWeekDraft(startISO, endISO) {
    const db = this._load();
    const nextList = [];
    for (const sc of (db.scheduled_shifts || [])) {
      if (sc.work_date >= startISO && sc.work_date <= endISO) {
        if (!sc.is_published) continue; // elimina bozze mai pubblicate
        sc.has_draft = false;
        sc.draft_lunch = Boolean(sc.lunch);
        sc.draft_lunch_start = sc.lunch_start;
        sc.draft_dinner = Boolean(sc.dinner);
        sc.draft_dinner_start = sc.dinner_start;
      }
      nextList.push(sc);
    }
    db.scheduled_shifts = nextList;
    this._save(db);
  }

  async copyWeekSchedule(fromDays, toDays, deptFilter = 'all') {
    const db = this._load();
    db.scheduled_shifts = db.scheduled_shifts || [];
    const currentUid = localStorage.getItem(this.SESSION_KEY);
    const currentUser = db.profiles.find((p) => p.id === currentUid);
    const isSuper = currentUser?.role === 'super';
    const todayISO = window.TimeUtils.todayISO();

    const fromSet = new Map();
    fromDays.forEach((d, idx) => fromSet.set(d, idx));

    const empDeptMap = new Map(db.profiles.map((p) => [p.id, p.department]));
    const sourceItems = (await this.getAllScheduledRange(fromDays[0], fromDays[6])).filter((sc) => {
      if (!fromSet.has(sc.work_date) || (!sc.eff_lunch && !sc.eff_dinner)) return false;
      if (deptFilter === 'cucina') return empDeptMap.get(sc.user_id) === 'cucina';
      if (deptFilter === 'sala') return empDeptMap.get(sc.user_id) !== 'cucina';
      return true;
    });

    let copied = 0;
    for (const item of sourceItems) {
      const dayIdx = fromSet.get(item.work_date);
      const targetDate = toDays[dayIdx];
      // Un Super non può modificare i propri turni passati: salta senza andare in errore
      if (isSuper && item.user_id === currentUid && targetDate < todayISO) continue;
      await this.setScheduledShift({
        userId: item.user_id,
        workDate: targetDate,
        lunch: item.eff_lunch,
        lunchStart: item.eff_lunch_start,
        dinner: item.eff_dinner,
        dinnerStart: item.eff_dinner_start
      });
      copied++;
    }
    return copied;
  }

  async getCoworkersRange(startISO, endISO) {
    const db = this._load();
    const empMap = new Map(db.profiles.filter((p) => p.is_active).map((p) => [p.id, p]));
    return (db.scheduled_shifts || [])
      .filter((sc) => sc.work_date >= startISO && sc.work_date <= endISO && sc.is_published !== false && (sc.lunch || sc.dinner) && empMap.has(sc.user_id))
      .map((sc) => {
        const emp = empMap.get(sc.user_id);
        return {
          work_date: sc.work_date,
          user_id: sc.user_id,
          full_name: emp.full_name,
          department: emp.department,
          lunch: sc.lunch,
          dinner: sc.dinner
        };
      });
  }

  async getPendingExtraShifts() {
    const db = this._load();
    const currentUid = localStorage.getItem(this.SESSION_KEY);
    const currentUser = db.profiles.find((p) => p.id === currentUid);
    const isAdmin = currentUser?.role === 'admin';
    const empMap = new Map(db.profiles.map((p) => [p.id, p]));
    return db.shifts
      .filter((s) => s.status === 'pending_approval' && (isAdmin || s.user_id !== currentUid))
      .sort((a, b) => b.work_date.localeCompare(a.work_date))
      .map((s) => ({ ...s, employee: empMap.get(s.user_id) || null }));
  }

  async reviewExtraShift(shiftId, approve) {
    const db = this._load();
    const currentUid = localStorage.getItem(this.SESSION_KEY);
    const currentUser = db.profiles.find((p) => p.id === currentUid);
    const s = db.shifts.find((x) => x.id === shiftId);
    if (!s) throw new Error('Turno non trovato');
    if (currentUser?.role !== 'admin' && s.user_id === currentUid) {
      throw new Error('Non puoi approvare un tuo turno: deve confermarlo il Capo.');
    }
    s.status = approve ? 'approved' : 'rejected';
    s.updated_at = new Date().toISOString();
    s.updated_by_admin = true;
    this._save(db);
  }

  async getNoticesRange(startISO, endISO) {
    const db = this._load();
    return (db.day_notices || []).filter((n) => n.work_date >= startISO && n.work_date <= endISO && n.message);
  }

  async setDayNotice(workDate, message) {
    const db = this._load();
    db.day_notices = db.day_notices || [];
    const text = (message || '').trim();
    const idx = db.day_notices.findIndex((n) => n.work_date === workDate);
    if (!text) {
      if (idx >= 0) db.day_notices.splice(idx, 1);
    } else if (idx >= 0) {
      db.day_notices[idx].message = text;
    } else {
      db.day_notices.push({ work_date: workDate, message: text });
    }
    this._save(db);
  }

  // --- Indisponibilità dipendenti (Demo) ---
  async getUserUnavailRange(userId, startISO, endISO) {
    const db = this._load();
    return (db.unavailabilities || []).filter(
      (u) => u.user_id === userId && u.work_date >= startISO && u.work_date <= endISO && (u.lunch || u.dinner)
    );
  }

  async getAllUnavailRange(startISO, endISO) {
    const db = this._load();
    return (db.unavailabilities || []).filter(
      (u) => u.work_date >= startISO && u.work_date <= endISO && (u.lunch || u.dinner)
    );
  }

  async setUnavailability({ userId, workDate, lunch, dinner, reason }) {
    if (workDate < window.TimeUtils.todayISO()) {
      throw new Error('Puoi segnalare indisponibilità solo da oggi in poi.');
    }
    const db = this._load();
    if (lunch || dinner) {
      const sc = (db.scheduled_shifts || []).find(
        (x) => x.user_id === userId && x.work_date === workDate && x.is_published !== false
      );
      if (lunch && sc?.lunch) {
        throw new Error('Sei già in turno a Pranzo in questa giornata: usa "Proponi scambio turno".');
      }
      if (dinner && sc?.dinner) {
        throw new Error('Sei già in turno a Cena in questa giornata: usa "Proponi scambio turno".');
      }
    }
    db.unavailabilities = db.unavailabilities || [];
    const idx = db.unavailabilities.findIndex((u) => u.user_id === userId && u.work_date === workDate);
    if (!lunch && !dinner) {
      if (idx >= 0) db.unavailabilities.splice(idx, 1);
    } else if (idx >= 0) {
      db.unavailabilities[idx].lunch = Boolean(lunch);
      db.unavailabilities[idx].dinner = Boolean(dinner);
      db.unavailabilities[idx].reason = (reason || '').trim();
    } else {
      db.unavailabilities.push({
        id: 'unav-' + Date.now(),
        user_id: userId,
        work_date: workDate,
        lunch: Boolean(lunch),
        dinner: Boolean(dinner),
        reason: (reason || '').trim()
      });
    }
    this._save(db);
  }

  async setMyWeeklyUnavail(userId, weeklyUnavail) {
    const db = this._load();
    const me = (db.profiles || []).find((p) => p.id === userId);
    if (!me) throw new Error('Profilo non trovato.');
    me.weekly_unavail = weeklyUnavail || {};
    this._save(db);
    return me.weekly_unavail;
  }

  // --- Scambio turni tra colleghi (Demo: automatico all'accettazione + avviso al Capo) ---
  async getSameDeptColleagues(userId, workDate = null) {
    const db = this._load();
    const me = (db.profiles || []).find((u) => u.id === userId);
    if (!me) return [];
    const sched = db.scheduled_shifts || [];
    return (db.profiles || [])
      .filter((u) => u.is_active && u.role !== 'admin' && u.department === me.department && u.id !== userId)
      .map((u) => {
        const sc = workDate
          ? sched.find((x) => x.user_id === u.id && x.work_date === workDate && x.is_published !== false)
          : null;
        return {
          id: u.id,
          full_name: u.full_name,
          department: u.department,
          busy_lunch: Boolean(sc?.lunch),
          busy_dinner: Boolean(sc?.dinner)
        };
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'it'));
  }

  async getMyShiftSwaps(userId) {
    const db = this._load();
    const swaps = db.shift_swaps || [];
    const byId = new Map((db.profiles || []).map((u) => [u.id, u]));
    return swaps
      .filter((s) => s.requester_id === userId || s.target_id === userId)
      .map((s) => ({
        ...s,
        requester_name: byId.get(s.requester_id)?.full_name || 'Collega',
        target_name: byId.get(s.target_id)?.full_name || 'Collega',
        department: byId.get(s.requester_id)?.department || 'sala'
      }))
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  async getUnseenApprovedSwaps() {
    const db = this._load();
    const swaps = db.shift_swaps || [];
    const byId = new Map((db.profiles || []).map((u) => [u.id, u]));
    return swaps
      .filter((s) => s.status === 'approved' && !s.admin_seen)
      .map((s) => ({
        ...s,
        requester_name: byId.get(s.requester_id)?.full_name || 'Collega',
        target_name: byId.get(s.target_id)?.full_name || 'Collega',
        department: byId.get(s.requester_id)?.department || 'sala'
      }))
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  async dismissApprovedSwap(swapId) {
    const db = this._load();
    const s = (db.shift_swaps || []).find((x) => x.id === swapId);
    if (s) {
      s.admin_seen = true;
      this._save(db);
    }
  }

  async getColleagueSwappableShifts(userId, targetId) {
    const db = this._load();
    const me = (db.profiles || []).find((u) => u.id === userId && u.is_active);
    const tgt = (db.profiles || []).find((u) => u.id === targetId && u.is_active && u.role !== 'admin');
    if (!me || !tgt || me.department !== tgt.department || userId === targetId) return [];

    const todayISO = window.TimeUtils.todayISO();
    const maxDate = new Date();
    maxDate.setDate(maxDate.getDate() + 21);
    const endISO = window.TimeUtils.toDateISO(maxDate);

    const shifts = db.shifts || [];
    const sched = db.scheduled_shifts || [];
    const mySchedByDate = new Map(
      sched
        .filter((sc) => sc.user_id === userId && sc.is_published !== false)
        .map((sc) => [sc.work_date, sc])
    );

    return sched
      .filter((sc) =>
        sc.user_id === targetId
        && sc.is_published !== false
        && (sc.lunch || sc.dinner)
        && sc.work_date >= todayISO
        && sc.work_date <= endISO
        && !shifts.some((sh) => sh.work_date === sc.work_date && (sh.user_id === userId || sh.user_id === targetId))
      )
      .sort((a, b) => a.work_date.localeCompare(b.work_date))
      .map((sc) => {
        const mySc = mySchedByDate.get(sc.work_date);
        return {
          work_date: sc.work_date,
          lunch: Boolean(sc.lunch),
          lunch_start: sc.lunch_start || null,
          dinner: Boolean(sc.dinner),
          dinner_start: sc.dinner_start || null,
          my_lunch: Boolean(mySc?.lunch),
          my_dinner: Boolean(mySc?.dinner)
        };
      });
  }

  async createShiftSwap({ requesterId, targetId, workDate, slot, note, counterWorkDate = null, counterSlot = null }) {
    if (!targetId || targetId === requesterId) throw new Error('Seleziona un collega valido.');
    const todayISO = window.TimeUtils.todayISO();
    if (workDate < todayISO) throw new Error('Puoi proporre uno scambio solo per turni di oggi o futuri.');
    if ((counterWorkDate && !counterSlot) || (!counterWorkDate && counterSlot)) {
      throw new Error('Specifica sia data che turno di scambio del collega.');
    }
    if (counterWorkDate && counterWorkDate < todayISO) {
      throw new Error('Il turno di scambio del collega deve essere di oggi o futuro.');
    }

    const db = this._load();
    db.shift_swaps = db.shift_swaps || [];
    const hasHours1 = (db.shifts || []).some((sh) => sh.work_date === workDate && (sh.user_id === requesterId || sh.user_id === targetId));
    if (hasHours1) throw new Error('Non puoi scambiare un turno con ore già registrate.');
    if (counterWorkDate) {
      const hasHours2 = (db.shifts || []).some((sh) => sh.work_date === counterWorkDate && (sh.user_id === requesterId || sh.user_id === targetId));
      if (hasHours2) throw new Error('Ci sono già ore registrate nel giorno di scambio scelto.');
    }

    const reqUser = (db.profiles || []).find((u) => u.id === requesterId && u.is_active);
    const tgtUser = (db.profiles || []).find((u) => u.id === targetId && u.is_active && u.role !== 'admin');
    if (!reqUser || !tgtUser || reqUser.department !== tgtUser.department) {
      throw new Error('Puoi scambiare turni solo con colleghi attivi dello stesso reparto.');
    }

    const rs = db.restaurant_settings || {};
    const defL = reqUser.department === 'sala' ? (rs.sala_lunch_start || '12:00') : (rs.default_lunch_start || '10:00');
    const defD = reqUser.department === 'sala' ? (rs.sala_dinner_start || '19:00') : (rs.default_dinner_start || '18:30');
    const fmtLabel = (scObj, sl) => {
      const l = window.TimeUtils.formatTimeShort(scObj?.lunch_start) || defL;
      const d = window.TimeUtils.formatTimeShort(scObj?.dinner_start) || defD;
      return sl === 'both' ? `${l} + ${d}` : sl === 'lunch' ? l : d;
    };

    const moveLunch = slot === 'lunch' || slot === 'both';
    const moveDinner = slot === 'dinner' || slot === 'both';
    const cMoveLunch = counterSlot === 'lunch' || counterSlot === 'both';
    const cMoveDinner = counterSlot === 'dinner' || counterSlot === 'both';
    const sched = db.scheduled_shifts || [];

    const reqSc = sched.find((sc) => sc.user_id === requesterId && sc.work_date === workDate && sc.is_published !== false);
    if (!reqSc || (moveLunch && !reqSc.lunch) || (moveDinner && !reqSc.dinner)) {
      throw new Error('Non risulti in turno nello slot selezionato.');
    }
    const tgtSc = sched.find((sc) => sc.user_id === targetId && sc.work_date === workDate && sc.is_published !== false);
    if (moveLunch && tgtSc?.lunch && !(counterWorkDate === workDate && cMoveLunch)) {
      throw new Error('Questo collega è già in turno a Pranzo in quella giornata.');
    }
    if (moveDinner && tgtSc?.dinner && !(counterWorkDate === workDate && cMoveDinner)) {
      throw new Error('Questo collega è già in turno a Cena in quella giornata.');
    }

    let counterTimeLabel = '';
    if (counterWorkDate && counterSlot) {
      const tgtCounterSc = sched.find((sc) => sc.user_id === targetId && sc.work_date === counterWorkDate && sc.is_published !== false);
      if (!tgtCounterSc || (cMoveLunch && !tgtCounterSc.lunch) || (cMoveDinner && !tgtCounterSc.dinner)) {
        throw new Error('Il collega non risulta in turno nella data di scambio selezionata.');
      }
      if (counterWorkDate !== workDate) {
        const reqCounterSc = sched.find((sc) => sc.user_id === requesterId && sc.work_date === counterWorkDate && sc.is_published !== false);
        if (cMoveLunch && reqCounterSc?.lunch) throw new Error('Sei già in turno a Pranzo nella giornata del collega.');
        if (cMoveDinner && reqCounterSc?.dinner) throw new Error('Sei già in turno a Cena nella giornata del collega.');
      }
      counterTimeLabel = fmtLabel(tgtCounterSc, counterSlot);
    }

    const dup = db.shift_swaps.find((s) =>
      s.requester_id === requesterId && s.work_date === workDate && s.status === 'pending_colleague'
    );
    if (dup) throw new Error('Hai già una proposta di scambio in attesa per questo giorno.');

    const item = {
      id: 'swap-' + Date.now(),
      work_date: workDate,
      slot,
      counter_work_date: counterWorkDate || null,
      counter_slot: counterSlot || null,
      req_time_label: fmtLabel(reqSc, slot),
      counter_time_label: counterTimeLabel,
      requester_id: requesterId,
      target_id: targetId,
      status: 'pending_colleague',
      admin_seen: false,
      note: (note || '').trim(),
      created_at: new Date().toISOString()
    };
    db.shift_swaps.push(item);
    this._save(db);
    return item;
  }

  async respondShiftSwap(swapId, action) {
    // action: 'accept' | 'reject' | 'cancel'
    const db = this._load();
    db.shift_swaps = db.shift_swaps || [];
    const s = db.shift_swaps.find((x) => x.id === swapId);
    if (!s || s.status !== 'pending_colleague') throw new Error('Richiesta non più in attesa.');

    if (action === 'cancel') {
      s.status = 'cancelled';
      this._save(db);
      return;
    }
    if (action === 'reject') {
      s.status = 'rejected';
      this._save(db);
      return;
    }

    const todayISO = window.TimeUtils.todayISO();
    if (s.work_date < todayISO || (s.counter_work_date && s.counter_work_date < todayISO)) {
      throw new Error('Non è possibile accettare uno scambio per un giorno già passato.');
    }
    const datesToCheck = s.counter_work_date ? [s.work_date, s.counter_work_date] : [s.work_date];
    const hasLoggedHours = (db.shifts || []).some((sh) =>
      datesToCheck.includes(sh.work_date) && (sh.user_id === s.requester_id || sh.user_id === s.target_id)
    );
    if (hasLoggedHours) {
      throw new Error('Non è possibile scambiare un turno con ore già registrate.');
    }

    const reqUser = (db.profiles || []).find((u) => u.id === s.requester_id && u.is_active);
    const tgtUser = (db.profiles || []).find((u) => u.id === s.target_id && u.is_active);
    if (!reqUser || !tgtUser || reqUser.department !== tgtUser.department) {
      throw new Error('Scambio non più valido (profilo disattivato o reparto diverso).');
    }

    const moveLunch = s.slot === 'lunch' || s.slot === 'both';
    const moveDinner = s.slot === 'dinner' || s.slot === 'both';
    const cMoveLunch = s.counter_slot === 'lunch' || s.counter_slot === 'both';
    const cMoveDinner = s.counter_slot === 'dinner' || s.counter_slot === 'both';
    db.scheduled_shifts = db.scheduled_shifts || [];

    const reqIdx = db.scheduled_shifts.findIndex((sc) =>
      sc.user_id === s.requester_id && sc.work_date === s.work_date && sc.is_published !== false
    );
    const reqSc = reqIdx >= 0 ? db.scheduled_shifts[reqIdx] : null;
    if (!reqSc || (moveLunch && !reqSc.lunch) || (moveDinner && !reqSc.dinner)) {
      throw new Error('Il turno non è più assegnato al collega (calendario modificato).');
    }

    const syncRow = (row, nextL, nextLS, nextD, nextDS) => {
      row.lunch = nextL;
      row.lunch_start = nextL ? nextLS : null;
      row.dinner = nextD;
      row.dinner_start = nextD ? nextDS : null;
      row.is_published = nextL || nextD;
      if (row.has_draft) {
        row.draft_lunch = nextL;
        row.draft_lunch_start = nextL ? nextLS : null;
        row.draft_dinner = nextD;
        row.draft_dinner_start = nextD ? nextDS : null;
      }
    };

    const transferOneLeg = (fromUid, toUid, dateISO, mvL, mvD) => {
      const fIdx = db.scheduled_shifts.findIndex((sc) => sc.user_id === fromUid && sc.work_date === dateISO && sc.is_published !== false);
      const fSc = db.scheduled_shifts[fIdx];
      const tIdx = db.scheduled_shifts.findIndex((sc) => sc.user_id === toUid && sc.work_date === dateISO);
      const tSc = tIdx >= 0 ? db.scheduled_shifts[tIdx] : null;

      const origLS = fSc.lunch_start || null;
      const origDS = fSc.dinner_start || null;

      // Rimuove dal cedente (aggiornando sia pubblicato che eventuale bozza)
      const fNextL = Boolean(fSc.lunch) && !mvL;
      const fNextD = Boolean(fSc.dinner) && !mvD;
      const fNextLS = fNextL ? fSc.lunch_start : null;
      const fNextDS = fNextD ? fSc.dinner_start : null;
      if (!fNextL && !fNextD && !fSc.has_draft) {
        db.scheduled_shifts.splice(fIdx, 1);
      } else {
        fSc.lunch = fNextL;
        fSc.lunch_start = fNextLS;
        fSc.dinner = fNextD;
        fSc.dinner_start = fNextDS;
        fSc.is_published = fNextL || fNextD;
        if (fSc.has_draft) {
          if (mvL) { fSc.draft_lunch = false; fSc.draft_lunch_start = null; }
          if (mvD) { fSc.draft_dinner = false; fSc.draft_dinner_start = null; }
        }
      }

      // Aggiunge al ricevente CON L'ORARIO ESATTO DEL TURNO CEDUTO (aggiornando anche eventuale bozza)
      if (tSc) {
        tSc.lunch = Boolean(tSc.lunch) || mvL;
        if (mvL) tSc.lunch_start = origLS;
        tSc.dinner = Boolean(tSc.dinner) || mvD;
        if (mvD) tSc.dinner_start = origDS;
        tSc.is_published = true;
        if (tSc.has_draft) {
          if (mvL) { tSc.draft_lunch = true; tSc.draft_lunch_start = origLS; }
          if (mvD) { tSc.draft_dinner = true; tSc.draft_dinner_start = origDS; }
        }
      } else {
        db.scheduled_shifts.push({
          id: 'sc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          user_id: toUid,
          work_date: dateISO,
          lunch: mvL,
          lunch_start: mvL ? origLS : null,
          dinner: mvD,
          dinner_start: mvD ? origDS : null,
          is_published: true,
          has_draft: false
        });
      }
    };

    if (s.counter_work_date && s.counter_work_date === s.work_date) {
      // CASO A: Scambio 2-way sullo stesso giorno (es. 19:00 <-> 19:30 oppure Pranzo <-> Cena)
      const tgtSc = db.scheduled_shifts.find((sc) => sc.user_id === s.target_id && sc.work_date === s.work_date && sc.is_published !== false);
      if (!tgtSc || (cMoveLunch && !tgtSc.lunch) || (cMoveDinner && !tgtSc.dinner)) {
        throw new Error('Il tuo turno di contropartita non è più disponibile (calendario modificato).');
      }
      if (moveLunch && tgtSc.lunch && !cMoveLunch) throw new Error('Sei già in turno a Pranzo in questa giornata!');
      if (moveDinner && tgtSc.dinner && !cMoveDinner) throw new Error('Sei già in turno a Cena in questa giornata!');

      let rL = Boolean(reqSc.lunch), rLS = reqSc.lunch_start || null;
      let rD = Boolean(reqSc.dinner), rDS = reqSc.dinner_start || null;
      let tL = Boolean(tgtSc.lunch), tLS = tgtSc.lunch_start || null;
      let tD = Boolean(tgtSc.dinner), tDS = tgtSc.dinner_start || null;

      if (moveLunch && cMoveLunch) {
        const tmp = rLS; rLS = tLS; tLS = tmp;
      } else if (moveLunch) {
        rL = false; rLS = null; tL = true; tLS = reqSc.lunch_start || null;
      } else if (cMoveLunch) {
        tL = false; tLS = null; rL = true; rLS = tgtSc.lunch_start || null;
      }

      if (moveDinner && cMoveDinner) {
        const tmp = rDS; rDS = tDS; tDS = tmp;
      } else if (moveDinner) {
        rD = false; rDS = null; tD = true; tDS = reqSc.dinner_start || null;
      } else if (cMoveDinner) {
        tD = false; tDS = null; rD = true; rDS = tgtSc.dinner_start || null;
      }

      syncRow(reqSc, rL, rLS, rD, rDS);
      syncRow(tgtSc, tL, tLS, tD, tDS);
    } else {
      // CASO B: Cessione 1-way oppure Scambio 2-way su giorni diversi
      const tgtSc1 = db.scheduled_shifts.find((sc) => sc.user_id === s.target_id && sc.work_date === s.work_date);
      if (moveLunch && tgtSc1?.lunch) throw new Error('Sei già in turno a Pranzo in questa giornata!');
      if (moveDinner && tgtSc1?.dinner) throw new Error('Sei già in turno a Cena in questa giornata!');

      if (s.counter_work_date && s.counter_slot) {
        const tgtSc2 = db.scheduled_shifts.find((sc) => sc.user_id === s.target_id && sc.work_date === s.counter_work_date && sc.is_published !== false);
        if (!tgtSc2 || (cMoveLunch && !tgtSc2.lunch) || (cMoveDinner && !tgtSc2.dinner)) {
          throw new Error('Il tuo turno di contropartita non è più disponibile (calendario modificato).');
        }
        const reqSc2 = db.scheduled_shifts.find((sc) => sc.user_id === s.requester_id && sc.work_date === s.counter_work_date);
        if (cMoveLunch && reqSc2?.lunch) throw new Error('Il collega risulta già in turno a Pranzo nel giorno di contropartita.');
        if (cMoveDinner && reqSc2?.dinner) throw new Error('Il collega risulta già in turno a Cena nel giorno di contropartita.');
      }

      transferOneLeg(s.requester_id, s.target_id, s.work_date, moveLunch, moveDinner);
      if (s.counter_work_date && s.counter_slot) {
        transferOneLeg(s.target_id, s.requester_id, s.counter_work_date, cMoveLunch, cMoveDinner);
      }
    }

    s.status = 'approved';
    s.admin_seen = false;
    this._save(db);
  }

  // --- Impostazioni Ristorante (Demo) ---
  async getRestaurantSettings() {
    const db = this._load();
    const rs = db.restaurant_settings || {};
    return {
      default_lunch_start: rs.default_lunch_start || '10:00',
      default_dinner_start: rs.default_dinner_start || '18:30',
      sala_lunch_start: rs.sala_lunch_start || '12:00',
      sala_dinner_start: rs.sala_dinner_start || '19:00',
      closed_slots: rs.closed_slots || {}
    };
  }

  async saveRestaurantSettings({ default_lunch_start, default_dinner_start, sala_lunch_start, sala_dinner_start, closed_slots }) {
    const db = this._load();
    db.restaurant_settings = {
      default_lunch_start: default_lunch_start || '10:00',
      default_dinner_start: default_dinner_start || '18:30',
      sala_lunch_start: sala_lunch_start || '12:00',
      sala_dinner_start: sala_dinner_start || '19:00',
      closed_slots: closed_slots || {}
    };
    this._save(db);
    return db.restaurant_settings;
  }
}

// ============================================================================
// 2. SUPABASE DATA SERVICE (Opzione A - produzione online a costo zero)
// ============================================================================
class SupabaseDataService {
  constructor(url, anonKey) {
    this.isDemo = false;
    this.client = window.supabase.createClient(url, anonKey);
  }

  async getCurrentUser() {
    const { data: { session } } = await this.client.auth.getSession();
    if (!session) return null;
    const { data: profile, error } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', session.user.id)
      .single();
    if (error || !profile) return null;
    if (!profile.is_active) {
      await this.client.auth.signOut();
      return null;
    }
    return profile;
  }

  async login(email, password) {
    const { data, error } = await this.client.auth.signInWithPassword({
      email: email.trim(),
      password
    });
    if (error) throw new Error('Credenziali errate o email non confermata.');
    const { data: profile, error: pErr } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', data.user.id)
      .single();
    if (pErr || !profile) {
      await this.client.auth.signOut();
      throw new Error('Profilo dipendente non trovato. Contatta il titolare.');
    }
    if (!profile.is_active) {
      await this.client.auth.signOut();
      throw new Error('Questo account è stato archiviato dal titolare.');
    }
    return profile;
  }

  async registerWithInvite(code, email, password) {
    // 1. Verifica PRIMA che il codice invito esista e sia attivo (così un errore di battitura non brucia l'email!)
    const { data: validCode, error: checkErr } = await this.client.rpc('check_invite_code', {
      invite_code: code.trim().toUpperCase()
    });
    if (checkErr) throw new Error(checkErr.message);
    if (!validCode) throw new Error('Codice invito non valido o già utilizzato.');

    // 2. Crea l'account Auth
    const { data, error } = await this.client.auth.signUp({
      email: email.trim(),
      password
    });
    if (error) throw new Error(error.message);
    if (!data.session) {
      throw new Error('Disattiva "Confirm email" su Supabase Auth (vedi README) per attivare subito i dipendenti con codice invito.');
    }
    const { error: rpcErr } = await this.client.rpc('redeem_invite', {
      invite_code: code.trim().toUpperCase()
    });
    if (rpcErr) {
      await this.client.auth.signOut();
      throw new Error(rpcErr.message || 'Codice invito non valido.');
    }
    return await this.getCurrentUser();
  }

  async logout() {
    await this.client.auth.signOut();
  }

  async logoutAll() {
    const { error } = await this.client.auth.signOut({ scope: 'global' });
    if (error) throw new Error(error.message);
  }

  async resetPassword(email) {
    if (!email || !email.includes('@')) throw new Error('Inserisci la tua email nel campo Email prima di cliccare.');
    const { error } = await this.client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin + window.location.pathname
    });
    if (error) throw new Error(error.message);
    return 'Email di recupero inviata! Controlla la tua casella di posta.';
  }

  onPasswordRecovery(callback) {
    this.client.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') callback();
    });
  }

  async updatePassword(newPassword) {
    if (!newPassword || newPassword.length < 6) throw new Error('La password deve avere almeno 6 caratteri.');
    const { error } = await this.client.auth.updateUser({ password: newPassword });
    if (error) throw new Error(error.message);
  }

  async verifyCurrentPassword(email, currentPassword) {
    if (!currentPassword) throw new Error('Inserisci la tua password attuale.');
    const { error } = await this.client.auth.signInWithPassword({
      email: String(email || '').trim(),
      password: currentPassword
    });
    if (error) throw new Error('La password attuale non è corretta.');
  }

  async updateEmail(newEmail) {
    const clean = String(newEmail || '').trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      throw new Error('Inserisci un indirizzo email valido.');
    }
    const { error } = await this.client.auth.updateUser({ email: clean });
    if (error) throw new Error(error.message);
    return 'Link di conferma inviato! Controlla la tua nuova casella email per completare il cambio.';
  }

  async logAuditEvent(action, details = '') {
    try {
      await this.client.rpc('log_audit_event', {
        p_action: String(action || '').slice(0, 80),
        p_details: String(details || '').slice(0, 240)
      });
    } catch { /* non blocca mai le operazioni principali */ }
  }

  async getAuditLogs(limit = 30) {
    const { data, error } = await this.client
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getLastUserShift(userId) {
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .eq('user_id', userId)
      .order('work_date', { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    return (data && data[0]) || null;
  }

  async getUserShiftsRange(userId, startISO, endISO) {
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .eq('user_id', userId)
      .gte('work_date', startISO)
      .lte('work_date', endISO)
      .order('work_date', { ascending: false });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getUserShifts(userId, year, monthIndex) {
    const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .eq('user_id', userId)
      .gte('work_date', start)
      .lte('work_date', end)
      .order('work_date', { ascending: true });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getUserYearShifts(userId, year) {
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .eq('user_id', userId)
      .gte('work_date', `${year}-01-01`)
      .lte('work_date', `${year}-12-31`)
      .order('work_date', { ascending: true });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getUserYearPayments(userId, year) {
    const { data, error } = await this.client
      .from('monthly_payments')
      .select('*')
      .eq('user_id', userId)
      .like('year_month', `${year}-%`);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async upsertShift({ userId, workDate, lunchStart, lunchEnd, dinnerStart, dinnerEnd, notes, isAdminOverride, rateOverride }) {
    const validationErr = window.TimeUtils.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd, workDate, isAdminOverride });
    if (validationErr) throw new Error(validationErr);

    const payload = {
      user_id: userId,
      work_date: workDate,
      lunch_start: lunchStart || null,
      lunch_end: lunchEnd || null,
      dinner_start: dinnerStart || null,
      dinner_end: dinnerEnd || null,
      notes: notes || ''
    };
    if (isAdminOverride && rateOverride !== undefined && rateOverride !== null && rateOverride !== '') {
      payload.hourly_rate_snapshot = Math.max(0, Number(rateOverride));
    }
    const { data, error } = await this.client
      .from('shifts')
      .upsert(payload, { onConflict: 'user_id,work_date' })
      .select('is_extra, is_late_edit, status')
      .single();
    if (error) {
      if (error.message.toLowerCase().includes('row-level security')) {
        throw new Error('Turno non modificabile (mese già pagato oppure oltre 31 giorni).');
      }
      throw new Error(error.message);
    }
    return {
      isExtra: Boolean(data?.is_extra),
      isLateEdit: Boolean(data?.is_late_edit),
      status: data?.status || 'approved'
    };
  }

  async deleteShift({ userId, workDate }) {
    const { error } = await this.client
      .from('shifts')
      .delete()
      .eq('user_id', userId)
      .eq('work_date', workDate);
    if (error) throw new Error(error.message);
  }

  async getAllEmployees() {
    const { data, error } = await this.client
      .from('profiles')
      .select('*')
      .neq('role', 'admin')
      .order('full_name', { ascending: true });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getSchedulableEmployees() {
    const { data, error } = await this.client.rpc('get_schedulable_employees');
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getMonthShiftsAll(year, monthIndex) {
    const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .gte('work_date', start)
      .lte('work_date', end);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getYearShiftsAll(year) {
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    const { data, error } = await this.client
      .from('shifts')
      .select('*')
      .gte('work_date', start)
      .lte('work_date', end);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async createInvite({ fullName, department, hourlyRate }) {
    const rand = Math.floor(1000 + Math.random() * 9000);
    const code = `VIK-${rand}`;
    const { data, error } = await this.client
      .from('invites')
      .insert({
        code,
        full_name: fullName.trim(),
        department,
        hourly_rate: Number(hourlyRate)
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  async getPendingInvites() {
    const { data, error } = await this.client
      .from('invites')
      .select('*')
      .eq('used', false)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async deleteInvite(code) {
    const { error } = await this.client.from('invites').delete().eq('code', code);
    if (error) throw new Error(error.message);
  }

  async updateEmployee(userId, { fullName, department, hourlyRate, isSuper }) {
    const payload = {
      full_name: fullName.trim(),
      department,
      hourly_rate: Number(hourlyRate)
    };
    if (typeof isSuper === 'boolean') {
      payload.role = isSuper ? 'super' : 'employee';
    }
    const { error } = await this.client
      .from('profiles')
      .update(payload)
      .eq('id', userId);
    if (error) throw new Error(error.message);
  }

  async setEmployeeActive(userId, isActive) {
    const { error } = await this.client
      .from('profiles')
      .update({ is_active: Boolean(isActive) })
      .eq('id', userId);
    if (error) throw new Error(error.message);
  }

  async getMonthPayments(year, monthIndex) {
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
    const { data, error } = await this.client
      .from('monthly_payments')
      .select('*')
      .eq('year_month', ym);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getYearPaymentsAll(year) {
    const { data, error } = await this.client
      .from('monthly_payments')
      .select('*')
      .like('year_month', `${year}-%`);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getUserMonthPayment(userId, year, monthIndex) {
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
    const { data, error } = await this.client
      .from('monthly_payments')
      .select('*')
      .eq('user_id', userId)
      .eq('year_month', ym)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data || null;
  }

  async upsertMonthPayment({ userId, year, monthIndex, isPaid, advanceEur, bonusEur, paymentNotes }) {
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
    const payload = {
      user_id: userId,
      year_month: ym,
      is_paid: Boolean(isPaid),
      paid_at: isPaid ? new Date().toISOString() : null,
      advance_eur: Math.max(0, Number(advanceEur || 0)),
      bonus_eur: Math.max(0, Number(bonusEur || 0)),
      payment_notes: (paymentNotes || '').trim(),
      updated_at: new Date().toISOString()
    };
    const { data, error } = await this.client
      .from('monthly_payments')
      .upsert(payload, { onConflict: 'user_id,year_month' })
      .select()
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  // --- Pianificazione Turni Settimanali & Straordinari (Supabase) ---
  async getUserScheduledRange(userId, startISO, endISO) {
    const { data, error } = await this.client
      .from('scheduled_shifts')
      .select('*')
      .eq('user_id', userId)
      .gte('work_date', startISO)
      .lte('work_date', endISO);
    if (error) throw new Error(error.message);
    return (data || []).filter((sc) => sc.lunch || sc.dinner);
  }

  async getAllScheduledRange(startISO, endISO) {
    const { data, error } = await this.client
      .from('scheduled_shifts')
      .select('*')
      .gte('work_date', startISO)
      .lte('work_date', endISO);
    if (error) throw new Error(error.message);
    return (data || []).map((sc) => {
      const isDraft = Boolean(sc.has_draft || sc.is_published === false);
      return {
        ...sc,
        is_draft: isDraft,
        eff_lunch: sc.has_draft ? Boolean(sc.draft_lunch) : Boolean(sc.lunch),
        eff_lunch_start: sc.has_draft ? sc.draft_lunch_start : sc.lunch_start,
        eff_dinner: sc.has_draft ? Boolean(sc.draft_dinner) : Boolean(sc.dinner),
        eff_dinner_start: sc.has_draft ? sc.draft_dinner_start : sc.dinner_start
      };
    });
  }

  async setScheduledShift({ userId, workDate, lunch, lunchStart, dinner, dinnerStart }) {
    const dLunch = Boolean(lunch);
    const dDinner = Boolean(dinner);
    const dLunchStart = dLunch ? (lunchStart || '10:00') : null;
    const dDinnerStart = dDinner ? (dinnerStart || '18:30') : null;

    const { data: existing } = await this.client
      .from('scheduled_shifts')
      .select('id, is_published')
      .eq('user_id', userId)
      .eq('work_date', workDate)
      .maybeSingle();

    if (existing) {
      if (!existing.is_published && !dLunch && !dDinner) {
        const { error } = await this.client.from('scheduled_shifts').delete().eq('id', existing.id);
        if (error) throw new Error(error.message);
        return;
      }
      // Aggiorna SOLO i campi draft_* senza toccare i turni live pubblicati!
      const { error } = await this.client
        .from('scheduled_shifts')
        .update({
          has_draft: true,
          draft_lunch: dLunch,
          draft_lunch_start: dLunchStart,
          draft_dinner: dDinner,
          draft_dinner_start: dDinnerStart,
          updated_at: new Date().toISOString()
        })
        .eq('id', existing.id);
      if (error) throw new Error(error.message);
    } else if (dLunch || dDinner) {
      const { error } = await this.client
        .from('scheduled_shifts')
        .insert({
          user_id: userId,
          work_date: workDate,
          lunch: false,
          lunch_start: null,
          dinner: false,
          dinner_start: null,
          is_published: false,
          has_draft: true,
          draft_lunch: dLunch,
          draft_lunch_start: dLunchStart,
          draft_dinner: dDinner,
          draft_dinner_start: dDinnerStart,
          updated_at: new Date().toISOString()
        });
      if (error) throw new Error(error.message);
    }
  }

  async publishWeekSchedule(startISO, endISO) {
    const { error } = await this.client.rpc('publish_week_schedule', {
      p_start: startISO,
      p_end: endISO
    });
    if (error) throw new Error(error.message);
  }

  async discardWeekDraft(startISO, endISO) {
    const { error } = await this.client.rpc('discard_week_draft', {
      p_start: startISO,
      p_end: endISO
    });
    if (error) throw new Error(error.message);
  }

  async copyWeekSchedule(fromDays, toDays, deptFilter = 'all') {
    const [sourceItems, emps, currentUser] = await Promise.all([
      this.getAllScheduledRange(fromDays[0], fromDays[6]),
      deptFilter === 'all' ? Promise.resolve([]) : this.getSchedulableEmployees(),
      this.getCurrentUser()
    ]);
    const isSuper = currentUser?.role === 'super';
    const todayISO = window.TimeUtils.todayISO();
    const empDeptMap = new Map(emps.map((e) => [e.id, e.department]));

    const filtered = sourceItems.filter((item) => {
      if (!item.eff_lunch && !item.eff_dinner) return false;
      if (deptFilter === 'cucina') return empDeptMap.get(item.user_id) === 'cucina';
      if (deptFilter === 'sala') return empDeptMap.get(item.user_id) !== 'cucina';
      return true;
    });
    if (filtered.length === 0) return 0;

    const fromMap = new Map();
    fromDays.forEach((d, idx) => fromMap.set(d, idx));
    let copied = 0;
    for (const item of filtered) {
      const targetDate = toDays[fromMap.get(item.work_date)];
      if (isSuper && item.user_id === currentUser.id && targetDate < todayISO) continue;
      await this.setScheduledShift({
        userId: item.user_id,
        workDate: targetDate,
        lunch: item.eff_lunch,
        lunchStart: item.eff_lunch_start,
        dinner: item.eff_dinner,
        dinnerStart: item.eff_dinner_start
      });
      copied++;
    }
    return copied;
  }

  async getCoworkersRange(startISO, endISO) {
    const { data, error } = await this.client.rpc('get_coworkers_range', {
      p_start: startISO,
      p_end: endISO
    });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getPendingExtraShifts() {
    const { data, error } = await this.client.rpc('get_pending_extra_shifts');
    if (error) throw new Error(error.message);
    return (data || []).map((row) => ({
      ...row,
      employee: { full_name: row.full_name, department: row.department }
    }));
  }

  async reviewExtraShift(shiftId, approve) {
    const { error } = await this.client.rpc('review_extra_shift', {
      p_shift_id: shiftId,
      p_approve: Boolean(approve)
    });
    if (error) throw new Error(error.message);
  }

  async getNoticesRange(startISO, endISO) {
    const { data, error } = await this.client
      .from('day_notices')
      .select('*')
      .gte('work_date', startISO)
      .lte('work_date', endISO);
    if (error) throw new Error(error.message);
    return data || [];
  }

  async setDayNotice(workDate, message) {
    const text = (message || '').trim();
    if (!text) {
      const { error } = await this.client.from('day_notices').delete().eq('work_date', workDate);
      if (error) throw new Error(error.message);
      return;
    }
    const { error } = await this.client
      .from('day_notices')
      .upsert({ work_date: workDate, message: text, updated_at: new Date().toISOString() }, { onConflict: 'work_date' });
    if (error) throw new Error(error.message);
  }

  // --- Indisponibilità dipendenti (Supabase) ---
  async getUserUnavailRange(userId, startISO, endISO) {
    const { data, error } = await this.client
      .from('unavailabilities')
      .select('*')
      .eq('user_id', userId)
      .gte('work_date', startISO)
      .lte('work_date', endISO);
    if (error) throw new Error(error.message);
    return (data || []).filter((u) => u.lunch || u.dinner);
  }

  async getAllUnavailRange(startISO, endISO) {
    const { data, error } = await this.client
      .from('unavailabilities')
      .select('*')
      .gte('work_date', startISO)
      .lte('work_date', endISO);
    if (error) throw new Error(error.message);
    return (data || []).filter((u) => u.lunch || u.dinner);
  }

  async setUnavailability({ userId, workDate, lunch, dinner, reason }) {
    if (!lunch && !dinner) {
      const { error } = await this.client
        .from('unavailabilities')
        .delete()
        .eq('user_id', userId)
        .eq('work_date', workDate);
      if (error) throw new Error(error.message);
      return;
    }
    const { error } = await this.client
      .from('unavailabilities')
      .upsert({
        user_id: userId,
        work_date: workDate,
        lunch: Boolean(lunch),
        dinner: Boolean(dinner),
        reason: (reason || '').trim(),
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id,work_date' });
    if (error) {
      if (/row-level security/i.test(error.message || '')) {
        throw new Error('Non puoi segnalare indisponibilità su un turno già assegnato: usa "Proponi scambio turno".');
      }
      throw new Error(error.message);
    }
  }

  async setMyWeeklyUnavail(_userId, weeklyUnavail) {
    const clean = weeklyUnavail || {};
    const { error } = await this.client.rpc('set_my_weekly_unavail', {
      p_weekly_unavail: clean
    });
    if (error) throw new Error(error.message);
    return clean;
  }

  // --- Scambio turni tra colleghi (Supabase: automatico all'accettazione + avviso al Capo) ---
  async getSameDeptColleagues(_userId, workDate = null) {
    const { data, error } = await this.client.rpc('get_same_dept_colleagues', {
      p_work_date: workDate || null
    });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getMyShiftSwaps() {
    const { data, error } = await this.client.rpc('get_my_shift_swaps');
    if (error) throw new Error(error.message);
    return data || [];
  }

  async getUnseenApprovedSwaps() {
    const { data, error } = await this.client.rpc('get_unseen_approved_swaps');
    if (error) throw new Error(error.message);
    return data || [];
  }

  async dismissApprovedSwap(swapId) {
    const { error } = await this.client.rpc('dismiss_approved_swap', { p_swap_id: swapId });
    if (error) throw new Error(error.message);
  }

  async getColleagueSwappableShifts(_userId, targetId) {
    const { data, error } = await this.client.rpc('get_colleague_swappable_shifts', {
      p_target_id: targetId
    });
    if (error) throw new Error(error.message);
    return data || [];
  }

  async createShiftSwap({ targetId, workDate, slot, note, counterWorkDate = null, counterSlot = null }) {
    const { data, error } = await this.client.rpc('create_shift_swap', {
      p_target_id: targetId,
      p_work_date: workDate,
      p_slot: slot,
      p_note: (note || '').trim(),
      p_counter_work_date: counterWorkDate || null,
      p_counter_slot: counterSlot || null
    });
    if (error) throw new Error(error.message);
    return data;
  }

  async respondShiftSwap(swapId, action) {
    const { error } = await this.client.rpc('respond_shift_swap', {
      p_swap_id: swapId,
      p_action: action
    });
    if (error) throw new Error(error.message);
  }

  // --- Impostazioni Ristorante (Supabase) ---
  async getRestaurantSettings() {
    const { data, error } = await this.client
      .from('restaurant_settings')
      .select('default_lunch_start, default_dinner_start, sala_lunch_start, sala_dinner_start, closed_slots')
      .eq('id', 1)
      .maybeSingle();
    if (error || !data) {
      return {
        default_lunch_start: '10:00',
        default_dinner_start: '18:30',
        sala_lunch_start: '12:00',
        sala_dinner_start: '19:00',
        closed_slots: {}
      };
    }
    return {
      default_lunch_start: data.default_lunch_start || '10:00',
      default_dinner_start: data.default_dinner_start || '18:30',
      sala_lunch_start: data.sala_lunch_start || '12:00',
      sala_dinner_start: data.sala_dinner_start || '19:00',
      closed_slots: data.closed_slots || {}
    };
  }

  async saveRestaurantSettings({ default_lunch_start, default_dinner_start, sala_lunch_start, sala_dinner_start, closed_slots }) {
    const payload = {
      id: 1,
      default_lunch_start: default_lunch_start || '10:00',
      default_dinner_start: default_dinner_start || '18:30',
      sala_lunch_start: sala_lunch_start || '12:00',
      sala_dinner_start: sala_dinner_start || '19:00',
      closed_slots: closed_slots || {},
      updated_at: new Date().toISOString()
    };
    const { error } = await this.client
      .from('restaurant_settings')
      .upsert(payload, { onConflict: 'id' });
    if (error) throw new Error(error.message);
    return payload;
  }
}

// Istanzia il servizio corretto in base a config.js
window.createDataService = function () {
  const cfg = window.APP_CONFIG || {};
  if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase) {
    return new SupabaseDataService(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  }
  return new DemoDataService();
};
