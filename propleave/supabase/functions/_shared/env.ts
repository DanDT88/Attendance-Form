// Settings for the edge functions, read from the environment Supabase provides
// plus the secrets set with `supabase secrets set`.

import type { SmsConfig } from "./sms.ts";

function env(name: string): string | undefined {
  const value = Deno.env.get(name);
  return value && value.trim() !== "" ? value.trim() : undefined;
}

/** Newer projects pass keys as JSON maps ({"default": "sb_..."}); older ones as single values. */
function firstKey(single: string, map: string): string | undefined {
  const direct = env(single);
  if (direct) return direct;
  const json = env(map);
  if (!json) return undefined;
  try {
    const keys = JSON.parse(json) as Record<string, string>;
    return keys.default ?? Object.values(keys)[0];
  } catch {
    return undefined;
  }
}

export function supabaseUrl(): string {
  const url = env("SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is not set.");
  return url;
}

export function serviceKey(): string {
  const key = firstKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
  if (!key) throw new Error("No service key in the environment.");
  return key;
}

export function publishableKey(): string {
  const key = firstKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
  if (!key) throw new Error("No publishable (anon) key in the environment.");
  return key;
}

export function appUrl(): string {
  return (env("APP_URL") ?? "http://localhost:5173").replace(/\/+$/, "");
}

export function emailSettings() {
  const apiKey = env("RESEND_API_KEY");
  const from = env("EMAIL_FROM");
  return apiKey && from ? { apiKey, from, apiUrl: env("RESEND_API_URL") } : null;
}

/**
 * SMS through BulkSMS (BULKSMS_TOKEN_ID and BULKSMS_TOKEN_SECRET) or Twilio
 * (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and SMS_FROM). SMS_FROM is optional
 * for BulkSMS.
 */
export function smsSettings(): SmsConfig | null {
  const tokenId = env("BULKSMS_TOKEN_ID");
  const tokenSecret = env("BULKSMS_TOKEN_SECRET");
  if (tokenId && tokenSecret) {
    return { provider: "bulksms", tokenId, tokenSecret, from: env("SMS_FROM"), apiUrl: env("BULKSMS_API_URL") };
  }
  const accountSid = env("TWILIO_ACCOUNT_SID");
  const authToken = env("TWILIO_AUTH_TOKEN");
  const from = env("SMS_FROM");
  if (accountSid && authToken && from) {
    return { provider: "twilio", accountSid, authToken, from, apiUrl: env("TWILIO_API_URL") };
  }
  return null;
}

export function vapidSettings() {
  const publicKey = env("VAPID_PUBLIC_KEY");
  const privateKey = env("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: env("VAPID_SUBJECT") ?? "mailto:admin@example.com" };
}

export function notifySecret(): string | undefined {
  return env("NOTIFY_SECRET");
}
