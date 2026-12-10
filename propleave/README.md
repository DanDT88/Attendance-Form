# Prop Leave

A leave app for Propeller Centre. It runs in the phone's browser and can be added to the home screen like an app.

- **Employees** see how much annual, family responsibility and sick leave they have left. They request annual or family responsibility leave in full or half days. They record sick leave afterwards and attach the doctor's note.
- **Directors** get an email and a phone/laptop notification for every request. They approve or reject it with one button and an optional message (a message is required to reject). They see everyone's balances, who is off today and what is coming up. They can record sick leave for someone and correct a balance.
- **The administrator** adds and removes people, sets their login, password, start date and leave balances, and keeps the company settings (working days, entitlements, extra public holidays).

The employee gets an email and a notification when a director decides. Directors also get an email, with the note attached, whenever sick leave is recorded.

People without an email address sign in with their cellphone number instead, and get an SMS wherever others get an email.

## How it is built

| Part | What | Where it runs |
| --- | --- | --- |
| Web app | React + TypeScript (Vite), an installable PWA | Vercel (free) |
| Database, logins, files | Supabase Postgres, Auth and Storage | Supabase (free) |
| Leave rules | SQL functions in `supabase/migrations` | Supabase |
| Email and push | Edge function `notify`, called by the database | Supabase |
| Adding/changing people | Edge function `admin-users` | Supabase |
| Email sending | [Resend](https://resend.com) (free plan) | Resend |
| SMS sending, for people without email | [BulkSMS](https://www.bulksms.com) or [Twilio](https://www.twilio.com) (pay per SMS) | BulkSMS or Twilio |

All rules (balances, half days, overlaps, who may see and approve what) live in the database, so nobody can get around them from the browser. Every table has row-level security. Employees only see their own leave. Directors see everyone's. Sick notes are kept in a private storage bucket.

### The leave rules (BCEA)

- **Annual**: worked out per calendar year. Each person gets their days a year ÷ 12 for every month of the year so far, this month included: with 15 a year (the default, and the legal minimum for a 5-day week) that is 1.25 days a month, so 15 by December. The month's days are added on the 1st, or on the start date in someone's first month. Annual leave starts again every year: days not used by 31 December are not carried over, and on 1 January everyone starts with that month's days. Leave in a year comes out of that year's days, so January leave booked in December comes out of the new year's leave, and leave over New Year is booked as two requests. For people who already worked here, the year they join starts from the balance entered for them.
- **Family responsibility**: 3 days per year of employment, counted from the start date, and only once someone has worked here for 4 months. A reason is required.
- **Sick**: 30 days per 3-year cycle from the start date. In the first 6 months it is 1 day for every 26 days worked.
- Only working days count. That is Monday to Friday by default and can be changed in Settings. South African public holidays, including Sunday-to-Monday moves, are skipped automatically. Once-off holidays, such as election days, are added in Settings.
- Leave is in full days or half days: the first day can be afternoon only and the last day morning only, so one person can take the morning and another the afternoon. Directors can adjust balances by quarter days, with a reason.
- Someone can ask for more days than they have left. The request still goes to the directors, who see a "not enough" warning before they decide.

## Setting it up (about an hour, once)

You need: a GitHub account (the code is here), a free [Supabase](https://supabase.com) account, a free [Vercel](https://vercel.com) account, a free [Resend](https://resend.com) account and a computer with [Node.js 20+](https://nodejs.org).

### 1. Supabase project

1. In Supabase, create a project (pick the region nearest to you) and note its **project ref** (the `xxxx` in `https://xxxx.supabase.co`).
2. Under **Authentication > Sign In / Providers**, turn **off** "Allow new users to sign up". Only the administrator adds people.
3. On your computer, in this folder:

```bash
npm install
```

```bash
npx supabase login
```

```bash
npx supabase link --project-ref YOUR-PROJECT-REF
```

```bash
npx supabase db push
```

```bash
npx supabase functions deploy admin-users notify --no-verify-jwt
```

`db push` creates the tables, rules, storage bucket and the 5-minute retry job for failed emails. The two functions check the caller themselves: `admin-users` only accepts the administrator, and `notify` only accepts the database's secret.

### 2. Email (Resend)

1. In Resend, add and verify your company's email domain (it gives you DNS records to add).
2. Create an API key.

### 2b. SMS (only if someone has no email address)

Skip this if everyone has an email address. People who sign in with a cellphone number get their messages by SMS, and each SMS costs money (bought as credits). A message is kept to at most two SMS.

- **BulkSMS** (South African, pay as you go): create an account and buy credits, then under **Settings > API Tokens** create a token. Store it with `npx supabase secrets set BULKSMS_TOKEN_ID=... BULKSMS_TOKEN_SECRET=...`. Messages come from BulkSMS's own number unless you also set `SMS_FROM` to a sender ID you have registered with them.
- **Twilio**: store `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `SMS_FROM` (your Twilio number, or a Messaging Service SID that starts with `MG`).

Once the app is running (step 5), check it under **Admin > Settings > SMS messages > Send a test SMS**. If the provider refuses, the message shows what it said.

### 3. Secrets

```bash
npm run secrets
```

This prints a new key pair for phone notifications and a shared secret, together with the exact commands to store them. Follow its three steps:

1. Run `npx supabase secrets set …` with your Resend key, the "from" address (on the verified domain), your contact email and the web address the app will have.
2. Paste the SQL into Supabase **SQL Editor**, so the database knows where to send notifications.
3. Keep the public key for Vercel (next step).

Do not commit the output or paste it anywhere public.

### 4. Vercel

1. In Vercel, **Add New > Project** and import this GitHub repository.
2. Set **Root Directory** to `propleave`. Vercel picks up the rest from `vercel.json`.
3. Add these environment variables:
   - `VITE_SUPABASE_URL` = `https://YOUR-PROJECT-REF.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = the publishable key from Supabase **Project Settings > API Keys** (the older "anon" key works too)
   - `VITE_VAPID_PUBLIC_KEY` = the public key from step 3
4. Deploy. If the web address differs from the `APP_URL` you set in step 3, set it again with `npx supabase secrets set APP_URL=…`. Email links use it.
5. In Supabase **Authentication > URL Configuration**, set the Site URL to the same address.

### 5. The first administrator (you)

1. In Supabase **Authentication > Users > Add user > Create new user**, enter your email and a password and tick **Auto Confirm User**.
2. In **SQL Editor**, run:

```sql
select private.bootstrap_admin('you@yourcompany.co.za', 'Your Name');
```

3. Open the app, sign in, go to **Admin > Settings** and check the company name, working days and entitlements.
4. Add the two directors and everyone else under **Admin > Add a person**. For someone without an email address, choose **Signs in with: Cellphone number**. For people who already work here, tick **Already worked here before Prop Leave** and enter what they have left today. Give each person their email address or cellphone number and their password. They can change the password under **Account**.

If you take leave yourself, open your own entry under Admin and tick **Takes leave**.

### 6. On the phones

- **Android / Chrome on a laptop**: open the web address, sign in, then go to **Account > Notifications on this device** and turn them on. Chrome offers **Install app**.
- **iPhone (iOS 16.4 or later)**: open the address in Safari, tap **Share > Add to Home Screen**, open Prop Leave from the home screen, sign in, then turn on notifications under **Account**. Apple only allows web notifications for apps added to the home screen.

Everyone gets emails (or SMS messages) either way. Push notifications are an extra.

## Day to day

- **Someone leaves**: Admin, open the person, **Deactivate**. They can no longer sign in and their history stays. **Delete permanently** only works for people with no leave history (for example someone added by mistake).
- **Forgotten password**: Admin, open the person, type or generate a new password, **Save changes**.
- **No email address, or a new number**: Admin, open the person and choose **Signs in with: Cellphone number** (or back to **Email address**). They sign in with the number, typed any usual way (`082 123 4567` or `+27 82 123 4567`).
- **Wrong balance**: a director (or the admin) opens the person and uses **Adjust balance**. Every adjustment keeps its reason.
- **Plans change**: an employee can withdraw a request while it waits, or cancel approved leave before it starts, from the request page. After that, a director cancels it with a reason. Either way the days go back.
- **Free plan**: Supabase pauses free projects after a long stretch with no use, so a company using it every week should not see this. If it ever happens, press **Restore** in the Supabase dashboard.

## Working on the code

Requirements: Node 20+ and Docker (for a local Supabase).

```bash
npm install
```

```bash
npx supabase start
```

```bash
npm run local-env
```

```bash
npm run demo-data
```

```bash
npm run dev
```

`local-env` writes `.env.local` and `supabase/functions/.env`, both ignored by git. `demo-data` adds example people, including `admin@demo.local`, `thandi@demo.local` (director) and `lerato@demo.local` (employee), all with the password `demo-password`, plus some leave. It refuses to run against anything but a local Supabase. To run the edge functions locally:

```bash
npx supabase functions serve
```

Tests (they need the local Supabase running):

```bash
npm test
```

```bash
npm run typecheck
```

The tests cover the leave maths, every workflow and permission rule against the real database, the Web Push encryption, cellphone numbers and SMS texts, and the edge functions end to end, using a fake Resend, BulkSMS and push service.

**Cellphone sign-in.** Supabase Auth signs people in by email. Someone with only a cellphone number gets a stand-in login email made from the number (`27821234567@phone.propleave.invalid`; the `.invalid` ending can never receive mail), and the sign-in page turns a typed number into the same address (`supabase/functions/_shared/phone.ts`). The real number is in `profiles.phone`, and `profiles.email` is empty. Supabase's own phone sign-in is not used because it needs an SMS provider set up inside Supabase Auth.

### The demo build

```bash
npm run build:demo
```

This builds a self-contained copy in `dist-demo/` with made-up people that runs entirely in the browser: the real database migrations run in PGlite (Postgres compiled to WebAssembly) in place of Supabase, so the leave rules and permissions are the real ones. No email, no SMS, no push and nothing leaves the browser; reloading starts over. Sipho in the demo has no email address and signs in with a cellphone number. `npm run dev:demo` runs it locally. Use it to show people the app before it is set up.

### Layout

```
supabase/migrations/   schema, leave maths, workflow, delivery, security (in that order)
supabase/functions/    admin-users, notify, and _shared helpers (email, SMS, phone numbers, web push, env)
src/lib/               Supabase client, API calls, auth, push, live updates, formatting
src/components/        layout, balances, forms, dialogs
src/pages/             one file per screen; admin/ for the administrator
src/demo/              the demo build's in-browser stand-in for Supabase
public/                service worker, manifest, icons
scripts/               local setup, demo data, secrets, icons
tests/                 vitest suites against the local Supabase
```

To change the database, add a new file in `supabase/migrations/` (never edit one that has been pushed), test locally with `npx supabase db reset`, then `npx supabase db push`.
