-- Prop Leave: tables, roles and small helpers.
--
-- Everything the app writes goes through the functions in the later migrations
-- (request_leave, decide_leave, ...), which check who is asking. Tables are only
-- readable from the app, and only the rows each person may see (row level
-- security, set up in 20261209000500_security.sql).

-- Functions that are not part of the API live here. The schema is not exposed by
-- the Supabase REST API.
create schema if not exists private;

create type public.app_role as enum ('user', 'director', 'admin');
create type public.leave_type as enum ('annual', 'family', 'sick');
create type public.leave_status as enum ('pending', 'approved', 'rejected', 'cancelled');

-- Today's date in South Africa. The server clock runs on UTC, so between
-- midnight and 02:00 SAST "current_date" would still be yesterday.
create function public.sast_today()
returns date
language sql
stable
set search_path = public, pg_temp
as $$
  select (now() at time zone 'Africa/Johannesburg')::date
$$;

-- One row of company-wide settings.
create table public.settings (
  id boolean primary key default true check (id),
  company_name text not null default 'Propeller Centre',
  -- ISO weekdays (1 = Monday ... 7 = Sunday) that count as working days.
  working_days smallint[] not null default '{1,2,3,4,5}',
  -- New employees get this many days of annual leave a year, earned monthly.
  -- BCEA minimum: 21 consecutive days, which is 15 working days on a 5-day week.
  default_annual_days numeric(5, 2) not null default 15,
  -- BCEA: 3 days per annual cycle.
  family_days_per_year numeric(5, 2) not null default 3,
  -- BCEA: the days you would work in 6 weeks, per 36-month cycle (30 on a 5-day week).
  sick_days_per_cycle numeric(5, 2) not null default 30,
  updated_at timestamptz not null default now(),
  constraint settings_working_days_valid check (
    cardinality(working_days) between 1 and 7
    and working_days <@ '{1,2,3,4,5,6,7}'::smallint[]
  ),
  constraint settings_days_valid check (
    default_annual_days between 0 and 60
    and family_days_per_year between 0 and 30
    and sick_days_per_cycle between 0 and 120
  )
);

insert into public.settings default values;

-- Public holidays the government declares for one year only (election days and
-- the like). The regular South African holidays are worked out in
-- public.public_holidays() and need no entry here.
create table public.extra_holidays (
  day date primary key,
  name text not null check (length(trim(name)) between 1 and 80),
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null check (length(trim(full_name)) between 1 and 120),
  role public.app_role not null default 'user',
  job_title text check (length(job_title) <= 120),
  -- False for accounts that do not take leave, such as an outside administrator.
  has_leave boolean not null default true,
  -- Employment start date: drives the sick leave (36 months) and family
  -- responsibility (12 months) cycles.
  start_date date not null,
  annual_days_per_year numeric(5, 2) not null default 15
    check (annual_days_per_year between 0 and 60),
  -- Balances as at opening_date, for people who already worked here when Prop
  -- Leave started. For a new employee opening_date is their start date, annual
  -- starts at 0 and family/sick are null, meaning "the full entitlement".
  opening_date date not null,
  opening_annual numeric(6, 2) not null default 0,
  opening_family numeric(6, 2),
  opening_sick numeric(6, 2),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_opening_after_start check (opening_date >= start_date),
  constraint profiles_opening_sane check (
    opening_annual between -100 and 200
    and (opening_family is null or opening_family between -30 and 30)
    and (opening_sick is null or opening_sick between -120 and 120)
  )
);

create unique index profiles_email_key on public.profiles (lower(email));

create table public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  leave_type public.leave_type not null,
  start_date date not null,
  end_date date not null,
  -- start_half: only the afternoon of the first day is taken.
  -- end_half: only the morning of the last day is taken.
  -- On a one-day request exactly one of them may be set (afternoon or morning).
  start_half boolean not null default false,
  end_half boolean not null default false,
  -- Working days, worked out by the server (weekends and public holidays excluded).
  days numeric(5, 1) not null check (days > 0),
  reason text check (length(reason) <= 1000),
  status public.leave_status not null default 'pending',
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text check (length(decision_note) <= 1000),
  cancelled_by uuid references public.profiles (id) on delete set null,
  cancelled_at timestamptz,
  cancel_note text check (length(cancel_note) <= 1000),
  -- Who entered it: the employee, or a director recording sick leave for them.
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leave_requests_dates check (end_date >= start_date),
  constraint leave_requests_half_day check (
    not (start_date = end_date and start_half and end_half)
  )
);

create index leave_requests_user_idx on public.leave_requests (user_id, start_date);
create index leave_requests_pending_idx on public.leave_requests (created_at)
  where status = 'pending';

