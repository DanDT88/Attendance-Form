// Settings for the edge functions, read from the environment Supabase provides
// plus the secrets set with `supabase secrets set`.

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

export function vapidSettings() {
  const publicKey = env("VAPID_PUBLIC_KEY");
  const privateKey = env("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: env("VAPID_SUBJECT") ?? "mailto:admin@example.com" };
}

export function notifySecret(): string | undefined {
  return env("NOTIFY_SECRET");
}
