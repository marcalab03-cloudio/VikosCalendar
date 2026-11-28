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

  yesterdayISO() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.toDateISO(d);
  },

  // Controllo UI: oggi o ieri (finestra 24h dalla fine del giorno del turno).
  // Su Supabase questo controllo è replicato e imposto lato server tramite RLS!
  isEditableByEmployee(workDateISO) {
    return workDateISO === this.todayISO() || workDateISO === this.yesterdayISO();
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

  validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd }) {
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
    this.STORAGE_KEY = 'vikos_turni_demo_v3';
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
      { id: 'u-marco', full_name: 'Marco Rossi', email: 'marco@vikos.demo', role: 'employee', department: 'sala', hourly_rate: 9.50, is_active: true },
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

      // Sofia (Sala)
      { id: 's-7', user_id: 'u-sofia', work_date: makeDate(5), lunch_start: null, lunch_end: null, dinner_start: '19:00', dinner_end: '23:30', hourly_rate_snapshot: 8.50, notes: '' },
      { id: 's-8', user_id: 'u-sofia', work_date: makeDate(2), lunch_start: '12:00', lunch_end: '15:30', dinner_start: '19:00', dinner_end: '23:30', hourly_rate_snapshot: 8.50, notes: '' },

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
        uniqueMap.set(key, s);
      }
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
    return profile;
  }

  async login(email, password) {
    if (!password || password.length < 3) throw new Error('Inserisci una password valida.');
    const db = this._load();
    const user = db.profiles.find((p) => p.email.toLowerCase() === email.trim().toLowerCase());
    if (!user) throw new Error('Account non trovato. Usa i pulsanti rapidi demo o registrati con un codice invito.');
    if (!user.is_active) throw new Error('Questo account è stato disattivato dal titolare.');
    localStorage.setItem(this.SESSION_KEY, user.id);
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

  async resetPassword(email) {
    if (!email || !email.includes('@')) throw new Error('Inserisci un indirizzo email valido.');
    return 'In Modalità Demo la password è sempre "demo123". Con Supabase verrà inviata una vera email di reset!';
  }

  async getLastUserShift(userId) {
    const db = this._load();
    const list = db.shifts
      .filter((s) => s.user_id === userId)
      .sort((a, b) => b.work_date.localeCompare(a.work_date));
    return list[0] || null;
  }

  async getUserShifts(userId, year, monthIndex) {
    const db = this._load();
    const { start, end } = window.TimeUtils.getMonthRange(year, monthIndex);
    return db.shifts
      .filter((s) => s.user_id === userId && s.work_date >= start && s.work_date <= end)
      .sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  async upsertShift({ userId, workDate, lunchStart, lunchEnd, dinnerStart, dinnerEnd, notes, isAdminOverride }) {
    const validationErr = window.TimeUtils.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd });
    if (validationErr) throw new Error(validationErr);

    const db = this._load();
    if (!isAdminOverride && !window.TimeUtils.isEditableByEmployee(workDate)) {
      throw new Error('Turno bloccato: puoi modificare solo oggi o ieri (finestra 24 ore).');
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
    if (existing) {
      existing.lunch_start = lunchStart || null;
      existing.lunch_end = lunchEnd || null;
      existing.dinner_start = dinnerStart || null;
      existing.dinner_end = dinnerEnd || null;
      existing.total_hours = totalHours;
      existing.notes = notes || '';
      existing.updated_at = nowIso;
      existing.updated_by_admin = Boolean(isAdminOverride);
    } else {
      db.shifts.push({
        id: 's-' + Date.now(),
        user_id: userId,
        work_date: workDate,
        lunch_start: lunchStart || null,
        lunch_end: lunchEnd || null,
        dinner_start: dinnerStart || null,
        dinner_end: dinnerEnd || null,
        total_hours: totalHours,
        hourly_rate_snapshot: Number(profile.hourly_rate || 0),
        notes: notes || '',
        updated_at: nowIso,
        updated_by_admin: Boolean(isAdminOverride)
      });
    }
    this._save(db);
  }

  async deleteShift({ userId, workDate, isAdminOverride }) {
    const db = this._load();
    if (!isAdminOverride && !window.TimeUtils.isEditableByEmployee(workDate)) {
      throw new Error('Turno bloccato: solo il capo può eliminare turni più vecchi di 24 ore.');
    }
    db.shifts = db.shifts.filter((s) => !(s.user_id === userId && s.work_date === workDate));
    this._save(db);
  }

  async getAllEmployees() {
    const db = this._load();
    return db.profiles.filter((p) => p.role !== 'admin').sort((a, b) => a.full_name.localeCompare(b.full_name));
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

  async updateEmployee(userId, { fullName, department, hourlyRate }) {
    const db = this._load();
    const emp = db.profiles.find((p) => p.id === userId);
    if (!emp) throw new Error('Dipendente non trovato');
    emp.full_name = fullName.trim();
    emp.department = department;
    emp.hourly_rate = Number(hourlyRate);
    this._save(db);
  }

  async setEmployeeActive(userId, isActive) {
    const db = this._load();
    const emp = db.profiles.find((p) => p.id === userId);
    if (!emp) throw new Error('Dipendente non trovato');
    emp.is_active = Boolean(isActive);
    this._save(db);
  }

  async getMonthPayments(year, monthIndex) {
    const db = this._load();
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
    return (db.payments || []).filter((p) => p.year_month === ym);
  }

  async getUserMonthPayment(userId, year, monthIndex) {
    const list = await this.getMonthPayments(year, monthIndex);
    return list.find((p) => p.user_id === userId) || null;
  }

  async upsertMonthPayment({ userId, year, monthIndex, isPaid, advanceEur, bonusEur, paymentNotes }) {
    const db = this._load();
    db.payments = db.payments || [];
    const ym = window.TimeUtils.yearMonthKey(year, monthIndex);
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

  async resetPassword(email) {
    if (!email || !email.includes('@')) throw new Error('Inserisci la tua email nel campo Email prima di cliccare.');
    const { error } = await this.client.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin + window.location.pathname
    });
    if (error) throw new Error(error.message);
    return 'Email di recupero inviata! Controlla la tua casella di posta.';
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

  async upsertShift({ userId, workDate, lunchStart, lunchEnd, dinnerStart, dinnerEnd, notes }) {
    const validationErr = window.TimeUtils.validateShiftTimes({ lunchStart, lunchEnd, dinnerStart, dinnerEnd });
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
    const { error } = await this.client
      .from('shifts')
      .upsert(payload, { onConflict: 'user_id,work_date' });
    if (error) {
      if (error.message.toLowerCase().includes('row-level security')) {
        throw new Error('Turno bloccato lato server: sono passate più di 24 ore.');
      }
      throw new Error(error.message);
    }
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

  async updateEmployee(userId, { fullName, department, hourlyRate }) {
    const { error } = await this.client
      .from('profiles')
      .update({
        full_name: fullName.trim(),
        department,
        hourly_rate: Number(hourlyRate)
      })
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
}

// Istanzia il servizio corretto in base a config.js
window.createDataService = function () {
  const cfg = window.APP_CONFIG || {};
  if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase) {
    return new SupabaseDataService(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  }
  return new DemoDataService();
};
