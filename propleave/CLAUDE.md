# Prop Leave: notes for working on the code

Leave app for Propeller Centre. Vite + React 19 + TypeScript PWA in `src/`, Supabase (Postgres, Auth, Storage, Edge Functions) in `supabase/`. The rest of this repository (root HTML files, `fieldforms/`) is a separate older app: leave it alone.

## Commands (run in `propleave/`)

- `npx supabase start`, then `npm run local-env` (writes `.env.local` and `supabase/functions/.env`, both git-ignored), then `npm run demo-data`, then `npm run dev`.
- `npm test`: vitest against the running local Supabase (`tests/global-setup.ts` reads keys from `npx supabase status -o env`). Files run one at a time.
- `npm run typecheck` / `npm run build`.
- `npx supabase db reset` reapplies all migrations locally (it wipes the data, so run `npm run demo-data` again after).

## Rules of the codebase

- **Business rules live in SQL.** The browser calls RPCs (`src/lib/api.ts`). Balances, half days, overlaps, notification text and permissions are all in `supabase/migrations/`. Do not duplicate them in React. Show what the RPC returns.
- **Migrations are append-only** once pushed. Add a new timestamped file.
- **New tables or functions need privileges and RLS set explicitly.** `20261209000500_security.sql` revokes everything from `anon`/`authenticated` and grants back per table, column and function. Supabase's default privileges grant new objects to those roles, so any new table or function must get the same treatment (revoke, grant what is needed, enable RLS, add policies). Security definer functions use `set search_path = public, pg_temp` and check the caller with `private.me()`.
- The `private` schema is not exposed through the API. Helpers and config (`private.config`: `notify_url`, `notify_secret`) go there.
- Dates are South African (`public.sast_today()`), and leave days are working days per `settings.working_days` minus public holidays (`public.public_holidays`).
- Annual leave is counted per calendar year and starts again on 1 January: nothing carries over. Leave counts against the year it is in (`private.balance_date` picks the balance to show for a request), so an annual leave request cannot cross New Year (`private.check_period`). Seed data and tests must not book annual leave over New Year.
- Notifications: insert into `public.notifications` (via `private.notify` / `private.notify_directors`). A trigger calls the `notify` edge function through pg_net, and pg_cron retries every 5 minutes. The function sends email (Resend), SMS (BulkSMS or Twilio, `_shared/sms.ts`) and Web Push (own VAPID + aes128gcm in `_shared/webpush.ts`, no npm packages). Each channel has its own `*_status` column.
- Everyone has an email address **or** a cellphone number (`profiles_email_or_phone`). Cellphone people sign in with a stand-in login email made from the number (`_shared/phone.ts`, shared by the functions, the app and the demo) and get SMS instead of email. Contact details change only through `admin-users`, together with the login.
- `admin-users` is the only place that touches `auth.users`. It checks the caller is an active admin.
- **No secrets in the repo.** Keys come from env files (git-ignored) or `supabase secrets`. GitHub push protection will reject Supabase keys, including the local ones. Do not paste them into tests or docs.
- UI copy is plain English for non-technical staff on phones: short sentences, no jargon. Mobile-first CSS in `src/styles.css`. No CSS framework.

## The demo build

`npm run build:demo` (`vite.demo.config.ts`) swaps `src/lib/supabase.ts` for `src/demo/client.ts`: a stand-in for the subset of supabase-js the app uses (auth, rpc, a small `from()` query builder, storage, `functions.invoke("admin-users")`, channels), backed by PGlite running the real migrations on top of `src/demo/stubs.sql`. If the app starts using another supabase-js call, add it there and to `tests/demo.test.ts`. Demo-only code is behind `import.meta.env.VITE_DEMO`, which `vite.config.ts` pins to `""` so it drops out of the real build. Never import `src/demo/client` directly from app code (it would bundle PGlite); reach demo helpers through `lib/supabase`, as `src/demo/DemoLogin.tsx` does.

## Tests to keep green

`tests/maths.test.ts` (leave maths), `tests/workflow.test.ts` (RPCs and RLS per role), `tests/webpush.test.ts` (encryption checked against `http_ece`), `tests/sms.test.ts` (cellphone numbers, SMS text and the BulkSMS/Twilio requests), `tests/functions.test.ts` (edge functions end to end with a fake Resend/BulkSMS/push server on port 54399), `tests/demo.test.ts` (the demo build's in-browser database and client).
