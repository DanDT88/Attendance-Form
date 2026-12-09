// Makes the secrets a new Prop Leave deployment needs and prints them, with
// the commands that store them. Nothing is written to disk; run it once,
// follow the printed steps, and keep the output out of git and chat.
//   npm run secrets

import { createECDH, randomBytes } from "node:crypto";

const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
const b64url = (buf) => Buffer.from(buf).toString("base64url");

const vapidPublic = b64url(ecdh.getPublicKey());
const vapidPrivate = b64url(ecdh.getPrivateKey());
const notifySecret = b64url(randomBytes(32));

console.log(`
Phone and laptop notifications (Web Push) key pair
  VAPID_PUBLIC_KEY=${vapidPublic}
  VAPID_PRIVATE_KEY=${vapidPrivate}

Shared secret between the database and the notify function
  NOTIFY_SECRET=${notifySecret}

1. Store them for the edge functions (fill in your own email, web address and
   Resend key):

npx supabase secrets set \\
  NOTIFY_SECRET=${notifySecret} \\
  VAPID_PUBLIC_KEY=${vapidPublic} \\
  VAPID_PRIVATE_KEY=${vapidPrivate} \\
  VAPID_SUBJECT=mailto:you@yourcompany.co.za \\
  APP_URL=https://your-app.vercel.app \\
  EMAIL_FROM="Prop Leave <leave@yourcompany.co.za>" \\
  RESEND_API_KEY=re_...

2. Tell the database where the notify function is (Supabase dashboard >
   SQL Editor; put in your project ref):

insert into private.config (key, value) values
  ('notify_url', 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/notify'),
  ('notify_secret', '${notifySecret}')
on conflict (key) do update set value = excluded.value;

3. In Vercel, set VITE_VAPID_PUBLIC_KEY=${vapidPublic}

Only if someone has no email address (they get SMS messages), add your SMS
provider's details too. BulkSMS (an API token from its Settings > API Tokens):

npx supabase secrets set BULKSMS_TOKEN_ID=... BULKSMS_TOKEN_SECRET=...

or Twilio:

npx supabase secrets set TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... SMS_FROM=+1...
`);
