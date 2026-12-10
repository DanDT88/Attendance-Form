-- Annual leave starts again every year.
--
-- Unused annual leave no longer carries over: on 1 January everyone starts the
-- year with that month's days only (1.25 for 15 a year). Each year's leave is
-- its own: leave in a year counts against that year's days, so January leave
-- booked in December does not come off December's balance.
--
-- An opening balance entered for someone who already worked here counts in the
-- year of its opening date only.
--
-- Because each year is counted on its own, one annual leave request cannot run
-- over New Year: it is booked as two requests.

-- The day on which to read the balance that leave on p_day comes out of:
-- today for leave this year, 1 January for leave in a later year (what someone
-- has on the first day of that year, as today is "so far" for this year), and
-- 31 December for leave in an earlier year.
create function private.balance_date(p_day date, p_today date default null)
returns date
language sql
stable
set search_path = public, pg_temp
as $$
  select case
    when p_day is null or extract(year from p_day) = extract(year from t.today) then t.today
    when p_day > t.today then make_date(extract(year from p_day)::int, 1, 1)
    else make_date(extract(year from p_day)::int, 12, 31)
  end
  from (select coalesce(p_today, public.sast_today()) as today) t
$$;

-- The balances lose carried_over and gain brought_in and booked_later, so the
-- function is replaced (and get_balances and team_overview, which return them).
drop function public.team_overview();
drop function public.get_balances(uuid);
drop function private.balances(uuid, date);

