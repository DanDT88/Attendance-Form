-- Prop Leave: requesting, recording, approving and cancelling leave.
--
-- The app calls these functions through supabase.rpc(). Each one checks who is
-- calling (private.me()) and what they may do; the tables themselves cannot be
-- written to from the app.

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------

create function private.notify(
  p_user uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_request uuid default null,
  p_attachments uuid[] default '{}'
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.notifications (user_id, kind, title, body, link, request_id, attachment_ids)
  values (
    p_user, p_kind, p_title, p_body,
    case when p_request is not null then '/requests/' || p_request end,
    p_request, coalesce(p_attachments, '{}')
  )
$$;

-- Notifies every active director except p_except (the person who acted).
create function private.notify_directors(
  p_except uuid,
  p_kind text,
  p_title text,
  p_body text,
  p_request uuid default null,
  p_attachments uuid[] default '{}'
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.notifications (user_id, kind, title, body, link, request_id, attachment_ids)
  select
    d.id, p_kind, p_title, p_body,
    case when p_request is not null then '/requests/' || p_request end,
    p_request, coalesce(p_attachments, '{}')
  from public.profiles d
  where d.role = 'director' and d.active and d.id is distinct from p_except
$$;

-- ---------------------------------------------------------------------------
-- Checks shared by requests, sick leave records and the live preview
-- ---------------------------------------------------------------------------

-- Returns the number of days, or raises a readable error.
create function private.check_period(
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

  v_clash := private.find_overlap(p_user, p_start, p_end, p_start_half, p_end_half, p_ignore);
  if v_clash.id is not null then
    raise exception 'This overlaps % already booked for %.',
      lower(private.type_label(v_clash.leave_type)),
      private.period_label(v_clash.start_date, v_clash.end_date, v_clash.start_half, v_clash.end_half);
  end if;

  return v_days;
end
$$;

-- Links files the app has uploaded to storage (bucket "leave-files", path
-- <employee id>/<request id>/<file>) to a request. p_files is a JSON array of
-- {"path": ..., "name": ...}. Returns the new attachment ids.
create function private.attach_files(
  p_request public.leave_requests,
  p_files jsonb,
  p_actor uuid
)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_file jsonb;
  v_path text;
  v_name text;
  v_object record;
  v_ids uuid[] := '{}';
  v_id uuid;
begin
  if p_files is null or jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) = 0 then
    return v_ids;
  end if;
  if jsonb_array_length(p_files)
     + (select count(*) from public.leave_attachments where request_id = p_request.id) > 5 then
    raise exception 'A request can have at most 5 files.';
  end if;

  for v_file in select * from jsonb_array_elements(p_files) loop
    v_path := v_file ->> 'path';
    v_name := left(coalesce(nullif(trim(v_file ->> 'name'), ''), regexp_replace(v_path, '^.*/', '')), 200);
    if v_path is null
       or v_path not like p_request.user_id::text || '/' || p_request.id::text || '/%' then
      raise exception 'That file was not uploaded for this request.';
    end if;
    select o.metadata into v_object
    from storage.objects o
    where o.bucket_id = 'leave-files' and o.name = v_path;
    if not found then
      raise exception 'The file % has not finished uploading. Please try again.', v_name;
    end if;
    insert into public.leave_attachments (request_id, storage_path, file_name, mime_type, size_bytes, uploaded_by)
    values (
      p_request.id,
      v_path,
      v_name,
      coalesce(v_object.metadata ->> 'mimetype', 'application/octet-stream'),
      coalesce((v_object.metadata ->> 'size')::bigint, 0),
      p_actor
    )
    on conflict (storage_path) do nothing
    returning id into v_id;
    if v_id is not null then
      v_ids := v_ids || v_id;
    end if;
  end loop;
  return v_ids;
end
$$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------

-- Balances for the caller, or (for directors and the administrator) anyone.
create function public.get_balances(p_user uuid default null)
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
  v_me public.profiles := private.me();
begin
  if p_user is not null and p_user <> v_me.id
     and v_me.role not in ('director', 'admin') then
    raise exception 'You can only see your own leave.' using errcode = '42501';
  end if;
  return query select * from private.balances(coalesce(p_user, v_me.id));
end
$$;

-- Live check for the request form: how many days, and is anything wrong?
-- Never raises; returns {"ok": false, "message": ...} instead.
create function public.preview_leave(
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
begin
  if v_user <> v_me.id and v_me.role <> 'director' then
    raise exception 'You can only book your own leave.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('day', h.day, 'name', h.name) order by h.day), '[]')
  into v_holidays
  from public.public_holidays(p_start_date, p_end_date) h
  where p_start_date is not null and p_end_date is not null and p_end_date >= p_start_date;

  select * into v_balance from private.balances(v_user) b where b.leave_type = p_leave_type;

  begin
    v_days := private.check_period(v_user, p_leave_type, p_start_date, p_end_date,
      coalesce(p_start_half, false), coalesce(p_end_half, false));
  exception when raise_exception then
    return jsonb_build_object(
      'ok', false, 'message', sqlerrm, 'holidays', v_holidays,
      'available', v_balance.available, 'pending', v_balance.pending
    );
  end;

  return jsonb_build_object(
    'ok', true, 'days', v_days, 'holidays', v_holidays,
    'available', v_balance.available, 'pending', v_balance.pending
  );
end
$$;

-- Requests visible to the caller. Directors see everyone's (or one person's
-- with p_user); everyone else sees their own.
create function public.list_requests(
  p_user uuid default null,
  p_status public.leave_status default null,
  p_limit int default 200
)
returns table (
  id uuid,
  user_id uuid,
  employee_name text,
  leave_type public.leave_type,
  start_date date,
  end_date date,
  start_half boolean,
  end_half boolean,
  days numeric,
  reason text,
  status public.leave_status,
  created_at timestamptz,
  decided_at timestamptz,
  decided_by_name text,
  decision_note text,
  cancelled_at timestamptz,
  cancelled_by_name text,
  cancel_note text,
  created_by_name text,
  attachment_count int
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_user uuid := p_user;
begin
  if v_me.role <> 'director' then
    if v_user is not null and v_user <> v_me.id then
      raise exception 'You can only see your own leave.' using errcode = '42501';
    end if;
    v_user := v_me.id;
  end if;

  return query
  select
    r.id, r.user_id, e.full_name, r.leave_type, r.start_date, r.end_date,
    r.start_half, r.end_half, r.days, r.reason, r.status, r.created_at,
    r.decided_at, d.full_name, r.decision_note,
    r.cancelled_at, c.full_name, r.cancel_note,
    case when r.created_by is distinct from r.user_id then cb.full_name end,
    (select count(*)::int from public.leave_attachments a where a.request_id = r.id)
  from public.leave_requests r
  join public.profiles e on e.id = r.user_id
  left join public.profiles d on d.id = r.decided_by
  left join public.profiles c on c.id = r.cancelled_by
  left join public.profiles cb on cb.id = r.created_by
  where (v_user is null or r.user_id = v_user)
    and (p_status is null or r.status = p_status)
  order by
    case when r.status = 'pending' then 0 else 1 end,
    r.start_date desc,
    r.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end
$$;

-- What the caller may do with a request.
create function private.permissions(p_me public.profiles, p_request public.leave_requests)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'can_decide',
      p_me.role = 'director' and p_request.status = 'pending' and p_request.user_id <> p_me.id,
    'can_cancel',
      p_request.status in ('pending', 'approved') and (
        p_me.role = 'director'
        or (p_request.user_id = p_me.id and (
          p_request.status = 'pending'
          or (p_request.leave_type <> 'sick' and p_request.start_date > public.sast_today())
        ))
      ),
    -- A director may cancel without being the employee, so must give a reason.
    'cancel_needs_note',
      not (p_request.user_id = p_me.id and (
        p_request.status = 'pending'
        or (p_request.leave_type <> 'sick' and p_request.start_date > public.sast_today())
      )),
    'can_attach',
      p_request.status in ('pending', 'approved')
      and (p_request.user_id = p_me.id or p_me.role = 'director')
  )
$$;

-- One request with names, files, the employee's balances and what the caller
-- may do with it.
create function public.get_request(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_request public.leave_requests;
  v_result jsonb;
begin
  select * into v_request from public.leave_requests where id = p_id;
  if v_request.id is null or (v_request.user_id <> v_me.id and v_me.role <> 'director') then
    raise exception 'That request does not exist, or you cannot see it.' using errcode = '42501';
  end if;

  select to_jsonb(l) into v_result
  from public.list_requests(v_request.user_id, null, 1000) l
  where l.id = p_id;

  return v_result || jsonb_build_object(
    'employee_email', (select email from public.profiles where id = v_request.user_id),
    'attachments', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'path', a.storage_path, 'file_name', a.file_name,
        'mime_type', a.mime_type, 'size_bytes', a.size_bytes, 'created_at', a.created_at
      ) order by a.created_at), '[]')
      from public.leave_attachments a where a.request_id = p_id
    ),
    'balances', (
      select jsonb_agg(to_jsonb(b)) from private.balances(v_request.user_id) b
    ),
    'permissions', private.permissions(v_me, v_request)
  );
