-- ============================================================================
-- VIKOS TURNI - Schema Database Supabase (PostgreSQL + RLS)
-- Incolla tutto questo file nel SQL Editor di Supabase e clicca "Run".
-- ============================================================================

-- 1. TABELLA PROFILI DIPENDENTI
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null,
  role text not null default 'employee' check (role in ('admin', 'super', 'employee')),
  department text not null default 'sala' check (department in ('cucina', 'sala', 'altro')),
  hourly_rate numeric(8,2) not null default 0.00 check (hourly_rate >= 0),
  is_active boolean not null default true,
  weekly_unavail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.profiles add column if not exists weekly_unavail jsonb not null default '{}'::jsonb;

-- 2. TABELLA INVITI (per aggiungere nuovi camerieri/cuochi in 10 secondi)
create table if not exists public.invites (
  code text primary key,
  full_name text not null,
  department text not null default 'sala' check (department in ('cucina', 'sala', 'altro')),
  hourly_rate numeric(8,2) not null default 0.00 check (hourly_rate >= 0),
  used boolean not null default false,
  used_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 3. TABELLA TURNI GIORNALIERI
create table if not exists public.shifts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  lunch_start time,
  lunch_end time,
  dinner_start time,
  dinner_end time,
  total_hours numeric(5,2) not null default 0.00,
  hourly_rate_snapshot numeric(8,2) not null default 0.00,
  notes text default '',
  is_extra boolean not null default false,
  is_late_edit boolean not null default false,
  status text not null default 'approved' check (status in ('approved', 'pending_approval', 'rejected')),
  updated_by_admin boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, work_date)
);

-- 4. TABELLA PIANIFICAZIONE TURNI SETTIMANALI (con vero stato Bozza -> Pubblica)
create table if not exists public.scheduled_shifts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  -- Valori PUBBLICATI (visibili ai dipendenti)
  lunch boolean not null default false,
  lunch_start time,
  dinner boolean not null default false,
  dinner_start time,
  is_published boolean not null default false,
  -- Valori in BOZZA (visibili solo a Capo e Super finché non si clicca "Pubblica")
  has_draft boolean not null default false,
  draft_lunch boolean not null default false,
  draft_lunch_start time,
  draft_dinner boolean not null default false,
  draft_dinner_start time,
  note text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, work_date)
);

-- 5. TABELLA AVVISI GIORNALIERI (visibili solo ai dipendenti che lavorano quel giorno)
create table if not exists public.day_notices (
  work_date date primary key,
  message text not null,
  updated_at timestamptz not null default now()
);

-- 6. TABELLA INDISPONIBILITÀ DIPENDENTI ("Giovedì non posso")
create table if not exists public.unavailabilities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  lunch boolean not null default true,
  dinner boolean not null default true,
  reason text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, work_date)
);

-- 7. TABELLA PAGAMENTI MENSILI (Stato Pagato, Acconti, Mance)
create table if not exists public.monthly_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  year_month text not null check (year_month ~ '^\d{4}-\d{2}$'),
  is_paid boolean not null default false,
  paid_at timestamptz,
  advance_eur numeric(8,2) not null default 0.00 check (advance_eur >= 0),
  bonus_eur numeric(8,2) not null default 0.00 check (bonus_eur >= 0),
  payment_notes text default '',
  updated_at timestamptz not null default now(),
  unique(user_id, year_month)
);

-- Indici utili per query mensili e settimanali veloci
create index if not exists idx_shifts_work_date on public.shifts(work_date);
create index if not exists idx_shifts_user_date on public.shifts(user_id, work_date);
create index if not exists idx_shifts_status on public.shifts(status);
create index if not exists idx_scheduled_work_date on public.scheduled_shifts(work_date);
create index if not exists idx_scheduled_user_date on public.scheduled_shifts(user_id, work_date);
create index if not exists idx_unavail_work_date on public.unavailabilities(work_date);
create index if not exists idx_monthly_payments_ym on public.monthly_payments(year_month);

-- ============================================================================
-- FUNZIONI HELPER & TRIGGER
-- ============================================================================

-- Controlla se l'utente corrente è admin
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and is_active = true
  );
$$;

-- Controlla se l'utente corrente può pianificare i turni (admin oppure super)
create or replace function public.is_scheduler()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role in ('admin', 'super') and is_active = true
  );
$$;

-- Restituisce solo nome/reparto/indisponibilità fisse dei dipendenti attivi per la pianificazione turni
-- (così un dipendente "Super" può fare i turni SENZA vedere le paghe orarie dei colleghi!)
drop function if exists public.get_schedulable_employees();
create or replace function public.get_schedulable_employees()
returns table (id uuid, full_name text, department text, is_active boolean, weekly_unavail jsonb)
language plpgsql
security definer
stable
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato';
  end if;
  return query
    select p.id, p.full_name, p.department, p.is_active, coalesce(p.weekly_unavail, '{}'::jsonb)
    from public.profiles p
    where p.role <> 'admin' and p.is_active = true
    order by p.full_name;
end;
$$;

-- Controlla se un mese è già stato segnato come PAGATO per un dipendente
create or replace function public.is_month_paid(p_user_id uuid, p_work_date date)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.monthly_payments
    where user_id = p_user_id
      and year_month = to_char(p_work_date, 'YYYY-MM')
      and is_paid = true
  );
$$;

-- Restituisce solo nome/reparto dei colleghi in turno nella settimana (nessuna paga/email)
create or replace function public.get_coworkers_range(p_start date, p_end date)
returns table (
  work_date date,
  user_id uuid,
  full_name text,
  department text,
  lunch boolean,
  dinner boolean
)
language plpgsql
security definer
stable
as $$
begin
  if not public.is_active_user() then
    raise exception 'Non autorizzato';
  end if;
  return query
    select sc.work_date, sc.user_id, p.full_name, p.department, sc.lunch, sc.dinner
    from public.scheduled_shifts sc
    join public.profiles p on p.id = sc.user_id
    where sc.work_date >= p_start
      and sc.work_date <= p_end
      and sc.is_published = true
      and (sc.lunch = true or sc.dinner = true)
      and p.is_active = true
    order by sc.work_date, p.full_name;
end;
$$;

-- Pubblica tutte le bozze di una settimana (applica draft_* ai campi live e rimuove i turni svuotati)
create or replace function public.publish_week_schedule(p_start date, p_end date)
returns void
language plpgsql
security definer
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato';
  end if;

  update public.scheduled_shifts
  set lunch = draft_lunch,
      lunch_start = case when draft_lunch then draft_lunch_start else null end,
      dinner = draft_dinner,
      dinner_start = case when draft_dinner then draft_dinner_start else null end,
      is_published = true,
      has_draft = false,
      updated_at = now()
  where work_date >= p_start
    and work_date <= p_end
    and (has_draft = true or is_published = false);

  delete from public.scheduled_shifts
  where work_date >= p_start
    and work_date <= p_end
    and is_published = true
    and has_draft = false
    and lunch = false
    and dinner = false;
end;
$$;

