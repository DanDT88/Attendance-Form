-- Prop Leave: people without an email address.
--
-- Everyone has either an email address or a cellphone number. People with a
-- cellphone number sign in with it (the admin-users function gives them a
-- stand-in login email, see supabase/functions/_shared/phone.ts) and get their
-- notifications by SMS instead of email.

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

alter table public.profiles alter column email drop not null;
alter table public.profiles add column phone text;
alter table public.profiles
  add constraint profiles_phone_format check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  add constraint profiles_email_or_phone check (num_nonnulls(email, phone) = 1);
create unique index profiles_phone_key on public.profiles (phone);

create or replace function private.profiles_before_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.email := nullif(lower(trim(new.email)), '');
  new.phone := nullif(trim(new.phone), '');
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

-- Written by the admin-users function: on insert with the administrator's
-- session, on update with the service key (together with the login), as for email.
grant insert (phone) on public.profiles to authenticated;

-- ---------------------------------------------------------------------------
-- Notifications: an SMS channel next to email and push
-- ---------------------------------------------------------------------------

-- Notifications from before this change have nothing to send by SMS.
alter table public.notifications
  add column sms_status text not null default 'skipped'
    check (sms_status in ('pending', 'sent', 'failed', 'skipped'));
alter table public.notifications alter column sms_status set default 'pending';

drop index public.notifications_undelivered_idx;
create index notifications_undelivered_idx on public.notifications (created_at)
  where email_status in ('pending', 'failed')
     or sms_status in ('pending', 'failed')
     or push_status in ('pending', 'failed');

drop function public.claim_notifications(int);
drop function public.finish_notification(uuid, text, text, text);

-- Called by the notify function (service key only).
create function public.claim_notifications(p_limit int default 20)
returns table (
  id uuid,
  kind text,
  title text,
  body text,
  link text,
  request_id uuid,
  email_status text,
  sms_status text,
  push_status text,
  recipient_email text,
  recipient_phone text,
  recipient_name text,
  attachments jsonb,
  subscriptions jsonb
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with claimed as (
    update public.notifications n
    set claimed_at = now(), delivery_attempts = n.delivery_attempts + 1
    where n.id in (
      select x.id
      from public.notifications x
      join public.profiles r on r.id = x.user_id and r.active
      where (x.email_status in ('pending', 'failed')
          or x.sms_status in ('pending', 'failed')
          or x.push_status in ('pending', 'failed'))
        and x.delivery_attempts < 5
        and (x.claimed_at is null or x.claimed_at < now() - interval '2 minutes')
        and x.created_at > now() - interval '3 days'
      order by x.created_at
      limit least(greatest(coalesce(p_limit, 20), 1), 100)
      for update of x skip locked
    )
    returning n.*
  )
  select
    c.id, c.kind, c.title, c.body, c.link, c.request_id,
    c.email_status, c.sms_status, c.push_status,
    p.email, p.phone, p.full_name,
    (
      select coalesce(jsonb_agg(jsonb_build_object(
        'path', a.storage_path, 'file_name', a.file_name,
        'mime_type', a.mime_type, 'size_bytes', a.size_bytes
      ) order by a.created_at), '[]')
      from public.leave_attachments a
      where a.id = any (c.attachment_ids)
    ),
    (
      select coalesce(jsonb_agg(jsonb_build_object(
        'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth
      )), '[]')
      from public.push_subscriptions s
      where s.user_id = c.user_id
    )
  from claimed c
  join public.profiles p on p.id = c.user_id
  order by c.created_at;
end
$$;

create function public.finish_notification(
  p_id uuid,
  p_email_status text,
  p_push_status text,
  p_error text default null,
  p_sms_status text default null
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.notifications
  set email_status = coalesce(p_email_status, email_status),
      sms_status = coalesce(p_sms_status, sms_status),
      push_status = coalesce(p_push_status, push_status),
      last_error = left(p_error, 1000)
  where id = p_id
$$;

revoke execute on function public.claim_notifications(int) from public, anon, authenticated;
revoke execute on function public.finish_notification(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_notifications(int) to service_role;
grant execute on function public.finish_notification(uuid, text, text, text, text) to service_role;

create or replace function private.retry_deliveries()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.notifications
    where (email_status in ('pending', 'failed')
        or sms_status in ('pending', 'failed')
        or push_status in ('pending', 'failed'))
      and delivery_attempts < 5
      and created_at > now() - interval '3 days'
  ) then
    perform private.kick_notifier();
  end if;
end
$$;