end
$$;

-- Everyone who takes leave, with balances. For directors.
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
begin
  if v_me.role <> 'director' then
    raise exception 'Only directors can see the team.' using errcode = '42501';
  end if;

  return query
  select
    p.id, p.full_name, p.email, p.job_title, p.role, p.start_date,
    b_annual.available, b_annual.pending,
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
  cross join lateral (select * from private.balances(p.id, v_today) b where b.leave_type = 'family') b_family
  cross join lateral (select * from private.balances(p.id, v_today) b where b.leave_type = 'sick') b_sick
  where p.active and p.has_leave
  order by p.full_name;
end
$$;

-- ---------------------------------------------------------------------------
-- Writing
-- ---------------------------------------------------------------------------

-- Ask for annual or family responsibility leave. Directors are notified.
-- p_id lets the app upload files under the request's id before creating it.
create function public.request_leave(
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

  select * into v_balance from private.balances(v_me.id) b where b.leave_type = p_leave_type;

  perform private.notify_directors(
    v_me.id,
    'request_submitted',
    'Leave request from ' || v_me.full_name,
    v_me.full_name || ' asked for ' || lower(private.type_label(p_leave_type)) || ': '
      || private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half)
      || ' (' || private.days_label(v_days) || ').'
      || coalesce(E'\nReason: ' || v_reason, '')
      || E'\nAvailable before this request: ' || private.days_label(v_balance.available)
      || case when v_balance.pending > v_days
           then ' (' || private.days_label(v_balance.pending) || ' pending in total)' else '' end
      || '.',
    v_request.id,
    v_files
  );

  return v_request.id;