-- Scarta tutte le modifiche in bozza di una settimana (ripristina i turni già pubblicati)
create or replace function public.discard_week_draft(p_start date, p_end date)
returns void
language plpgsql
security definer
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato';
  end if;

  -- Elimina le righe mai pubblicate (create solo in bozza)
  delete from public.scheduled_shifts
  where work_date >= p_start
    and work_date <= p_end
    and is_published = false;

  -- Ripristina le righe già pubblicate rimuovendo la bozza
  update public.scheduled_shifts
  set has_draft = false,
      draft_lunch = lunch,
      draft_lunch_start = lunch_start,
      draft_dinner = dinner,
      draft_dinner_start = dinner_start,
      updated_at = now()
  where work_date >= p_start
    and work_date <= p_end
    and is_published = true
    and has_draft = true;
end;
$$;

-- Trigger: quando un dipendente viene disattivato ("Ex dipendente"), pulisce i suoi turni futuri
create or replace function public.after_profile_deactivate()
returns trigger
language plpgsql
security definer
as $$
begin
  if old.is_active = true and new.is_active = false then
    delete from public.scheduled_shifts
    where user_id = new.id
      and work_date >= (now() at time zone 'Europe/Rome')::date;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_after_profile_deactivate on public.profiles;
create trigger trg_after_profile_deactivate
after update on public.profiles
for each row execute function public.after_profile_deactivate();

-- Restituisce gli straordinari e le modifiche tardive (>5gg) in attesa di conferma
-- Nota: un Super NON vede i propri turni in attesa (solo l'Admin può approvarli!)
drop function if exists public.get_pending_extra_shifts();
create or replace function public.get_pending_extra_shifts()
returns table (
  id uuid,
  user_id uuid,
  work_date date,
  lunch_start time,
  lunch_end time,
  dinner_start time,
  dinner_end time,
  total_hours numeric,
  notes text,
  is_extra boolean,
  is_late_edit boolean,
  full_name text,
  department text
)
language plpgsql
security definer
stable
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato';
  end if;
  return query
    select s.id, s.user_id, s.work_date, s.lunch_start, s.lunch_end,
           s.dinner_start, s.dinner_end, s.total_hours, s.notes,
           s.is_extra, s.is_late_edit,
           p.full_name, p.department
    from public.shifts s
    join public.profiles p on p.id = s.user_id
    where s.status = 'pending_approval'
      and (public.is_admin() or s.user_id <> auth.uid())
    order by s.work_date desc;
end;
$$;

-- Approva o rifiuta uno straordinario / modifica >5gg (un Super NON può auto-approvarsi!)
create or replace function public.review_extra_shift(p_shift_id uuid, p_approve boolean)
returns void
language plpgsql
security definer
as $$
declare
  target_uid uuid;
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato';
  end if;
  select user_id into target_uid from public.shifts where id = p_shift_id;
  if target_uid is null then
    raise exception 'Turno non trovato';
  end if;
  if not public.is_admin() and target_uid = auth.uid() then
    raise exception 'Non puoi approvare un tuo turno: deve confermarlo il Capo';
  end if;
  update public.shifts
  set status = case when p_approve then 'approved' else 'rejected' end,
      updated_at = now(),
      updated_by_admin = true
  where id = p_shift_id;
end;
$$;

-- Controlla se l'utente corrente è attivo
create or replace function public.is_active_user()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_active = true
  );
$$;

-- Calcola ore tra due orari gestendo il passaggio oltre mezzanotte
create or replace function public.calc_shift_hours(t_start time, t_end time)
returns numeric
language plpgsql
immutable
as $$
declare
  mins numeric;
begin
  if t_start is null or t_end is null then
    return 0;
  end if;
  mins := extract(epoch from (t_end - t_start)) / 60.0;
  if mins < 0 then
    mins := mins + 1440; -- passa mezzanotte
  end if;
  return round(mins / 60.0, 2);
end;
$$;

-- Trigger: valida gli orari, calcola total_hours, updated_at e fotografa la paga oraria
create or replace function public.before_shift_write()
returns trigger
language plpgsql
security definer
as $$
declare
  emp_rate numeric(8,2);
  lunch_h numeric(5,2);
  dinner_h numeric(5,2);
  is_sched boolean;
  caller_admin boolean;
begin
  caller_admin := public.is_admin();

  -- Validazione Pranzo (non passa mezzanotte, max 8 ore)
  if new.lunch_start is not null and new.lunch_end is not null then
    if new.lunch_end <= new.lunch_start then
      raise exception 'Orario fine Pranzo deve essere dopo l''inizio';
    end if;
    lunch_h := public.calc_shift_hours(new.lunch_start, new.lunch_end);
    if lunch_h > 8 then
      raise exception 'Il turno Pranzo non può superare le 8 ore';
    end if;
  else
    lunch_h := 0;
  end if;

  -- Validazione Cena (può passare mezzanotte, max 10 ore: blocca errori tipo 19:00 -> 18:45)
  if new.dinner_start is not null and new.dinner_end is not null then
    dinner_h := public.calc_shift_hours(new.dinner_start, new.dinner_end);
    if dinner_h <= 0 or dinner_h > 10 then
      raise exception 'Il turno Cena deve essere compreso tra 15 minuti e 10 ore (controlla inizio/fine)';
    end if;
  else
    dinner_h := 0;
  end if;

  -- Validazione sovrapposizione Pranzo/Cena
  if new.lunch_end is not null and new.dinner_start is not null and new.dinner_start < new.lunch_end then
    raise exception 'Il turno Cena non può iniziare prima della fine del Pranzo';
  end if;

  -- Controllo anti-anticipo: sul giorno corrente consente fino al quarto d'ora successivo
  -- (es. :00-:14 -> max :15; :15-:29 -> max :30; :30-:44 -> max :45; :45-:59 -> ora successiva :00)
  if not caller_admin and new.work_date = (now() at time zone 'Europe/Rome')::date then
    declare
      v_now_min int := extract(hour from (now() at time zone 'Europe/Rome'))::int * 60
                     + extract(minute from (now() at time zone 'Europe/Rome'))::int;
      v_max_min int := ((v_now_min / 15) + 1) * 15;
      v_t_min int;
    begin
      if new.lunch_start is not null then
        v_t_min := extract(hour from new.lunch_start)::int * 60 + extract(minute from new.lunch_start)::int;
        if v_t_min > v_max_min then
          raise exception 'Non puoi inserire un orario di Pranzo oltre il quarto d''ora successivo a quello attuale';
        end if;
      end if;
      if new.lunch_end is not null then
        v_t_min := extract(hour from new.lunch_end)::int * 60 + extract(minute from new.lunch_end)::int;
        if v_t_min > v_max_min then
          raise exception 'Non puoi inserire un orario di fine Pranzo oltre il quarto d''ora successivo a quello attuale';
        end if;
      end if;
      if new.dinner_start is not null then
        v_t_min := extract(hour from new.dinner_start)::int * 60 + extract(minute from new.dinner_start)::int;
        if v_t_min < 240 then v_t_min := v_t_min + 1440; end if;
        if v_t_min > v_max_min then
          raise exception 'Non puoi inserire un orario di Cena oltre il quarto d''ora successivo a quello attuale';
        end if;
      end if;
      if new.dinner_end is not null then
        v_t_min := extract(hour from new.dinner_end)::int * 60 + extract(minute from new.dinner_end)::int;
        if v_t_min < 240 then v_t_min := v_t_min + 1440; end if;
        if v_t_min > v_max_min then
          raise exception 'Non puoi inserire un orario di fine Cena oltre il quarto d''ora successivo a quello attuale';
        end if;
      end if;
    end;
  end if;

  new.total_hours := lunch_h + dinner_h;
  new.updated_at := now();
  new.updated_by_admin := caller_admin;

  -- Controllo automatico Turno Regolare vs Straordinario + Modifica Tardiva (>5 giorni)
  if not caller_admin then
    select exists (
      select 1 from public.scheduled_shifts
      where user_id = new.user_id
        and work_date = new.work_date
        and is_published = true
        and (new.lunch_start is null or lunch = true)
        and (new.dinner_start is null or dinner = true)
        and (lunch = true or dinner = true)
    ) into is_sched;

    new.is_extra := not is_sched;
    new.is_late_edit := (((now() at time zone 'Europe/Rome')::date - new.work_date) > 5);

    if new.is_extra or new.is_late_edit then
      new.status := 'pending_approval';
    else
      new.status := 'approved';
    end if;
  else
    -- Quando l'Admin inserisce o modifica direttamente un turno, è sempre approvato
    new.status := 'approved';
  end if;

  -- Fotografa la paga oraria del dipendente al momento dell'inserimento
  -- (se l'admin passa esplicitamente una paga diversa, la rispetta!)
  if (tg_op = 'INSERT' and (new.hourly_rate_snapshot is null or new.hourly_rate_snapshot = 0))
     or (not caller_admin and (new.hourly_rate_snapshot is null or new.hourly_rate_snapshot = 0)) then
    select hourly_rate into emp_rate from public.profiles where id = new.user_id;
    new.hourly_rate_snapshot := coalesce(emp_rate, 0);
  end if;

  return new;
end;
$$;

drop trigger if exists trg_before_shift_write on public.shifts;
create trigger trg_before_shift_write
before insert or update on public.shifts
for each row execute function public.before_shift_write();

-- Verifica se un codice invito è valido e non ancora usato (restituisce solo booleano, nessun dato personale)
create or replace function public.check_invite_code(invite_code text)
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from public.invites
    where upper(code) = upper(trim(invite_code)) and used = false
  );
