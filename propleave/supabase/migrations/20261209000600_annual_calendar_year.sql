-- Annual leave by calendar year.
--
-- Each person gets annual_days_per_year / 12 (1.25 days for 15 a year) for
-- every month of the current year up to and including this one: in December
-- that is 12 x 1.25 = 15. The month's days are given on the 1st, or on the
-- start date in the month someone starts. Days not used in earlier years carry
-- over and are shown separately, as "carried over".
--
-- The opening balance is what someone had at the end of the opening date, so
-- that month's days are already in it, except for someone whose opening date
-- is their start date (a new starter), who still gets their first month.

-- How many months' days someone gets between p_from and p_to (both included).
create function private.annual_credits(p_start date, p_opening date, p_from date, p_to date)
returns int
language sql
immutable
set search_path = public, pg_temp
as $$
  select count(*)::int
  from generate_series(
    (greatest(p_start, p_from) - (extract(day from greatest(p_start, p_from))::int - 1))::timestamp,
    (p_to - (extract(day from p_to)::int - 1))::timestamp,
    interval '1 month'
  ) as m (month_start)
  cross join lateral (select greatest(m.month_start::date, p_start) as given) g
  where g.given between p_from and p_to
    and (g.given > p_opening or (p_opening = p_start and g.given = p_start))
$$;

-- The balances gain three columns, so the function is replaced (and
-- get_balances, which returns its rows as they are).
drop function public.get_balances(uuid);
drop function private.balances(uuid, date);

-- Leave balances of one person on p_today, one row per leave type.
--
--   annual  carried_over (what they had when this year began, or on the
--           opening date if that is this year) + credited (months_credited x
--           accrual_per_month) + adjusted (by directors) - taken (approved
--           leave from then on, including leave booked ahead).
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
  carried_over numeric,
  months_credited int,
  adjusted numeric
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
  v_from date;
  v_rate numeric;
  v_carried numeric;
  v_before numeric;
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

  -- Annual leave, by calendar year.
  v_year_start := make_date(extract(year from v_today)::int, 1, 1);
  v_from := greatest(v_year_start, v_opening);
  v_rate := p.annual_days_per_year / 12;

  if v_opening >= v_year_start then
    v_carried := p.opening_annual;
  else
    -- The opening balance, plus earlier years' months and adjustments, less
    -- the leave taken in them.
    select coalesce(sum(a.days), 0) into v_adjust
    from public.leave_adjustments a
    where a.user_id = p.id and a.leave_type = 'annual'
      and a.effective_date >= v_opening and a.effective_date < v_year_start;
    select coalesce(sum(r.days), 0) into v_before
    from public.leave_requests r
    where r.user_id = p.id and r.leave_type = 'annual' and r.status = 'approved'
      and r.start_date >= v_opening and r.start_date < v_year_start;
    v_carried := p.opening_annual
      + v_rate * private.annual_credits(p.start_date, v_opening, v_opening, v_year_start - 1)
      + v_adjust - v_before;
  end if;

  select coalesce(sum(a.days), 0) into v_adjust
  from public.leave_adjustments a
  where a.user_id = p.id and a.leave_type = 'annual' and a.effective_date >= v_from;
  select
    coalesce(sum(r.days) filter (where r.status = 'approved' and r.start_date >= v_from), 0),
    coalesce(sum(r.days) filter (where r.status = 'pending'), 0)
  into taken, pending
  from public.leave_requests r
  where r.user_id = p.id and r.leave_type = 'annual' and r.start_date >= v_opening;

  v_months := private.annual_credits(p.start_date, v_opening, v_from, v_today);
  leave_type := 'annual';
  accrual_per_month := round(v_rate, 4);
  months_credited := v_months;
  carried_over := round(v_carried, 2);
  credited := round(v_rate * v_months, 2);
  adjusted := v_adjust;
  available := round(v_carried + v_rate * v_months + v_adjust - taken, 2);
  period_start := v_from;
  period_end := make_date(extract(year from v_today)::int, 12, 31);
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
    carried_over := null;
    adjusted := null;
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
  carried_over numeric,
  months_credited int,
  adjusted numeric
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

-- New functions start executable by everyone: put back the rules of
-- 20261209000500_security.sql.
revoke execute on function private.annual_credits(date, date, date, date) from public, anon, authenticated;
revoke execute on function private.balances(uuid, date) from public, anon, authenticated;
revoke execute on function public.get_balances(uuid) from public, anon;
grant execute on function public.get_balances(uuid) to authenticated, service_role;