end
$$;

-- Record sick leave after the fact, with an optional doctor's note. It counts
-- straight away (no approval) and the directors are emailed the note.
-- A director may record sick leave for someone else with p_user.
create function public.record_sick_leave(
  p_start_date date,
  p_end_date date,
  p_start_half boolean default false,
  p_end_half boolean default false,
  p_reason text default null,
  p_id uuid default null,
  p_files jsonb default '[]',
  p_user uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_employee public.profiles;
  v_days numeric;
  v_request public.leave_requests;
  v_reason text := nullif(trim(p_reason), '');
  v_files uuid[];
  v_period text;
begin
  if p_user is not null and p_user <> v_me.id then
    if v_me.role <> 'director' then
      raise exception 'Only directors can record sick leave for someone else.' using errcode = '42501';
    end if;
    select * into v_employee from public.profiles where id = p_user and active;
    if v_employee.id is null then
      raise exception 'That employee does not exist or is no longer active.';
    end if;
  else
    v_employee := v_me;
  end if;
  if not v_employee.has_leave then
    raise exception 'This account does not have leave.';
  end if;

  v_days := private.check_period(v_employee.id, 'sick', p_start_date, p_end_date,
    coalesce(p_start_half, false), coalesce(p_end_half, false));

  insert into public.leave_requests (
    id, user_id, leave_type, start_date, end_date, start_half, end_half,
    days, reason, status, decided_at, created_by
  ) values (
    coalesce(p_id, gen_random_uuid()), v_employee.id, 'sick', p_start_date, p_end_date,
    coalesce(p_start_half, false), coalesce(p_end_half, false),
    v_days, v_reason, 'approved', now(), v_me.id
  )
  returning * into v_request;

  v_files := private.attach_files(v_request, p_files, v_me.id);
  v_period := private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half);

  perform private.notify_directors(
    v_me.id,
    'sick_recorded',
    'Sick leave: ' || v_employee.full_name,
    case when v_me.id = v_employee.id
      then v_employee.full_name || ' recorded sick leave: '
      else v_me.full_name || ' recorded sick leave for ' || v_employee.full_name || ': '
    end
      || v_period || ' (' || private.days_label(v_days) || ').'
      || coalesce(E'\nNote: ' || v_reason, '')
      || case
           when coalesce(array_length(v_files, 1), 0) = 0 then E'\nNo sick note attached yet.'
           when array_length(v_files, 1) = 1 then E'\nThe sick note is attached.'
           else E'\n' || array_length(v_files, 1) || ' files are attached.'
         end,
    v_request.id,
    v_files
  );

  if v_me.id <> v_employee.id then
    perform private.notify(
      v_employee.id,
      'sick_recorded_for_you',
      'Sick leave recorded for you',
      v_me.full_name || ' recorded sick leave for you: ' || v_period
        || ' (' || private.days_label(v_days) || ').',
      v_request.id
    );
  end if;

  return v_request.id;