$$;

-- Funzione RPC per riscattare un codice invito dopo la registrazione
create or replace function public.redeem_invite(invite_code text)
returns jsonb
language plpgsql
security definer
as $$
declare
  inv record;
  u_email text;
begin
  if auth.uid() is null then
    raise exception 'Devi essere autenticato';
  end if;

  select * into inv from public.invites
  where upper(code) = upper(trim(invite_code)) and used = false
  for update;

  if not found then
    raise exception 'Codice invito non valido o già utilizzato';
  end if;

  select email into u_email from auth.users where id = auth.uid();

  insert into public.profiles (id, full_name, email, role, department, hourly_rate, is_active)
  values (auth.uid(), inv.full_name, coalesce(u_email, ''), 'employee', inv.department, inv.hourly_rate, true)
  on conflict (id) do update set
    full_name = excluded.full_name,
    department = excluded.department,
    hourly_rate = excluded.hourly_rate,
    is_active = true;

  update public.invites
  set used = true, used_by = auth.uid()
  where code = inv.code;

  return jsonb_build_object('ok', true, 'full_name', inv.full_name);
end;
$$;

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) - Sicurezza a livello di database
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.invites enable row level security;
alter table public.shifts enable row level security;
alter table public.scheduled_shifts enable row level security;
alter table public.day_notices enable row level security;
alter table public.unavailabilities enable row level security;
alter table public.monthly_payments enable row level security;

-- PROFILES:
-- Ognuno legge il proprio profilo; l'admin legge tutti
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
for select using (id = auth.uid() or public.is_admin());

-- Solo l'admin può creare/modificare profili (paga, ruolo, attivo/archiviato)
drop policy if exists "profiles_admin_all" on public.profiles;
create policy "profiles_admin_all" on public.profiles
for all using (public.is_admin()) with check (public.is_admin());

-- INVITES:
-- Solo l'admin gestisce gli inviti
drop policy if exists "invites_admin_all" on public.invites;
create policy "invites_admin_all" on public.invites
for all using (public.is_admin()) with check (public.is_admin());

-- SHIFTS:
-- Dipendente attivo legge i propri turni; Admin legge tutti
drop policy if exists "shifts_select" on public.shifts;
create policy "shifts_select" on public.shifts
for select using (
  (user_id = auth.uid() and public.is_active_user())
  or public.is_admin()
);

-- Dipendente attivo può inserire i propri turni (ultimi 31 giorni, se il mese NON è già pagato)
drop policy if exists "shifts_employee_insert" on public.shifts;
create policy "shifts_employee_insert" on public.shifts
for insert with check (
  user_id = auth.uid()
  and public.is_active_user()
  and not public.is_month_paid(auth.uid(), work_date)
  and work_date >= ((now() at time zone 'Europe/Rome')::date - 31)
  and work_date <= ((now() at time zone 'Europe/Rome')::date)
);

-- Dipendente attivo può modificare i propri turni (se il mese NON è già pagato)
drop policy if exists "shifts_employee_update" on public.shifts;
create policy "shifts_employee_update" on public.shifts
for update using (
  user_id = auth.uid()
  and public.is_active_user()
  and not public.is_month_paid(auth.uid(), work_date)
  and work_date >= ((now() at time zone 'Europe/Rome')::date - 31)
  and work_date <= ((now() at time zone 'Europe/Rome')::date)
) with check (
  user_id = auth.uid()
  and public.is_active_user()
  and not public.is_month_paid(auth.uid(), work_date)
  and work_date >= ((now() at time zone 'Europe/Rome')::date - 31)
  and work_date <= ((now() at time zone 'Europe/Rome')::date)
);

-- Dipendente attivo può eliminare i propri turni entro 5 giorni (se il mese NON è già pagato)
drop policy if exists "shifts_employee_delete" on public.shifts;
create policy "shifts_employee_delete" on public.shifts
for delete using (
  user_id = auth.uid()
  and public.is_active_user()
  and not public.is_month_paid(auth.uid(), work_date)
  and work_date >= ((now() at time zone 'Europe/Rome')::date - 5)
  and work_date <= ((now() at time zone 'Europe/Rome')::date)
);

-- Admin può inserire, modificare e cancellare qualsiasi turno (anche bloccato)
drop policy if exists "shifts_admin_all" on public.shifts;
create policy "shifts_admin_all" on public.shifts
for all using (public.is_admin()) with check (public.is_admin());

-- SCHEDULED SHIFTS (Pianificazione settimanale del Capo o dei dipendenti Super):
-- Dipendente attivo vede SOLO i propri turni pubblicati; Admin e Super vedono anche le bozze
drop policy if exists "scheduled_select" on public.scheduled_shifts;
create policy "scheduled_select" on public.scheduled_shifts
for select using (
  (user_id = auth.uid() and is_published = true and public.is_active_user())
  or public.is_scheduler()
);

drop policy if exists "scheduled_admin_all" on public.scheduled_shifts;
drop policy if exists "scheduled_scheduler_all" on public.scheduled_shifts;
create policy "scheduled_scheduler_all" on public.scheduled_shifts
for all using (
  public.is_admin()
  or (
    public.is_scheduler()
    and (user_id <> auth.uid() or work_date >= (now() at time zone 'Europe/Rome')::date)
  )
) with check (
  public.is_admin()
  or (
    public.is_scheduler()
    and (user_id <> auth.uid() or work_date >= (now() at time zone 'Europe/Rome')::date)
  )
);

