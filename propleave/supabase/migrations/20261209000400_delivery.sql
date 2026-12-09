-- Prop Leave: delivering notifications by email and web push.
--
-- Rows in public.notifications are the in-app notifications. The "notify" edge
-- function sends each one by email and push as well:
--
--   1. A trigger calls the function (through pg_net) as soon as rows are added.
--   2. The function claims undelivered rows with claim_notifications(), sends
--      them, and records the outcome with finish_notification().
--   3. A pg_cron job retries anything that failed, every 5 minutes, up to 5 tries.
--
-- The function's address and secret are read from private.config; until they
-- are set (see README), notifications only appear in the app.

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
  push_status text,
  recipient_email text,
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
      where (x.email_status in ('pending', 'failed') or x.push_status in ('pending', 'failed'))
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
    c.id, c.kind, c.title, c.body, c.link, c.request_id, c.email_status, c.push_status,
    p.email, p.full_name,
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
  p_error text default null
)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.notifications
  set email_status = coalesce(p_email_status, email_status),
      push_status = coalesce(p_push_status, push_status),
      last_error = left(p_error, 1000)
  where id = p_id
$$;

-- Asks the notify function to deliver whatever is waiting. Does nothing when
-- pg_net is not installed or the function's address is not configured.
create function private.kick_notifier()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_url text;
  v_secret text;
begin
  select value into v_url from private.config where key = 'notify_url';
  select value into v_secret from private.config where key = 'notify_secret';
  if v_url is null or to_regnamespace('net') is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-notify-secret', coalesce(v_secret, '')
    ),
    timeout_milliseconds := 30000
  );
end
$$;

create function private.notifications_after_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform private.kick_notifier();
  return null;
end
$$;

create trigger notifications_deliver
after insert on public.notifications
for each statement execute function private.notifications_after_insert();

-- For the cron job: only call the function when something is waiting.
create function private.retry_deliveries()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.notifications
    where (email_status in ('pending', 'failed') or push_status in ('pending', 'failed'))
      and delivery_attempts < 5
      and created_at > now() - interval '3 days'
  ) then
    perform private.kick_notifier();
  end if;
end
$$;

-- pg_net and pg_cron exist on Supabase. A plain Postgres (used by the tests)
-- has neither, so only set them up when they are available.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('prop-leave-retry-deliveries', '*/5 * * * *', 'select private.retry_deliveries()');
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Push subscriptions
-- ---------------------------------------------------------------------------

-- Saves this browser's push subscription for the caller. A browser that was
-- used by someone else before moves to the caller.
create function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_me public.profiles := private.me();
begin
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then
    raise exception 'That push subscription is not valid.';
  end if;
  if coalesce(length(p_p256dh), 0) not between 80 and 100 or coalesce(length(p_auth), 0) not between 16 and 30 then
    raise exception 'That push subscription is not valid.';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (v_me.id, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
  set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
      user_agent = excluded.user_agent, created_at = now();
end
$$;

create function public.remove_push_subscription(p_endpoint text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.push_subscriptions
  where endpoint = p_endpoint and user_id = (private.me()).id
$$;
