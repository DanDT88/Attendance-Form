-- Prop Leave: public holidays, working days and leave balances.

-- Easter Sunday (Gregorian calendar, the "anonymous" algorithm).
create function public.easter_sunday(p_year int)
returns date
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  a int := p_year % 19;
  b int := p_year / 100;
  c int := p_year % 100;
  d int := b / 4;
  e int := b % 4;
  f int := (b + 8) / 25;
  g int := (b - f + 1) / 3;
  h int := (19 * a + b - d - g + 15) % 30;
  i int := c / 4;
  k int := c % 4;
  l int := (32 + 2 * e + 2 * i - h - k) % 7;
  m int := (a + 11 * h + 22 * l) / 451;
  n int := h + l - 7 * m + 114;
begin
  return make_date(p_year, n / 31, n % 31 + 1);
end
$$;

-- South African public holidays between two dates (Public Holidays Act 36 of
-- 1994): the twelve fixed and Easter holidays, the Monday after any that falls
-- on a Sunday, and the one-off days in public.extra_holidays.
create function public.public_holidays(p_from date, p_to date)
returns table (day date, name text)
language sql
stable
set search_path = public, pg_temp
as $$
  with years as (
    select generate_series(
      extract(year from p_from)::int,
      extract(year from p_to)::int
    ) as y
  ),
  base as (
    select make_date(years.y, f.m, f.d) as day, f.name
    from years
    cross join (values
      (1, 1, 'New Year''s Day'),
      (3, 21, 'Human Rights Day'),
      (4, 27, 'Freedom Day'),
      (5, 1, 'Workers'' Day'),
      (6, 16, 'Youth Day'),
      (8, 9, 'National Women''s Day'),
      (9, 24, 'Heritage Day'),
      (12, 16, 'Day of Reconciliation'),
      (12, 25, 'Christmas Day'),
      (12, 26, 'Day of Goodwill')
    ) as f (m, d, name)
    union all
    select public.easter_sunday(years.y) - 2, 'Good Friday' from years
    union all
    select public.easter_sunday(years.y) + 1, 'Family Day' from years
  ),
  everything as (
    select base.day, base.name from base
    union all
    select base.day + 1, base.name || ' (observed)'
    from base
    where extract(isodow from base.day) = 7
    union all
    select e.day, e.name from public.extra_holidays e
  )
  select distinct on (everything.day) everything.day, everything.name
  from everything
  where everything.day between p_from and p_to
  order by everything.day, everything.name
$$;

-- Number of working days from p_from to p_to inclusive: the company's working
-- weekdays, less public holidays.
create function public.working_days_in(p_from date, p_to date)
returns int
language sql
stable
set search_path = public, pg_temp
as $$
  select count(*)::int
  from generate_series(p_from, p_to, interval '1 day') as g (d)
  where exists (
      select 1 from public.settings s
      where extract(isodow from g.d)::smallint = any (s.working_days)
    )
    and g.d::date not in (select h.day from public.public_holidays(p_from, p_to) h)
$$;

create function public.is_working_day(p_day date)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select public.working_days_in(p_day, p_day) = 1
$$;

-- Days of leave a period uses, in whole and half days. Raises a readable error
-- for a period that cannot be booked.
create function public.count_leave_days(
  p_start date,
  p_end date,
  p_start_half boolean default false,
  p_end_half boolean default false
)
returns numeric
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_days numeric;
begin
  if p_start is null or p_end is null then
    raise exception 'Choose a start date and an end date.';
  end if;
  if p_end < p_start then
    raise exception 'The end date is before the start date.';
  end if;
  if p_end - p_start > 366 then
    raise exception 'One request can cover at most a year.';
  end if;
  if p_start = p_end and coalesce(p_start_half, false) and coalesce(p_end_half, false) then
    raise exception 'Choose the morning or the afternoon, not both.';
  end if;
  if not public.is_working_day(p_start) then
    raise exception '% is not a working day. Start on a working day.',
      to_char(p_start, 'FMDay FMDD FMMonth');
  end if;
  if not public.is_working_day(p_end) then
    raise exception '% is not a working day. End on a working day.',
      to_char(p_end, 'FMDay FMDD FMMonth');
  end if;

  v_days := public.working_days_in(p_start, p_end);
  if coalesce(p_start_half, false) then
    v_days := v_days - 0.5;
  end if;
  if coalesce(p_end_half, false) then
    v_days := v_days - 0.5;
  end if;
  return v_days;
end
$$;

-- ---------------------------------------------------------------------------
-- Wording shared by notifications and errors
-- ---------------------------------------------------------------------------

create function private.type_label(p_type public.leave_type)
returns text
language sql
immutable
as $$
  select case p_type
    when 'annual' then 'Annual leave'
    when 'family' then 'Family responsibility leave'
    when 'sick' then 'Sick leave'
  end
$$;

create function private.days_label(p_days numeric)
returns text
language sql
immutable
as $$
  select trim_scale(p_days)::text || case when p_days = 1 then ' day' else ' days' end
$$;