-- DAY NOTICES (Avvisi giornalieri del Capo/Super):
-- Admin/Super vedono e gestiscono tutto; il dipendente vede SOLO gli avvisi dei giorni in cui lavora
drop policy if exists "notices_select" on public.day_notices;
create policy "notices_select" on public.day_notices
for select using (
  public.is_scheduler()
  or (
    public.is_active_user()
    and exists (
      select 1 from public.scheduled_shifts sc
      where sc.user_id = auth.uid()
        and sc.work_date = day_notices.work_date
        and (sc.lunch = true or sc.dinner = true)
    )
  )
);

drop policy if exists "notices_scheduler_all" on public.day_notices;
create policy "notices_scheduler_all" on public.day_notices
for all using (public.is_scheduler()) with check (public.is_scheduler());

-- UNAVAILABILITIES (Indisponibilità segnalate dai dipendenti per giorni futuri):
drop policy if exists "unavail_select" on public.unavailabilities;
create policy "unavail_select" on public.unavailabilities
for select using (
  (user_id = auth.uid() and public.is_active_user())
  or public.is_scheduler()
);

drop policy if exists "unavail_employee_manage" on public.unavailabilities;
create policy "unavail_employee_manage" on public.unavailabilities
for all using (
  user_id = auth.uid()
  and public.is_active_user()
  and work_date >= (now() at time zone 'Europe/Rome')::date
) with check (
  user_id = auth.uid()
  and public.is_active_user()
  and work_date >= (now() at time zone 'Europe/Rome')::date
  and not exists (
    select 1 from public.scheduled_shifts sc
    where sc.user_id = auth.uid()
      and sc.work_date = unavailabilities.work_date
      and sc.is_published = true
      and (
        (unavailabilities.lunch = true and sc.lunch = true)
        or (unavailabilities.dinner = true and sc.dinner = true)
      )
  )
);

drop policy if exists "unavail_scheduler_all" on public.unavailabilities;
create policy "unavail_scheduler_all" on public.unavailabilities
for all using (public.is_scheduler()) with check (public.is_scheduler());

-- MONTHLY PAYMENTS:
-- Il dipendente può leggere lo stato di pagamento del proprio mese; l'admin gestisce tutto
drop policy if exists "payments_select" on public.monthly_payments;
create policy "payments_select" on public.monthly_payments
for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "payments_admin_all" on public.monthly_payments;
create policy "payments_admin_all" on public.monthly_payments
for all using (public.is_admin()) with check (public.is_admin());

-- Trigger: impedisce di segnare un mese come PAGATO se il dipendente ha ancora
-- turni pianificati senza ore inserite o turni in attesa di approvazione.
create or replace function public.before_payment_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start date;
  v_end date;
  v_pending_cnt int;
  v_missing_cnt int;
begin
  if not coalesce(new.is_paid, false) then
    return new;
  end if;

  v_start := to_date(new.year_month || '-01', 'YYYY-MM-DD');
  v_end := (v_start + interval '1 month - 1 day')::date;

  select count(*) into v_pending_cnt
  from public.shifts s
  where s.user_id = new.user_id
    and s.work_date >= v_start
    and s.work_date <= v_end
    and s.status = 'pending_approval';

  if v_pending_cnt > 0 then
    raise exception 'Impossibile saldare il mese: ci sono % turni ancora in attesa di approvazione.', v_pending_cnt;
  end if;

  select count(*) into v_missing_cnt
  from public.scheduled_shifts sc
  left join public.shifts s
    on s.user_id = sc.user_id
   and s.work_date = sc.work_date
   and s.status <> 'rejected'
  where sc.user_id = new.user_id
    and sc.work_date >= v_start
    and sc.work_date <= v_end
    and sc.is_published = true
    and (
      (sc.lunch = true and (s.lunch_start is null or s.lunch_end is null))
      or (sc.dinner = true and (s.dinner_start is null or s.dinner_end is null))
    );

  if v_missing_cnt > 0 then
    raise exception 'Impossibile saldare il mese: mancano ancora le ore di % turni assegnati.', v_missing_cnt;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_before_payment_write on public.monthly_payments;
create trigger trg_before_payment_write
before insert or update on public.monthly_payments
for each row execute function public.before_payment_write();

-- ============================================================================
-- 8. SCAMBIO TURNI TRA COLLEGHI (SHIFT SWAP AUTOMATICO + AVVISO AL CAPO)
-- Flusso: Dipendente propone -> Collega accetta -> Calendario aggiornato subito
--         + Avviso informativo non bloccante ("Ho visto") ad Admin e Super
-- ============================================================================
create table if not exists public.shift_swaps (
  id uuid primary key default gen_random_uuid(),
  work_date date not null,
  slot text not null check (slot in ('lunch', 'dinner', 'both')),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  target_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending_colleague'
    check (status in ('pending_colleague', 'pending_approval', 'approved', 'rejected', 'cancelled')),
  admin_seen boolean not null default false,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shift_swaps_diff_users check (requester_id <> target_id)
);

alter table public.shift_swaps add column if not exists admin_seen boolean not null default false;
alter table public.shift_swaps add column if not exists counter_work_date date;
alter table public.shift_swaps add column if not exists counter_slot text check (counter_slot in ('lunch', 'dinner', 'both'));
alter table public.shift_swaps add column if not exists req_time_label text not null default '';
alter table public.shift_swaps add column if not exists counter_time_label text not null default '';

create index if not exists idx_shift_swaps_date on public.shift_swaps(work_date);
create index if not exists idx_shift_swaps_status on public.shift_swaps(status);

alter table public.shift_swaps enable row level security;

drop policy if exists "swaps_select" on public.shift_swaps;
create policy "swaps_select" on public.shift_swaps
for select using (
  (public.is_active_user() and (requester_id = auth.uid() or target_id = auth.uid()))
  or public.is_scheduler()
);

-- Inserimenti e aggiornamenti passano dalle RPC dedicate (security definer)
-- così tutti i controlli anti-sovrapposizione, reparto e data futura sono garantiti server-side.
drop policy if exists "swaps_insert" on public.shift_swaps;
drop policy if exists "swaps_update_participant" on public.shift_swaps;