-- Leave balances of one person on p_today, one row per leave type.
--
--   annual  The year of p_today only: brought_in (an opening balance entered
--           this year) + credited (months_credited x accrual_per_month) +
--           adjusted (by directors this year) - taken (approved leave this
--           year, including leave booked ahead). pending is the leave this
--           year still waiting for a decision. booked_later is leave approved
--           or waiting in later years, which comes out of those years' days.
--   sick    30 days per 36-month cycle from the start date; in the first six
--           months 1 day for every 26 days worked.
--   family  3 days per 12-month cycle from the start date, after 4 months.
--
-- For sick and family leave, credited includes adjustments, and the opening
-- balance replaces the entitlement in the cycle that holds the opening date.
create function private.balances(p_user uuid, p_today date default null)
returns table (
  leave_type public.leave_type,
  available numeric,
  pending numeric,
  taken numeric,
  credited numeric,
  period_start date,
  period_end date,
  accrual_per_month numeric,
  brought_in numeric,
  months_credited int,
  adjusted numeric,
  booked_later numeric
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  p public.profiles;
  s public.settings;
  v_today date := coalesce(p_today, public.sast_today());
  v_opening date;
  v_year_start date;
  v_year_end date;
  v_from date;
  v_rate numeric;
  v_brought numeric;
  v_months int;
  v_cycle_start date;
  v_cycle_end date;
  v_window date;
  v_amount numeric;
  v_adjust numeric;
  v_type public.leave_type;
  v_opening_amount numeric;
  v_entitlement numeric;
begin
  select * into p from public.profiles where id = p_user;
  if p.id is null then
    return;
  end if;
  select * into s from public.settings limit 1;
  v_opening := p.opening_date;

  -- Annual leave: this calendar year only.
  v_year_start := make_date(extract(year from v_today)::int, 1, 1);
  v_year_end := make_date(extract(year from v_today)::int, 12, 31);
  v_from := greatest(v_year_start, v_opening);
  v_rate := p.annual_days_per_year / 12;
  v_brought := case when v_opening between v_year_start and v_year_end then p.opening_annual else 0 end;

  select coalesce(sum(a.days), 0) into v_adjust
  from public.leave_adjustments a
  where a.user_id = p.id and a.leave_type = 'annual'
    and a.effective_date between v_from and v_year_end;
  select
    coalesce(sum(r.days) filter (where r.status = 'approved' and r.start_date <= v_year_end), 0),
    coalesce(sum(r.days) filter (where r.status = 'pending' and r.start_date <= v_year_end), 0),
    coalesce(sum(r.days) filter (where r.status in ('approved', 'pending') and r.start_date > v_year_end), 0)
  into taken, pending, booked_later
  from public.leave_requests r
  where r.user_id = p.id and r.leave_type = 'annual' and r.start_date >= v_from;

  v_months := private.annual_credits(p.start_date, v_opening, v_from, v_today);
  leave_type := 'annual';
  accrual_per_month := round(v_rate, 4);
  months_credited := v_months;
  brought_in := round(v_brought, 2);
  credited := round(v_rate * v_months, 2);
  adjusted := v_adjust;
  available := round(v_brought + v_rate * v_months + v_adjust - taken, 2);
  period_start := v_from;
  period_end := v_year_end;
  return next;

  -- Sick and family responsibility leave: fixed cycles from the start date.
  foreach v_type in array array['sick', 'family']::public.leave_type[] loop
    v_months := private.whole_months(p.start_date, v_today);
    if v_type = 'sick' then
      v_cycle_start := (p.start_date + make_interval(months => (v_months / 36) * 36))::date;
      v_cycle_end := (v_cycle_start + interval '36 months')::date - 1;
      if v_today < (p.start_date + interval '6 months')::date then
        v_entitlement := floor(public.working_days_in(p.start_date, v_today) / 26.0);
      else
        v_entitlement := s.sick_days_per_cycle;
      end if;
      v_opening_amount := p.opening_sick;
    else
      v_cycle_start := (p.start_date + make_interval(months => (v_months / 12) * 12))::date;
      v_cycle_end := (v_cycle_start + interval '12 months')::date - 1;
      if v_today < (p.start_date + interval '4 months')::date then
        v_entitlement := 0;
      else
        v_entitlement := s.family_days_per_year;
      end if;
      v_opening_amount := p.opening_family;
    end if;

    if v_opening_amount is not null and v_opening >= v_cycle_start then
      v_amount := v_opening_amount;
      v_window := v_opening;
    else
      v_amount := v_entitlement;
      v_window := v_cycle_start;
    end if;

    select coalesce(sum(a.days), 0) into v_adjust
    from public.leave_adjustments a
    where a.user_id = p.id and a.leave_type = v_type
      and a.effective_date between v_window and v_cycle_end;

    leave_type := v_type;
    accrual_per_month := null;
    months_credited := null;
    brought_in := null;
    adjusted := null;
    booked_later := null;
    credited := v_amount + v_adjust;
    select
      coalesce(sum(r.days) filter (where r.status = 'approved'), 0),
      coalesce(sum(r.days) filter (where r.status = 'pending'), 0)
    into taken, pending
    from public.leave_requests r
    where r.user_id = p.id and r.leave_type = v_type
      and r.start_date between v_window and v_cycle_end;
    available := credited - taken;
    period_start := v_cycle_start;
    period_end := v_cycle_end;
    return next;
  end loop;
end
$$;

create function public.get_balances(p_user uuid default null)
returns table (
  leave_type public.leave_type,
  available numeric,
  pending numeric,
  taken numeric,
  credited numeric,
  period_start date,
  period_end date,
  accrual_per_month numeric,
  brought_in numeric,
  months_credited int,
  adjusted numeric,
  booked_later numeric
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
begin
  if p_user is not null and p_user <> v_me.id
     and v_me.role not in ('director', 'admin') then
    raise exception 'You can only see your own leave.' using errcode = '42501';
  end if;
  return query select * from private.balances(coalesce(p_user, v_me.id));
end
$$;

-- Everyone who takes leave, with balances. For directors. annual_next_* is
-- next year's annual leave as at 1 January, for requests in next year.
create function public.team_overview()
returns table (
  user_id uuid,
  full_name text,
  email text,
  job_title text,
  role public.app_role,
  start_date date,
  annual_available numeric,
  annual_pending numeric,
  annual_next_available numeric,
  annual_next_pending numeric,
  family_available numeric,
  family_pending numeric,
  sick_available numeric,
  pending_requests int,
  away_today boolean,
  next_leave_start date
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_today date := public.sast_today();
  v_next_year date := make_date(extract(year from v_today)::int + 1, 1, 1);
begin
  if v_me.role <> 'director' then
    raise exception 'Only directors can see the team.' using errcode = '42501';
  end if;

  return query
  select
    p.id, p.full_name, p.email, p.job_title, p.role, p.start_date,
    b_annual.available, b_annual.pending,
    b_next.available, b_next.pending,
    b_family.available, b_family.pending,
    b_sick.available,
    (select count(*)::int from public.leave_requests r
      where r.user_id = p.id and r.status = 'pending'),
    exists (select 1 from public.leave_requests r
      where r.user_id = p.id and r.status = 'approved'
        and v_today between r.start_date and r.end_date),
    (select min(r.start_date) from public.leave_requests r
      where r.user_id = p.id and r.status = 'approved' and r.start_date > v_today)
  from public.profiles p
  cross join lateral (select * from private.balances(p.id, v_today) b where b.leave_type = 'annual') b_annual
  cross join lateral (select * from private.balances(p.id, v_next_year) b where b.leave_type = 'annual') b_next
  cross join lateral (select * from private.balances(p.id, v_today) b where b.leave_type = 'family') b_family
  cross join lateral (select * from private.balances(p.id, v_today) b where b.leave_type = 'sick') b_sick
  where p.active and p.has_leave
  order by p.full_name;
end
$$;

-- As before, plus: annual leave cannot run over New Year.
create or replace function private.check_period(
  p_user uuid,
  p_type public.leave_type,
  p_start date,
  p_end date,
  p_start_half boolean,
  p_end_half boolean,
  p_ignore uuid default null
)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_days numeric;
  v_today date := public.sast_today();
  v_clash public.leave_requests;
begin
  v_days := public.count_leave_days(p_start, p_end, p_start_half, p_end_half);

  if p_type = 'sick' then
    if p_start > v_today then
      raise exception 'Sick leave is recorded once you are off sick, so it cannot start after today.';
    end if;
    if p_end > v_today + 14 then
      raise exception 'The end date can be at most two weeks from today.';
    end if;
    if p_start < v_today - 180 then
      raise exception 'Sick leave can be recorded up to six months back.';
    end if;
  else
    if p_start < v_today - 60 then
      raise exception 'The start date is more than 60 days ago.';
    end if;
    if p_start > v_today + 548 then
      raise exception 'Leave can be requested up to 18 months ahead.';
    end if;
  end if;

  if p_type = 'annual' and extract(year from p_start) <> extract(year from p_end) then
    raise exception 'Annual leave starts again on 1 January, so book this as two requests: one that ends by 31 December and one that starts in January.';
  end if;

  v_clash := private.find_overlap(p_user, p_start, p_end, p_start_half, p_end_half, p_ignore);
  if v_clash.id is not null then
    raise exception 'This overlaps % already booked for %.',
      lower(private.type_label(v_clash.leave_type)),
      private.period_label(v_clash.start_date, v_clash.end_date, v_clash.start_half, v_clash.end_half);
  end if;

  return v_days;
end
$$;

-- Live check for the request form: how many days, and is anything wrong?
-- Never raises; returns {"ok": false, "message": ...} instead. For annual
-- leave, available and pending are those of the year the leave is in, as at
-- balance_on (see private.balance_date), and year says which year that is.
create or replace function public.preview_leave(
  p_leave_type public.leave_type,
  p_start_date date,
  p_end_date date,
  p_start_half boolean default false,
  p_end_half boolean default false,
  p_user uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_user uuid := coalesce(p_user, v_me.id);
  v_days numeric;
  v_balance record;
  v_holidays jsonb;
  v_on date := public.sast_today();
  v_year jsonb := '{}';
begin
  if v_user <> v_me.id and v_me.role <> 'director' then
    raise exception 'You can only book your own leave.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('day', h.day, 'name', h.name) order by h.day), '[]')
  into v_holidays
  from public.public_holidays(p_start_date, p_end_date) h
  where p_start_date is not null and p_end_date is not null and p_end_date >= p_start_date;

  if p_leave_type = 'annual' then
    v_on := private.balance_date(p_start_date);
    v_year := jsonb_build_object('year', extract(year from v_on)::int, 'balance_on', v_on);
  end if;
  select * into v_balance from private.balances(v_user, v_on) b where b.leave_type = p_leave_type;

  begin
    v_days := private.check_period(v_user, p_leave_type, p_start_date, p_end_date,
      coalesce(p_start_half, false), coalesce(p_end_half, false));
  exception when raise_exception then
    return jsonb_build_object(
      'ok', false, 'message', sqlerrm, 'holidays', v_holidays,
      'available', v_balance.available, 'pending', v_balance.pending
    ) || v_year;
  end;

  return jsonb_build_object(
    'ok', true, 'days', v_days, 'holidays', v_holidays,
    'available', v_balance.available, 'pending', v_balance.pending
  ) || v_year;
end
$$;

-- As before, but the directors are told the balance of the year the leave is
-- in.
create or replace function public.request_leave(
  p_leave_type public.leave_type,
  p_start_date date,
  p_end_date date,
  p_start_half boolean default false,
  p_end_half boolean default false,
  p_reason text default null,
  p_id uuid default null,
  p_files jsonb default '[]'
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_days numeric;
  v_request public.leave_requests;
  v_reason text := nullif(trim(p_reason), '');
  v_balance record;
  v_files uuid[];
  v_today date := public.sast_today();
  v_on date := v_today;
  v_which text := '';
begin
  if not v_me.has_leave then
    raise exception 'Your account does not have leave.';
  end if;
  if p_leave_type = 'sick' then
    raise exception 'Sick leave is not requested; record it with "Record sick leave".';
  end if;
  if p_leave_type = 'family' and v_reason is null then
    raise exception 'Please say what the family responsibility leave is for.';
  end if;

  v_days := private.check_period(v_me.id, p_leave_type, p_start_date, p_end_date,
    coalesce(p_start_half, false), coalesce(p_end_half, false));

  insert into public.leave_requests (
    id, user_id, leave_type, start_date, end_date, start_half, end_half,
    days, reason, status, created_by
  ) values (
    coalesce(p_id, gen_random_uuid()), v_me.id, p_leave_type, p_start_date, p_end_date,
    coalesce(p_start_half, false), coalesce(p_end_half, false),
    v_days, v_reason, 'pending', v_me.id
  )
  returning * into v_request;

  v_files := private.attach_files(v_request, p_files, v_me.id);

  if p_leave_type = 'annual' then
    v_on := private.balance_date(p_start_date, v_today);
    if v_on > v_today then
      v_which := ' of their ' || extract(year from v_on) || ' leave, as at 1 January';
    elsif v_on < v_today then
      v_which := ' of their ' || extract(year from v_on) || ' leave';
    end if;
  end if;
  select * into v_balance from private.balances(v_me.id, v_on) b where b.leave_type = p_leave_type;

  perform private.notify_directors(
    v_me.id,
    'request_submitted',
    'Leave request from ' || v_me.full_name,
    v_me.full_name || ' asked for ' || lower(private.type_label(p_leave_type)) || ': '
      || private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half)
      || ' (' || private.days_label(v_days) || ').'
      || coalesce(E'\nReason: ' || v_reason, '')
      || E'\nAvailable before this request: ' || private.days_label(v_balance.available) || v_which
      || case when v_balance.pending > v_days
           then ' (' || private.days_label(v_balance.pending) || ' pending in total)' else '' end
      || '.',
    v_request.id,
    v_files
  );

  return v_request.id;
end
$$;

-- New functions start executable by everyone: put back the rules of
-- 20261209000500_security.sql.
revoke execute on function private.balance_date(date, date) from public, anon, authenticated;
revoke execute on function private.balances(uuid, date) from public, anon, authenticated;
revoke execute on function public.get_balances(uuid) from public, anon;
grant execute on function public.get_balances(uuid) to authenticated, service_role;
revoke execute on function public.team_overview() from public, anon;
grant execute on function public.team_overview() to authenticated, service_role;