end
$$;

-- Add files (a sick note, proof for family responsibility leave) to an existing
-- request. Directors are emailed the new files.
create function public.add_attachments(p_request_id uuid, p_files jsonb)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_request public.leave_requests;
  v_employee public.profiles;
  v_ids uuid[];
begin
  select * into v_request from public.leave_requests where id = p_request_id for update;
  if v_request.id is null or (v_request.user_id <> v_me.id and v_me.role <> 'director') then
    raise exception 'That request does not exist, or you cannot see it.' using errcode = '42501';
  end if;
  if v_request.status not in ('pending', 'approved') then
    raise exception 'Files can only be added to pending or approved leave.';
  end if;

  v_ids := private.attach_files(v_request, p_files, v_me.id);
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    return v_ids;
  end if;

  select * into v_employee from public.profiles where id = v_request.user_id;
  perform private.notify_directors(
    v_me.id,
    'attachment_added',
    case when v_request.leave_type = 'sick' then 'Sick note from ' else 'File from ' end || v_employee.full_name,
    v_me.full_name || ' added '
      || case when array_length(v_ids, 1) = 1 then 'a file' else array_length(v_ids, 1) || ' files' end
      || ' to ' || case when v_me.id = v_employee.id then 'their ' else v_employee.full_name || '''s ' end
      || lower(private.type_label(v_request.leave_type)) || ': '
      || private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half)
      || '.',
    v_request.id,
    v_ids
  );
  return v_ids;
end
$$;

-- Approve or reject a pending request. Directors only, and not their own.
create function public.decide_leave(p_id uuid, p_approve boolean, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_request public.leave_requests;
  v_note text := nullif(trim(p_note), '');
begin
  if v_me.role <> 'director' then
    raise exception 'Only directors can approve or reject leave.' using errcode = '42501';
  end if;
  select * into v_request from public.leave_requests where id = p_id for update;
  if v_request.id is null then
    raise exception 'That request does not exist.';
  end if;
  if v_request.user_id = v_me.id then
    raise exception 'You cannot approve or reject your own leave. Another director has to.';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'This request has already been %.', v_request.status;
  end if;
  if p_approve is null then
    raise exception 'Choose approve or reject.';
  end if;
  if not p_approve and v_note is null then
    raise exception 'Please give a reason for rejecting the request.';
  end if;

  update public.leave_requests
  set status = case when p_approve then 'approved'::public.leave_status else 'rejected'::public.leave_status end,
      decided_by = v_me.id,
      decided_at = now(),
      decision_note = v_note
  where id = p_id;

  perform private.notify(
    v_request.user_id,
    case when p_approve then 'request_approved' else 'request_rejected' end,
    case when p_approve then 'Leave approved' else 'Leave not approved' end,
    'Your ' || lower(private.type_label(v_request.leave_type)) || ' for '
      || private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half)
      || ' (' || private.days_label(v_request.days) || ') was '
      || case when p_approve then 'approved' else 'rejected' end
      || ' by ' || v_me.full_name || '.'
      || coalesce(E'\n' || case when p_approve then 'Note: ' else 'Reason: ' end || v_note, ''),
    v_request.id
  );
end
$$;

-- Cancel a request.
--   The employee: a pending request, or approved annual/family leave that has
--   not started yet. Directors are told.
--   A director: any pending or approved request, with a reason. The employee
--   is told.
create function public.cancel_leave(p_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_request public.leave_requests;
  v_employee public.profiles;
  v_permissions jsonb;
  v_note text := nullif(trim(p_note), '');
  v_period text;
begin
  select * into v_request from public.leave_requests where id = p_id for update;
  if v_request.id is null or (v_request.user_id <> v_me.id and v_me.role <> 'director') then
    raise exception 'That request does not exist, or you cannot see it.' using errcode = '42501';
  end if;
  if v_request.status not in ('pending', 'approved') then
    raise exception 'This request has already been %.', v_request.status;
  end if;

  v_permissions := private.permissions(v_me, v_request);
  if not (v_permissions ->> 'can_cancel')::boolean then
    raise exception 'Leave that has started, and sick leave, can only be cancelled by a director.';
  end if;
  if (v_permissions ->> 'cancel_needs_note')::boolean and v_note is null then
    raise exception 'Please give a reason for cancelling.';
  end if;

  update public.leave_requests
  set status = 'cancelled', cancelled_by = v_me.id, cancelled_at = now(), cancel_note = v_note
  where id = p_id;

  select * into v_employee from public.profiles where id = v_request.user_id;
  v_period := private.period_label(v_request.start_date, v_request.end_date, v_request.start_half, v_request.end_half);

  if v_me.id = v_request.user_id then
    perform private.notify_directors(
      v_me.id,
      'request_cancelled',
      'Leave cancelled by ' || v_me.full_name,
      v_me.full_name || ' cancelled their '
        || case when v_request.status = 'pending' then 'request for ' else 'approved ' end
        || lower(private.type_label(v_request.leave_type)) || ': ' || v_period
        || ' (' || private.days_label(v_request.days) || ').'
        || coalesce(E'\nReason: ' || v_note, ''),
      v_request.id
    );
  else
    perform private.notify(
      v_request.user_id,
      'request_cancelled',
      'Leave cancelled',
      v_me.full_name || ' cancelled your ' || lower(private.type_label(v_request.leave_type))
        || ': ' || v_period || ' (' || private.days_label(v_request.days) || ').'
        || coalesce(E'\nReason: ' || v_note, ''),
      v_request.id
    );
  end if;
end
$$;

-- Add or remove days from someone's balance, with a reason. Directors and the
-- administrator, but not on their own balance.
create function public.adjust_balance(
  p_user uuid,
  p_leave_type public.leave_type,
  p_days numeric,
  p_reason text,
  p_effective_date date default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
  v_employee public.profiles;
  v_id uuid;
  v_reason text := nullif(trim(p_reason), '');
begin
  if v_me.role not in ('director', 'admin') then
    raise exception 'Only directors and the administrator can adjust balances.' using errcode = '42501';
  end if;
  if p_user = v_me.id then
    raise exception 'You cannot adjust your own balance. Ask another director.';
  end if;
  select * into v_employee from public.profiles where id = p_user;
  if v_employee.id is null or not v_employee.has_leave then
    raise exception 'That person does not have leave.';
  end if;
  if p_days is null or p_days = 0 or p_days <> round(p_days * 4) / 4 then
    raise exception 'Enter a number of days in quarter days, for example 1, 0.5 or -2.';
  end if;
  if v_reason is null then
    raise exception 'Please give a reason for the adjustment.';
  end if;

  insert into public.leave_adjustments (user_id, leave_type, days, reason, effective_date, created_by)
  values (p_user, p_leave_type, p_days, v_reason, coalesce(p_effective_date, public.sast_today()), v_me.id)
  returning id into v_id;

  perform private.notify(
    p_user,
    'balance_adjusted',
    'Leave balance adjusted',
    v_me.full_name || ' ' || case when p_days > 0 then 'added ' else 'removed ' end
      || private.days_label(abs(p_days)) || case when p_days > 0 then ' to' else ' from' end
      || ' your ' || lower(private.type_label(p_leave_type)) || '.'
      || E'\nReason: ' || v_reason
  );
  return v_id;
end
$$;

-- Adjustments for one person (the caller's own, or anyone's for directors and
-- the administrator).
create function public.list_adjustments(p_user uuid default null)
returns table (
  id uuid,
  leave_type public.leave_type,
  days numeric,
  reason text,
  effective_date date,
  created_at timestamptz,
  created_by_name text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
begin
  if p_user is not null and p_user <> v_me.id and v_me.role not in ('director', 'admin') then
    raise exception 'You can only see your own leave.' using errcode = '42501';
  end if;
  return query
  select a.id, a.leave_type, a.days, a.reason, a.effective_date, a.created_at, c.full_name
  from public.leave_adjustments a
  left join public.profiles c on c.id = a.created_by
  where a.user_id = coalesce(p_user, v_me.id)
  order by a.effective_date desc, a.created_at desc;
end
$$;

create function public.mark_notifications_read(p_ids uuid[] default null)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.notifications
  set read_at = now()
  where user_id = (private.me()).id
    and read_at is null
    and (p_ids is null or id = any (p_ids))
$$;
