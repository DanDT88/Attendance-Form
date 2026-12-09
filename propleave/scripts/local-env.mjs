// Writes the settings for running Prop Leave against a local Supabase
// (start it first with `npx supabase start`):
//   .env.local               the web app's Supabase address and keys
//   supabase/functions/.env  the edge functions' secrets, with a fresh VAPID
//                            key pair, and email and SMS sent to a local test server
// Both files are ignored by git. Run: node scripts/local-env.mjs

import { execSync } from "node:child_process";
import { createECDH } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const status = Object.fromEntries(
  [...execSync("npx supabase status -o env", { encoding: "utf8" }).matchAll(/^([A-Z_]+)="(.*)"$/gm)].map(
    (m) => [m[1], m[2]],
  ),
);

const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const vapidPublic = b64url(ecdh.getPublicKey());

const functionsEnv = `# Local only. Made by scripts/local-env.mjs.
NOTIFY_SECRET=local-notify-secret
APP_URL=http://127.0.0.1:5173
# The tests run a fake Resend, BulkSMS and push service on the host, port 54399.
RESEND_API_KEY=re_local_test
RESEND_API_URL=http://host.docker.internal:54399/resend
EMAIL_FROM=Prop Leave <leave@example.com>
BULKSMS_TOKEN_ID=local-token
BULKSMS_TOKEN_SECRET=local-secret
BULKSMS_API_URL=http://host.docker.internal:54399/bulksms/v1
VAPID_PUBLIC_KEY=${vapidPublic}
VAPID_PRIVATE_KEY=${b64url(ecdh.getPrivateKey())}
VAPID_SUBJECT=mailto:leave@example.com
`;

const webEnv = `# Local only. Made by scripts/local-env.mjs.
VITE_SUPABASE_URL=${status.API_URL}
VITE_SUPABASE_PUBLISHABLE_KEY=${status.PUBLISHABLE_KEY}
VITE_VAPID_PUBLIC_KEY=${vapidPublic}
`;

if (existsSync("supabase/functions/.env") && !process.argv.includes("--force")) {
  console.log("supabase/functions/.env exists; pass --force to replace it.");
} else {
  writeFileSync("supabase/functions/.env", functionsEnv);
  writeFileSync(".env.local", webEnv);
  console.log("Wrote supabase/functions/.env and .env.local (restart Supabase to load them).");
}

