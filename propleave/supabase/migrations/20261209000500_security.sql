-- Prop Leave: who can read and write what.
--
-- The app signs in with the publishable (anon) key, so everything below applies
-- to the "authenticated" role. The edge functions use the service key for the
-- few things that need it (creating logins, sending notifications).

-- ---------------------------------------------------------------------------
-- Table privileges: read-only, except for the columns named here. Writes go
-- through the functions in 20261209000300_workflow.sql.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;

-- The administrator edits profiles through the admin-users edge function, which
-- writes with the administrator's own session so these rules still apply.
-- "email" and "active" are changed by that function with the service key,
-- together with the login itself.
grant insert (
  id, email, full_name, role, job_title, has_leave, start_date, annual_days_per_year,
  opening_date, opening_annual, opening_family, opening_sick
) on public.profiles to authenticated;
grant update (
  full_name, role, job_title, has_leave, start_date, annual_days_per_year,
  opening_date, opening_annual, opening_family, opening_sick
) on public.profiles to authenticated;

grant update (
  company_name, working_days, default_annual_days, family_days_per_year, sick_days_per_cycle
) on public.settings to authenticated;
grant insert, delete on public.extra_holidays to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.settings enable row level security;
alter table public.extra_holidays enable row level security;
alter table public.profiles enable row level security;
alter table public.leave_requests enable row level security;
alter table public.leave_attachments enable row level security;
alter table public.leave_adjustments enable row level security;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;

create policy "settings: everyone signed in reads" on public.settings
  for select to authenticated using (true);
create policy "settings: administrator edits" on public.settings
  for update to authenticated using (private.is_admin()) with check (private.is_admin());

create policy "extra holidays: everyone signed in reads" on public.extra_holidays
  for select to authenticated using (true);
create policy "extra holidays: administrator adds" on public.extra_holidays
  for insert to authenticated with check (private.is_admin());
create policy "extra holidays: administrator removes" on public.extra_holidays
  for delete to authenticated using (private.is_admin());

create policy "profiles: own, or directors and administrator" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or private.is_director() or private.is_admin());
create policy "profiles: administrator adds" on public.profiles
  for insert to authenticated with check (private.is_admin());
create policy "profiles: administrator edits" on public.profiles
  for update to authenticated using (private.is_admin()) with check (private.is_admin());

create policy "requests: own, or directors" on public.leave_requests
  for select to authenticated
  using (user_id = (select auth.uid()) or private.is_director());

create policy "attachments: own requests, or directors" on public.leave_attachments
  for select to authenticated
  using (
    private.is_director()
    or exists (
      select 1 from public.leave_requests r
      where r.id = request_id and r.user_id = (select auth.uid())
    )
  );

create policy "adjustments: own, or directors and administrator" on public.leave_adjustments
  for select to authenticated
  using (user_id = (select auth.uid()) or private.is_director() or private.is_admin());

create policy "notifications: own" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "notifications: mark own as read" on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "push subscriptions: own" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated, service_role;

-- Only the notify edge function (service key) delivers notifications.
revoke execute on function public.claim_notifications(int) from authenticated;
revoke execute on function public.finish_notification(uuid, text, text, text) from authenticated;

grant usage on schema private to authenticated, service_role;
revoke execute on all functions in schema private from public, anon, authenticated;
-- Used inside the row level security policies above.
grant execute on function private.is_director() to authenticated;
grant execute on function private.is_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- Files: a private bucket, <employee id>/<request id>/<file>
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'leave-files',
  'leave-files',
  false,
  10485760,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/jpeg',
    'image/png',
    'image/heic',
    'image/heif',
    'image/webp'
  ]
)
on conflict (id) do nothing;

-- Upload into your own folder; directors may upload for anyone (when they
-- record sick leave for someone).
create policy "leave files: upload own, or directors" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'leave-files'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or private.is_director())
  );

create policy "leave files: read own, or directors" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'leave-files'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or private.is_director())
  );

-- ---------------------------------------------------------------------------
-- Live updates in the app (badge counts, the approvals list)
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notifications, public.leave_requests;
  end if;
end
$$;