-- Doctor's notes and other proof, stored in the private "leave-files" bucket
-- under <employee id>/<request id>/<file>.
create table public.leave_attachments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.leave_requests (id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (length(file_name) between 1 and 200),
  mime_type text not null,
  size_bytes bigint not null,
  uploaded_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index leave_attachments_request_idx on public.leave_attachments (request_id);

-- Corrections by a director or the administrator: carried-over days, days
-- forfeited, a mistake put right. Positive adds days, negative removes them.
create table public.leave_adjustments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  leave_type public.leave_type not null,
  days numeric(6, 2) not null check (days <> 0 and days between -100 and 100),
  reason text not null check (length(trim(reason)) between 1 and 500),
  effective_date date not null default public.sast_today(),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index leave_adjustments_user_idx on public.leave_adjustments (user_id, leave_type);

-- In-app notifications. Each row is also sent by email and web push by the
-- "notify" edge function; the *_status columns track that delivery.
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  -- Path inside the app, e.g. /requests/<id>.
  link text,
  request_id uuid references public.leave_requests (id) on delete cascade,
  -- Files to attach to the email (a doctor's note for the directors).
  attachment_ids uuid[] not null default '{}',
  read_at timestamptz,
  created_at timestamptz not null default now(),
  email_status text not null default 'pending'
    check (email_status in ('pending', 'sent', 'failed', 'skipped')),
  push_status text not null default 'pending'
    check (push_status in ('pending', 'sent', 'failed', 'skipped')),
  delivery_attempts smallint not null default 0,
  claimed_at timestamptz,
  last_error text
);

create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_undelivered_idx on public.notifications (created_at)
  where email_status in ('pending', 'failed') or push_status in ('pending', 'failed');

-- Browsers and phones that asked for push notifications.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Settings the database itself needs (the address of the notify function and
-- its shared secret). Not reachable through the API.
create table private.config (
  key text primary key,
  value text not null
);

-- ---------------------------------------------------------------------------
-- Who is asking
-- ---------------------------------------------------------------------------

-- The caller's profile; refuses people who are signed out or deactivated.
create function private.me()
returns public.profiles
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v public.profiles;
begin
  select * into v from public.profiles p where p.id = auth.uid();
  if v.id is null then
    raise exception 'You are not signed in, or your account has not been set up.'
      using errcode = '28000';
  end if;
  if not v.active then
    raise exception 'Your account has been deactivated.' using errcode = '28000';
  end if;
  return v;
end
$$;

create function private.is_director()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active and role = 'director'
  )
$$;

create function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active and role = 'admin'
  )
$$;

-- ---------------------------------------------------------------------------
-- Guards on profiles
-- ---------------------------------------------------------------------------

create function private.profiles_before_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.email := lower(trim(new.email));
  new.full_name := trim(new.full_name);
  new.job_title := nullif(trim(new.job_title), '');
  if tg_op = 'UPDATE' then
    -- auth.uid() is null when the edge function works with the service key.
    if auth.uid() is not null and old.id = auth.uid() then
      if new.role is distinct from old.role then
        raise exception 'You cannot change your own role.';
      end if;
      if new.active is distinct from old.active then
        raise exception 'You cannot deactivate your own account.';
      end if;
    end if;
    new.updated_at := now();
  end if;
  return new;
end
$$;

create trigger profiles_before_write
before insert or update on public.profiles
for each row execute function private.profiles_before_write();

-- Never leave the company without an active administrator.
create function private.profiles_keep_an_admin()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.role = 'admin' and old.active
     and not exists (select 1 from public.profiles where role = 'admin' and active) then
    raise exception 'Prop Leave needs at least one active administrator.';
  end if;
  return null;
end
$$;

create constraint trigger profiles_keep_an_admin
after update or delete on public.profiles
deferrable initially immediate
for each row execute function private.profiles_keep_an_admin();

create function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger leave_requests_touch
before update on public.leave_requests
for each row execute function private.touch_updated_at();

create trigger settings_touch
before update on public.settings
for each row execute function private.touch_updated_at();

-- Creates the profile for the first administrator. Run once in the Supabase SQL
-- editor after adding the user under Authentication > Users:
--   select private.bootstrap_admin('you@example.com', 'Your Name');
create function private.bootstrap_admin(p_email text, p_full_name text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  select id into v_id from auth.users where lower(email) = lower(trim(p_email));
  if v_id is null then
    raise exception 'No user with email % under Authentication > Users. Add the user first.', p_email;
  end if;
  insert into public.profiles (id, email, full_name, role, has_leave, start_date, opening_date)
  values (v_id, p_email, p_full_name, 'admin', false, public.sast_today(), public.sast_today())
  on conflict (id) do update set role = 'admin', active = true;
  return v_id;
end
$$;
