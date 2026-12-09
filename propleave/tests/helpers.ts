// Shared set-up for the tests. They run against the local Supabase started with
// `npx supabase start` (see README); tests/global-setup.ts reads its address
// and keys from `supabase status`.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { randomUUID } from "node:crypto";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Is the local Supabase running?`);
  return value;
}

export const API_URL = required("SUPABASE_URL");
export const DB_URL = required("SUPABASE_DB_URL");
export const PUBLISHABLE_KEY = required("SUPABASE_PUBLISHABLE_KEY");
export const SECRET_KEY = required("SUPABASE_SECRET_KEY");

export const PASSWORD = "test-password-123";

export function serviceClient(): SupabaseClient {
  return createClient(API_URL, SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function anonClient(): SupabaseClient {
  return createClient(API_URL, PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let pool: pg.Pool | undefined;
export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: DB_URL, max: 4 });
  return pool;
}
export async function closeDb() {
  await pool?.end();
  pool = undefined;
}

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  const result = await db().query(text, params);
  return result.rows as T[];
}

export interface TestUser {
  id: string;
  email: string;
  name: string;
  client: SupabaseClient;
}

export interface ProfileOptions {
  role?: "user" | "director" | "admin";
  has_leave?: boolean;
  start_date?: string;
  opening_date?: string;
  opening_annual?: number;
  opening_family?: number | null;
  opening_sick?: number | null;
  annual_days_per_year?: number;
}

/** A login plus profile, made directly with the service key, and a client signed in as them. */
export async function makeUser(name: string, options: ProfileOptions = {}): Promise<TestUser> {
  const email = `${name.toLowerCase().replace(/\W+/g, ".")}.${randomUUID().slice(0, 8)}@test.local`;
  const admin = serviceClient();
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  if (error || !data.user) throw error ?? new Error("no user");
  const start = options.start_date ?? "2020-01-06";
  const { error: profileError } = await admin.from("profiles").insert({
    id: data.user.id,
    email,
    full_name: name,
    role: options.role ?? "user",
    has_leave: options.has_leave ?? true,
    start_date: start,
    opening_date: options.opening_date ?? start,
    opening_annual: options.opening_annual ?? 0,
    opening_family: options.opening_family ?? null,
    opening_sick: options.opening_sick ?? null,
    annual_days_per_year: options.annual_days_per_year ?? 15,
  });
  if (profileError) throw profileError;
  return { id: data.user.id, email, name, client: await signIn(email) };
}

export async function signIn(email: string, password = PASSWORD): Promise<SupabaseClient> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

/** Today in South Africa, as YYYY-MM-DD. */
export function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The Monday of the first full Monday-Friday week, at least `minDaysAhead`
 * from today, with no public holiday in it. Tests book leave in such weeks so
 * that the expected day counts do not depend on when they run.
 */
export async function cleanWeek(minDaysAhead: number): Promise<string> {
  let monday = addDays(today(), minDaysAhead);
  while (new Date(monday + "T00:00:00Z").getUTCDay() !== 1) monday = addDays(monday, 1);
  for (;;) {
    const [{ n }] = await sql<{ n: number }>(
      "select count(*)::int as n from public.public_holidays($1::date, $1::date + 4)",
      [monday],
    );
    if (n === 0) return monday;
    monday = addDays(monday, 7);
  }
}

/** The error message of a failed supabase-js call. */
export function messageOf(result: { error: { message: string } | null }): string {
  return result.error?.message ?? "";
}