-- "Mon 15 Dec 2026 (afternoon) – Fri 19 Dec 2026 (morning)"
create function private.period_label(
  p_start date,
  p_end date,
  p_start_half boolean,
  p_end_half boolean
)
returns text
language sql
immutable
as $$
  select case
    when p_start = p_end then
      to_char(p_start, 'Dy FMDD Mon YYYY')
      || case when p_start_half then ' (afternoon)' when p_end_half then ' (morning)' else '' end
    else
      to_char(p_start, 'Dy FMDD Mon YYYY')
      || case when p_start_half then ' (afternoon)' else '' end
      || ' – '
      || to_char(p_end, 'Dy FMDD Mon YYYY')
      || case when p_end_half then ' (morning)' else '' end
  end
$$;

-- ---------------------------------------------------------------------------
-- Overlaps
-- ---------------------------------------------------------------------------

-- Which part of p_day a period covers: 'am', 'pm' or 'full'.
create function private.part_of_day(
  p_day date,
  p_start date,
  p_end date,
  p_start_half boolean,
  p_end_half boolean
)
returns text
language sql
immutable
as $$
  select case
    when p_day = p_start and p_day = p_end then
      case when p_start_half then 'pm' when p_end_half then 'am' else 'full' end
    when p_day = p_start and p_start_half then 'pm'
    when p_day = p_end and p_end_half then 'am'
    else 'full'
  end
$$;

-- The first pending or approved request of p_user that clashes with the given
-- period, if any. A morning off and an afternoon off on the same day do not clash.
create function private.find_overlap(
  p_user uuid,
  p_start date,
  p_end date,
  p_start_half boolean,
  p_end_half boolean,
  p_ignore uuid default null
)
returns public.leave_requests
language sql
stable
set search_path = public, pg_temp
as $$
  select r.*
  from public.leave_requests r
  where r.user_id = p_user
    and r.status in ('pending', 'approved')
    and (p_ignore is null or r.id <> p_ignore)
    and r.start_date <= p_end
    and r.end_date >= p_start
    and not (
      -- They share exactly one day, and split it between morning and afternoon.
      greatest(r.start_date, p_start) = least(r.end_date, p_end)
      and private.part_of_day(greatest(r.start_date, p_start), r.start_date, r.end_date, r.start_half, r.end_half)
        <> 'full'
      and private.part_of_day(greatest(r.start_date, p_start), p_start, p_end, p_start_half, p_end_half)
        <> 'full'
      and private.part_of_day(greatest(r.start_date, p_start), r.start_date, r.end_date, r.start_half, r.end_half)
        <> private.part_of_day(greatest(r.start_date, p_start), p_start, p_end, p_start_half, p_end_half)
    )
  order by r.start_date
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- Balances
-- ---------------------------------------------------------------------------

create function private.whole_months(p_from date, p_to date)
returns int
language sql
immutable
as $$
  select case
    when p_to < p_from then 0
    else (extract(year from age(p_to, p_from)) * 12 + extract(month from age(p_to, p_from)))::int
  end
$$;

-- Leave balances of one person on p_today, one row per leave type.
--
--   annual  A running balance: the opening balance, plus annual_days_per_year / 12
--           for every whole month since the opening date, plus adjustments, less
--           approved leave. Unused days carry over; a director can remove days
--           with an adjustment.
--   sick    BCEA section 22: a 36-month cycle from the start date with
--           sick_days_per_cycle days (30 on a 5-day week); in the first six
--           months, one day for every 26 days worked.
--   family  BCEA section 27: family_days_per_year days in each 12-month cycle from
--           the start date, once the employee has worked here for 4 months.
--
-- If the opening date falls inside the current sick or family cycle, the opening
-- balance replaces the entitlement for that cycle (days used before Prop Leave
-- started are already taken off it). Later cycles start from the full entitlement.
--
-- "available" already has approved leave taken off, including leave that is
-- booked for later. Pending requests are not taken off; they are in "pending".
create function private.balances(p_user uuid, p_today date default null)
returns table (
  leave_type public.leave_type,
  available numeric,
  pending numeric,
  taken numeric,
  credited numeric,
  period_start date,
  period_end date,
  accrual_per_month numeric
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

  -- Annual leave: running balance since the opening date.
  v_months := private.whole_months(v_opening, v_today);
  select coalesce(sum(a.days), 0) into v_adjust
  from public.leave_adjustments a
  where a.user_id = p.id and a.leave_type = 'annual' and a.effective_date >= v_opening;

  leave_type := 'annual';
  accrual_per_month := round(p.annual_days_per_year / 12, 4);
  credited := round(p.opening_annual + p.annual_days_per_year / 12 * v_months + v_adjust, 2);
  select
    coalesce(sum(r.days) filter (where r.status = 'approved'), 0),
    coalesce(sum(r.days) filter (where r.status = 'pending'), 0)
  into taken, pending
  from public.leave_requests r
  where r.user_id = p.id and r.leave_type = 'annual' and r.start_date >= v_opening;
  available := credited - taken;
  period_start := v_opening;
  period_end := null;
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