-- RPC: Colleghi attivi dello stesso reparto + stato occupazione per la data scelta
drop function if exists public.get_same_dept_colleagues();
create or replace function public.get_same_dept_colleagues(p_work_date date default null)
returns table (
  id uuid,
  full_name text,
  department text,
  busy_lunch boolean,
  busy_dinner boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dept text;
begin
  select p.department into v_dept
  from public.profiles p
  where p.id = auth.uid() and p.is_active = true;

  if v_dept is null then
    return;
  end if;

  return query
  select
    p.id,
    p.full_name,
    p.department,
    coalesce(sc.lunch, false) as busy_lunch,
    coalesce(sc.dinner, false) as busy_dinner
  from public.profiles p
  left join public.scheduled_shifts sc
    on sc.user_id = p.id
   and p_work_date is not null
   and sc.work_date = p_work_date
   and sc.is_published = true
  where p.is_active = true
    and p.role in ('employee', 'super')
    and p.department = v_dept
    and p.id <> auth.uid()
  order by p.full_name asc;
end;
$$;

-- RPC: Turni pubblicati futuri (o di oggi senza ore) di un collega dello stesso reparto per vero scambio bidirezionale
drop function if exists public.get_colleague_swappable_shifts(uuid);
create or replace function public.get_colleague_swappable_shifts(p_target_id uuid)
returns table (
  work_date date,
  lunch boolean,
  lunch_start time,
  dinner boolean,
  dinner_start time,
  my_lunch boolean,
  my_dinner boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_my_dept text;
  v_tgt_dept text;
begin
  select p.department into v_my_dept from public.profiles p where p.id = auth.uid() and p.is_active = true;
  select p.department into v_tgt_dept from public.profiles p where p.id = p_target_id and p.is_active = true and p.role in ('employee', 'super');
  if v_my_dept is null or v_tgt_dept is null or v_my_dept <> v_tgt_dept or p_target_id = auth.uid() then
    return;
  end if;

  return query
  select
    sc.work_date,
    sc.lunch,
    sc.lunch_start,
    sc.dinner,
    sc.dinner_start,
    coalesce(mysc.lunch, false) as my_lunch,
    coalesce(mysc.dinner, false) as my_dinner
  from public.scheduled_shifts sc
  left join public.scheduled_shifts mysc
    on mysc.user_id = auth.uid()
   and mysc.work_date = sc.work_date
   and mysc.is_published = true
  where sc.user_id = p_target_id
    and sc.is_published = true
    and (sc.lunch = true or sc.dinner = true)
    and sc.work_date >= v_today
    and sc.work_date <= (v_today + 21)
    and not exists (
      select 1 from public.shifts sh
      where sh.work_date = sc.work_date
        and sh.user_id in (auth.uid(), p_target_id)
    )
  order by sc.work_date asc;
end;
$$;

-- RPC: Crea una proposta di scambio (cessione singola o vero scambio 2-way con orari esatti)
drop function if exists public.create_shift_swap(uuid, date, text, text);
drop function if exists public.create_shift_swap(uuid, date, text, text, date, text);
create or replace function public.create_shift_swap(
  p_target_id uuid,
  p_work_date date,
  p_slot text,
  p_note text default '',
  p_counter_work_date date default null,
  p_counter_slot text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_req_prof record;
  v_tgt_prof record;
  v_req_sc record;
  v_tgt_sc record;
  v_tgt_counter_sc record;
  v_req_counter_sc record;
  v_rs record;
  v_def_l text;
  v_def_d text;
  v_move_lunch boolean := p_slot in ('lunch', 'both');
  v_move_dinner boolean := p_slot in ('dinner', 'both');
  v_c_move_lunch boolean := coalesce(p_counter_slot, '') in ('lunch', 'both');
  v_c_move_dinner boolean := coalesce(p_counter_slot, '') in ('dinner', 'both');
  v_req_time_label text := '';
  v_counter_time_label text := '';
  v_new_id uuid;
begin
  if p_slot not in ('lunch', 'dinner', 'both') then
    raise exception 'Slot turno non valido.';
  end if;
  if (p_counter_work_date is null) <> (p_counter_slot is null) then
    raise exception 'Specifica sia data che turno di scambio del collega.';
  end if;
  if p_counter_slot is not null and p_counter_slot not in ('lunch', 'dinner', 'both') then
    raise exception 'Slot turno di contropartita non valido.';
  end if;
  if p_target_id is null or p_target_id = auth.uid() then
    raise exception 'Seleziona un collega valido.';
  end if;
  if p_work_date < v_today then
    raise exception 'Puoi proporre uno scambio solo per turni di oggi o futuri.';
  end if;
  if p_counter_work_date is not null and p_counter_work_date < v_today then
    raise exception 'Il turno di scambio del collega deve essere di oggi o futuro.';
  end if;

  if exists (
    select 1 from public.shifts
    where work_date = p_work_date and user_id in (auth.uid(), p_target_id)
  ) then
    raise exception 'Non puoi scambiare un turno con ore già registrate.';
  end if;
  if p_counter_work_date is not null and exists (
    select 1 from public.shifts
    where work_date = p_counter_work_date and user_id in (auth.uid(), p_target_id)
  ) then
    raise exception 'Ci sono già ore registrate nel giorno di scambio scelto.';
  end if;

  select * into v_req_prof from public.profiles where id = auth.uid() and is_active = true;
  select * into v_tgt_prof from public.profiles where id = p_target_id and is_active = true and role in ('employee', 'super');
  if v_req_prof.id is null or v_tgt_prof.id is null then
    raise exception 'Profilo non valido o non attivo.';
  end if;
  if v_req_prof.department <> v_tgt_prof.department then
    raise exception 'Puoi scambiare turni solo con colleghi dello stesso reparto.';
  end if;

  select * into v_rs from public.restaurant_settings where id = 1;
  if v_req_prof.department = 'sala' then
    v_def_l := coalesce(v_rs.sala_lunch_start, '12:00');
    v_def_d := coalesce(v_rs.sala_dinner_start, '19:00');
  else
    v_def_l := coalesce(v_rs.default_lunch_start, '10:00');
    v_def_d := coalesce(v_rs.default_dinner_start, '18:30');
  end if;

  -- Verifica che il richiedente abbia davvero quel turno pubblicato
  select * into v_req_sc from public.scheduled_shifts
  where user_id = auth.uid() and work_date = p_work_date and is_published = true;
  if v_req_sc.id is null
     or (v_move_lunch and not coalesce(v_req_sc.lunch, false))
     or (v_move_dinner and not coalesce(v_req_sc.dinner, false)) then
    raise exception 'Non risulti in turno nello slot selezionato.';
  end if;

  v_req_time_label := case
    when p_slot = 'both' then coalesce(to_char(v_req_sc.lunch_start, 'HH24:MI'), v_def_l) || ' + ' || coalesce(to_char(v_req_sc.dinner_start, 'HH24:MI'), v_def_d)
    when p_slot = 'lunch' then coalesce(to_char(v_req_sc.lunch_start, 'HH24:MI'), v_def_l)
    else coalesce(to_char(v_req_sc.dinner_start, 'HH24:MI'), v_def_d)
  end;

  -- Controllo sovrapposizione su p_work_date (consentita solo se lo stesso slot viene scambiato in senso opposto sullo stesso giorno!)
  select * into v_tgt_sc from public.scheduled_shifts
  where user_id = p_target_id and work_date = p_work_date and is_published = true;
  if v_move_lunch and coalesce(v_tgt_sc.lunch, false) and not (p_counter_work_date = p_work_date and v_c_move_lunch) then
    raise exception 'Questo collega è già in turno a Pranzo in quella giornata.';
  end if;
  if v_move_dinner and coalesce(v_tgt_sc.dinner, false) and not (p_counter_work_date = p_work_date and v_c_move_dinner) then
    raise exception 'Questo collega è già in turno a Cena in quella giornata.';
  end if;

  -- Verifica eventuale turno di contropartita (scambio bidirezionale 2-way)
  if p_counter_work_date is not null then
    select * into v_tgt_counter_sc from public.scheduled_shifts
    where user_id = p_target_id and work_date = p_counter_work_date and is_published = true;
    if v_tgt_counter_sc.id is null
       or (v_c_move_lunch and not coalesce(v_tgt_counter_sc.lunch, false))
       or (v_c_move_dinner and not coalesce(v_tgt_counter_sc.dinner, false)) then
      raise exception 'Il collega non risulta in turno nella data di scambio selezionata.';
    end if;

    if p_counter_work_date <> p_work_date then
      select * into v_req_counter_sc from public.scheduled_shifts
      where user_id = auth.uid() and work_date = p_counter_work_date and is_published = true;
      if v_c_move_lunch and coalesce(v_req_counter_sc.lunch, false) then
        raise exception 'Sei già in turno a Pranzo nella giornata del collega.';
      end if;
      if v_c_move_dinner and coalesce(v_req_counter_sc.dinner, false) then
        raise exception 'Sei già in turno a Cena nella giornata del collega.';
      end if;
    end if;

    v_counter_time_label := case
      when p_counter_slot = 'both' then coalesce(to_char(v_tgt_counter_sc.lunch_start, 'HH24:MI'), v_def_l) || ' + ' || coalesce(to_char(v_tgt_counter_sc.dinner_start, 'HH24:MI'), v_def_d)
      when p_counter_slot = 'lunch' then coalesce(to_char(v_tgt_counter_sc.lunch_start, 'HH24:MI'), v_def_l)
      else coalesce(to_char(v_tgt_counter_sc.dinner_start, 'HH24:MI'), v_def_d)
    end;
  end if;

  -- Evita duplicati pendenti per lo stesso giorno
  if exists (
    select 1 from public.shift_swaps
    where requester_id = auth.uid()
      and work_date = p_work_date
      and status = 'pending_colleague'
  ) then
    raise exception 'Hai già una proposta di scambio in attesa per questo giorno.';
  end if;

  insert into public.shift_swaps (
    work_date, slot, requester_id, target_id, status, admin_seen, note,
    counter_work_date, counter_slot, req_time_label, counter_time_label
  ) values (
    p_work_date, p_slot, auth.uid(), p_target_id, 'pending_colleague', false, coalesce(trim(p_note), ''),
    p_counter_work_date, p_counter_slot, v_req_time_label, v_counter_time_label
  )
  returning id into v_new_id;

  return v_new_id;
end;
$$;

-- RPC: Risposta allo scambio (accept -> trasferisce 1-way o 2-way mantenendo ORARI ESATTI su pubblicato e bozze!)
create or replace function public.respond_shift_swap(p_swap_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Rome')::date;
  v_swap record;
  v_req_prof record;
  v_tgt_prof record;
  v_req record;
  v_tgt record;
  v_tgt2 record;
  v_req2 record;
  v_move_lunch boolean;
  v_move_dinner boolean;
  v_c_move_lunch boolean;
  v_c_move_dinner boolean;
  v_req_l boolean;
  v_req_ls time;
  v_req_d boolean;
  v_req_ds time;
  v_tgt_l boolean;
  v_tgt_ls time;
  v_tgt_d boolean;
  v_tgt_ds time;
begin
  if p_action not in ('accept', 'reject', 'cancel') then
    raise exception 'Azione non valida.';
  end if;

  select * into v_swap from public.shift_swaps where id = p_swap_id for update;
  if not found then
    raise exception 'Richiesta di scambio non trovata.';
  end if;
  if v_swap.status <> 'pending_colleague' then
    raise exception 'Questa richiesta non è più in attesa di risposta.';
  end if;

  if p_action = 'cancel' then
    if v_swap.requester_id <> auth.uid() then
      raise exception 'Solo chi ha proposto lo scambio può annullarlo.';
    end if;
    update public.shift_swaps set status = 'cancelled', updated_at = now() where id = p_swap_id;
    return;
  end if;

  if v_swap.target_id <> auth.uid() then
    raise exception 'Solo il collega destinatario può rispondere.';
  end if;

  if p_action = 'reject' then
    update public.shift_swaps set status = 'rejected', updated_at = now() where id = p_swap_id;
    return;
  end if;

  -- ACCETTAZIONE AUTOMATICA con tutti i blocchi di sicurezza:
  if v_swap.work_date < v_today or (v_swap.counter_work_date is not null and v_swap.counter_work_date < v_today) then
    raise exception 'Non è possibile accettare uno scambio per un giorno già passato.';
  end if;
  if exists (
    select 1 from public.shifts
    where work_date in (v_swap.work_date, coalesce(v_swap.counter_work_date, v_swap.work_date))
      and user_id in (v_swap.requester_id, v_swap.target_id)
  ) then
    raise exception 'Non è possibile scambiare un turno con ore già registrate.';
  end if;

  select * into v_req_prof from public.profiles where id = v_swap.requester_id and is_active = true;
  select * into v_tgt_prof from public.profiles where id = v_swap.target_id and is_active = true;
  if v_req_prof.id is null or v_tgt_prof.id is null or v_req_prof.department <> v_tgt_prof.department then
    raise exception 'Scambio non più valido (profilo disattivato o reparto diverso).';
  end if;

  v_move_lunch := v_swap.slot in ('lunch', 'both');
  v_move_dinner := v_swap.slot in ('dinner', 'both');
  v_c_move_lunch := coalesce(v_swap.counter_slot, '') in ('lunch', 'both');
  v_c_move_dinner := coalesce(v_swap.counter_slot, '') in ('dinner', 'both');

  -- Verifica turno del richiedente (Leg 1)
  select * into v_req from public.scheduled_shifts
  where user_id = v_swap.requester_id and work_date = v_swap.work_date and is_published = true;
  if v_req.id is null
     or (v_move_lunch and not coalesce(v_req.lunch, false))
     or (v_move_dinner and not coalesce(v_req.dinner, false)) then
    raise exception 'Il turno non è più assegnato al collega (calendario modificato).';
  end if;

  select * into v_tgt from public.scheduled_shifts
  where user_id = v_swap.target_id and work_date = v_swap.work_date;

  -- CASO A: Scambio 2-way sullo STESSO giorno (es. 19:00 <-> 19:30 oppure Pranzo <-> Cena)
  if v_swap.counter_work_date = v_swap.work_date then
    if v_tgt.id is null or not coalesce(v_tgt.is_published, false)
       or (v_c_move_lunch and not coalesce(v_tgt.lunch, false))
       or (v_c_move_dinner and not coalesce(v_tgt.dinner, false)) then
      raise exception 'Il tuo turno di contropartita non è più disponibile (calendario modificato).';
    end if;
    if v_move_lunch and coalesce(v_tgt.lunch, false) and not v_c_move_lunch then
      raise exception 'Sei già in turno a Pranzo in questa giornata!';
    end if;
    if v_move_dinner and coalesce(v_tgt.dinner, false) and not v_c_move_dinner then
      raise exception 'Sei già in turno a Cena in questa giornata!';
    end if;

    v_req_l := coalesce(v_req.lunch, false);   v_req_ls := v_req.lunch_start;
    v_req_d := coalesce(v_req.dinner, false);  v_req_ds := v_req.dinner_start;
    v_tgt_l := coalesce(v_tgt.lunch, false);   v_tgt_ls := v_tgt.lunch_start;
    v_tgt_d := coalesce(v_tgt.dinner, false);  v_tgt_ds := v_tgt.dinner_start;

    if v_move_lunch and v_c_move_lunch then
      v_req_ls := v_tgt.lunch_start; v_tgt_ls := v_req.lunch_start;
    elsif v_move_lunch then
      v_req_l := false; v_req_ls := null; v_tgt_l := true; v_tgt_ls := v_req.lunch_start;
    elsif v_c_move_lunch then
      v_tgt_l := false; v_tgt_ls := null; v_req_l := true; v_req_ls := v_tgt.lunch_start;
    end if;

    if v_move_dinner and v_c_move_dinner then
      v_req_ds := v_tgt.dinner_start; v_tgt_ds := v_req.dinner_start;
    elsif v_move_dinner then
      v_req_d := false; v_req_ds := null; v_tgt_d := true; v_tgt_ds := v_req.dinner_start;
    elsif v_c_move_dinner then
      v_tgt_d := false; v_tgt_ds := null; v_req_d := true; v_req_ds := v_tgt.dinner_start;
    end if;

    update public.scheduled_shifts set
      lunch = v_req_l, lunch_start = v_req_ls, dinner = v_req_d, dinner_start = v_req_ds,
      draft_lunch = case when has_draft then v_req_l else draft_lunch end,
      draft_lunch_start = case when has_draft then v_req_ls else draft_lunch_start end,
      draft_dinner = case when has_draft then v_req_d else draft_dinner end,
      draft_dinner_start = case when has_draft then v_req_ds else draft_dinner_start end,
      is_published = (v_req_l or v_req_d), updated_at = now()
    where id = v_req.id;

    update public.scheduled_shifts set
      lunch = v_tgt_l, lunch_start = v_tgt_ls, dinner = v_tgt_d, dinner_start = v_tgt_ds,
      draft_lunch = case when has_draft then v_tgt_l else draft_lunch end,
      draft_lunch_start = case when has_draft then v_tgt_ls else draft_lunch_start end,
      draft_dinner = case when has_draft then v_tgt_d else draft_dinner end,
      draft_dinner_start = case when has_draft then v_tgt_ds else draft_dinner_start end,
      is_published = (v_tgt_l or v_tgt_d), updated_at = now()
    where id = v_tgt.id;

  else
    -- CASO B: Cessione 1-way oppure Scambio 2-way su GIORNI DIVERSI (es. Oggi 19:00 <-> Domani 19:30)
    if v_move_lunch and coalesce(v_tgt.lunch, false) then
      raise exception 'Sei già in turno a Pranzo in questa giornata!';
    end if;
    if v_move_dinner and coalesce(v_tgt.dinner, false) then
      raise exception 'Sei già in turno a Cena in questa giornata!';
    end if;

    if v_swap.counter_work_date is not null then
      select * into v_tgt2 from public.scheduled_shifts
      where user_id = v_swap.target_id and work_date = v_swap.counter_work_date and is_published = true;
      if v_tgt2.id is null
         or (v_c_move_lunch and not coalesce(v_tgt2.lunch, false))
         or (v_c_move_dinner and not coalesce(v_tgt2.dinner, false)) then
        raise exception 'Il tuo turno di contropartita non è più disponibile (calendario modificato).';
      end if;
      select * into v_req2 from public.scheduled_shifts
      where user_id = v_swap.requester_id and work_date = v_swap.counter_work_date;
      if v_c_move_lunch and coalesce(v_req2.lunch, false) then
        raise exception 'Il collega risulta già in turno a Pranzo nel giorno di contropartita.';
      end if;
      if v_c_move_dinner and coalesce(v_req2.dinner, false) then
        raise exception 'Il collega risulta già in turno a Cena nel giorno di contropartita.';
      end if;
    end if;

    -- LEG 1: Richiedente -> Destinatario su v_swap.work_date (mantenendo orario esatto di v_req!)
    v_req_l := coalesce(v_req.lunch, false) and not v_move_lunch;
    v_req_d := coalesce(v_req.dinner, false) and not v_move_dinner;
    v_req_ls := case when v_req_l then v_req.lunch_start else null end;
    v_req_ds := case when v_req_d then v_req.dinner_start else null end;

    if not v_req_l and not v_req_d and not coalesce(v_req.has_draft, false) then
      delete from public.scheduled_shifts where id = v_req.id;
    else
      update public.scheduled_shifts set
        lunch = v_req_l, lunch_start = v_req_ls, dinner = v_req_d, dinner_start = v_req_ds,
        draft_lunch = case when has_draft then (case when v_move_lunch then false else draft_lunch end) else draft_lunch end,
        draft_lunch_start = case when has_draft then (case when v_move_lunch then null else draft_lunch_start end) else draft_lunch_start end,
        draft_dinner = case when has_draft then (case when v_move_dinner then false else draft_dinner end) else draft_dinner end,
        draft_dinner_start = case when has_draft then (case when v_move_dinner then null else draft_dinner_start end) else draft_dinner_start end,
        is_published = (v_req_l or v_req_d), updated_at = now()
      where id = v_req.id;
    end if;

    v_tgt_l := coalesce(v_tgt.lunch, false) or v_move_lunch;
    v_tgt_d := coalesce(v_tgt.dinner, false) or v_move_dinner;
    v_tgt_ls := case when v_move_lunch then v_req.lunch_start else v_tgt.lunch_start end;
    v_tgt_ds := case when v_move_dinner then v_req.dinner_start else v_tgt.dinner_start end;

    insert into public.scheduled_shifts (
      user_id, work_date, lunch, lunch_start, dinner, dinner_start, is_published, has_draft, updated_at
    ) values (
      v_swap.target_id, v_swap.work_date, v_tgt_l, v_tgt_ls, v_tgt_d, v_tgt_ds, true, false, now()
    )
    on conflict (user_id, work_date) do update set
      lunch = excluded.lunch,
      lunch_start = excluded.lunch_start,
      dinner = excluded.dinner,
      dinner_start = excluded.dinner_start,
      draft_lunch = case when public.scheduled_shifts.has_draft then (coalesce(public.scheduled_shifts.draft_lunch, false) or v_move_lunch) else public.scheduled_shifts.draft_lunch end,
      draft_lunch_start = case when public.scheduled_shifts.has_draft then (case when v_move_lunch then v_req.lunch_start else public.scheduled_shifts.draft_lunch_start end) else public.scheduled_shifts.draft_lunch_start end,
      draft_dinner = case when public.scheduled_shifts.has_draft then (coalesce(public.scheduled_shifts.draft_dinner, false) or v_move_dinner) else public.scheduled_shifts.draft_dinner end,
      draft_dinner_start = case when public.scheduled_shifts.has_draft then (case when v_move_dinner then v_req.dinner_start else public.scheduled_shifts.draft_dinner_start end) else public.scheduled_shifts.draft_dinner_start end,
      is_published = true,
      updated_at = now();

    -- LEG 2 (se 2-way): Destinatario -> Richiedente su v_swap.counter_work_date (mantenendo orario esatto di v_tgt2!)
    if v_swap.counter_work_date is not null then
      v_tgt_l := coalesce(v_tgt2.lunch, false) and not v_c_move_lunch;
      v_tgt_d := coalesce(v_tgt2.dinner, false) and not v_c_move_dinner;
      v_tgt_ls := case when v_tgt_l then v_tgt2.lunch_start else null end;
      v_tgt_ds := case when v_tgt_d then v_tgt2.dinner_start else null end;

      if not v_tgt_l and not v_tgt_d and not coalesce(v_tgt2.has_draft, false) then
        delete from public.scheduled_shifts where id = v_tgt2.id;
      else
        update public.scheduled_shifts set
          lunch = v_tgt_l, lunch_start = v_tgt_ls, dinner = v_tgt_d, dinner_start = v_tgt_ds,
          draft_lunch = case when has_draft then (case when v_c_move_lunch then false else draft_lunch end) else draft_lunch end,
          draft_lunch_start = case when has_draft then (case when v_c_move_lunch then null else draft_lunch_start end) else draft_lunch_start end,
          draft_dinner = case when has_draft then (case when v_c_move_dinner then false else draft_dinner end) else draft_dinner end,
          draft_dinner_start = case when has_draft then (case when v_c_move_dinner then null else draft_dinner_start end) else draft_dinner_start end,
          is_published = (v_tgt_l or v_tgt_d), updated_at = now()
        where id = v_tgt2.id;
      end if;

      v_req_l := coalesce(v_req2.lunch, false) or v_c_move_lunch;
      v_req_d := coalesce(v_req2.dinner, false) or v_c_move_dinner;
      v_req_ls := case when v_c_move_lunch then v_tgt2.lunch_start else v_req2.lunch_start end;
      v_req_ds := case when v_c_move_dinner then v_tgt2.dinner_start else v_req2.dinner_start end;

      insert into public.scheduled_shifts (
        user_id, work_date, lunch, lunch_start, dinner, dinner_start, is_published, has_draft, updated_at
      ) values (
        v_swap.requester_id, v_swap.counter_work_date, v_req_l, v_req_ls, v_req_d, v_req_ds, true, false, now()
      )
      on conflict (user_id, work_date) do update set
        lunch = excluded.lunch,
        lunch_start = excluded.lunch_start,
        dinner = excluded.dinner,
        dinner_start = excluded.dinner_start,
        draft_lunch = case when public.scheduled_shifts.has_draft then (coalesce(public.scheduled_shifts.draft_lunch, false) or v_c_move_lunch) else public.scheduled_shifts.draft_lunch end,
        draft_lunch_start = case when public.scheduled_shifts.has_draft then (case when v_c_move_lunch then v_tgt2.lunch_start else public.scheduled_shifts.draft_lunch_start end) else public.scheduled_shifts.draft_lunch_start end,
        draft_dinner = case when public.scheduled_shifts.has_draft then (coalesce(public.scheduled_shifts.draft_dinner, false) or v_c_move_dinner) else public.scheduled_shifts.draft_dinner end,
        draft_dinner_start = case when public.scheduled_shifts.has_draft then (case when v_c_move_dinner then v_tgt2.dinner_start else public.scheduled_shifts.draft_dinner_start end) else public.scheduled_shifts.draft_dinner_start end,
        is_published = true,
        updated_at = now();
    end if;
  end if;

  update public.shift_swaps
  set status = 'approved', admin_seen = false, updated_at = now()
  where id = p_swap_id;
end;
$$;

-- RPC: Scambi in cui l'utente corrente è coinvolto (con nomi leggibili e contropartita/orari)
drop function if exists public.get_my_shift_swaps();
create or replace function public.get_my_shift_swaps()
returns table (
  id uuid,
  work_date date,
  slot text,
  counter_work_date date,
  counter_slot text,
  req_time_label text,
  counter_time_label text,
  requester_id uuid,
  requester_name text,
  target_id uuid,
  target_name text,
  department text,
  status text,
  note text,
  created_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select
    s.id, s.work_date, s.slot,
    s.counter_work_date, s.counter_slot,
    s.req_time_label, s.counter_time_label,
    s.requester_id, pr.full_name as requester_name,
    s.target_id, pt.full_name as target_name,
    pr.department,
    s.status, s.note, s.created_at
  from public.shift_swaps s
  join public.profiles pr on pr.id = s.requester_id
  join public.profiles pt on pt.id = s.target_id
  where (s.requester_id = auth.uid() or s.target_id = auth.uid())
    and s.work_date >= ((now() at time zone 'Europe/Rome')::date - 7)
  order by s.work_date asc, s.created_at desc;
$$;

-- RPC: Notifiche informative ad Admin/Super degli scambi già avvenuti automaticamente
drop function if exists public.get_pending_approval_swaps();
drop function if exists public.review_shift_swap(uuid, boolean);
drop function if exists public.get_unseen_approved_swaps();

create or replace function public.get_unseen_approved_swaps()
returns table (
  id uuid,
  work_date date,
  slot text,
  counter_work_date date,
  counter_slot text,
  req_time_label text,
  counter_time_label text,
  requester_id uuid,
  requester_name text,
  target_id uuid,
  target_name text,
  department text,
  status text,
  note text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Solo Capo o Super possono vedere gli avvisi di scambio.';
  end if;

  return query
  select
    s.id, s.work_date, s.slot,
    s.counter_work_date, s.counter_slot,
    s.req_time_label, s.counter_time_label,
    s.requester_id, pr.full_name as requester_name,
    s.target_id, pt.full_name as target_name,
    pr.department,
    s.status, s.note, s.created_at
  from public.shift_swaps s
  join public.profiles pr on pr.id = s.requester_id
  join public.profiles pt on pt.id = s.target_id
  where s.status = 'approved'
    and s.admin_seen = false
  order by s.work_date asc, s.updated_at desc;
end;
$$;

-- RPC: Admin/Super segna come letto l'avviso di scambio ("Ho visto")
create or replace function public.dismiss_approved_swap(p_swap_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_scheduler() then
    raise exception 'Non autorizzato.';
  end if;

  update public.shift_swaps
  set admin_seen = true, updated_at = now()
  where id = p_swap_id and status = 'approved';
end;
$$;

-- ============================================================================
-- 9. IMPOSTAZIONI RISTORANTE (Orari predefiniti + Chiusure Pranzo/Cena)
-- ============================================================================
create table if not exists public.restaurant_settings (
  id int primary key default 1 check (id = 1),
  default_lunch_start text not null default '10:00',
  default_dinner_start text not null default '18:30',
  sala_lunch_start text not null default '12:00',
  sala_dinner_start text not null default '19:00',
  closed_slots jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.restaurant_settings add column if not exists sala_lunch_start text not null default '12:00';
alter table public.restaurant_settings add column if not exists sala_dinner_start text not null default '19:00';

insert into public.restaurant_settings (id) values (1) on conflict (id) do nothing;

alter table public.restaurant_settings enable row level security;

drop policy if exists "restaurant_settings_select" on public.restaurant_settings;
create policy "restaurant_settings_select" on public.restaurant_settings
for select using (public.is_active_user());

drop policy if exists "restaurant_settings_admin_write" on public.restaurant_settings;
create policy "restaurant_settings_admin_write" on public.restaurant_settings
for all using (public.is_admin()) with check (public.is_admin());

-- ============================================================================
-- 10. REGISTRO ATTIVITÀ SENSIBILI (AUDIT LOG — visibile solo al Capo)
-- ============================================================================
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_name text not null default '',
  action text not null,
  details text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created on public.audit_logs(created_at desc);

alter table public.audit_logs enable row level security;

drop policy if exists "audit_logs_admin_select" on public.audit_logs;
create policy "audit_logs_admin_select" on public.audit_logs
for select using (public.is_admin());

-- RPC sicura: registra un evento usando sempre auth.uid() come attore (non falsificabile)
create or replace function public.log_audit_event(p_action text, p_details text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if auth.uid() is null then return; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.audit_logs (actor_id, actor_name, action, details)
  values (auth.uid(), coalesce(v_name, 'Utente'), left(trim(p_action), 80), left(trim(coalesce(p_details, '')), 240));
end;
$$;

-- RPC sicura: ogni dipendente attivo può salvare solo le proprie indisponibilità fisse settimanali
create or replace function public.set_my_weekly_unavail(p_weekly_unavail jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_active_user() then
    raise exception 'Non autorizzato.';
  end if;
  update public.profiles
  set weekly_unavail = coalesce(p_weekly_unavail, '{}'::jsonb)
  where id = auth.uid();
end;
$$;
