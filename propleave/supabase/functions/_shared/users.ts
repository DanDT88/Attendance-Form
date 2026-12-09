// Checks the administrator's input for creating and editing users. Pure
// TypeScript (no Deno APIs) so the tests can run it in Node.

import { isPhoneLoginEmail, normalisePhone, phoneLoginEmail } from "./phone.ts";

export type Role = "user" | "director" | "admin";

export interface ProfileFields {
  full_name?: string;
  role?: Role;
  job_title?: string | null;
  has_leave?: boolean;
  start_date?: string;
  annual_days_per_year?: number;
  opening_date?: string;
  opening_annual?: number;
  opening_family?: number | null;
  opening_sick?: number | null;
}

export class InputError extends Error {}

const ROLES: Role[] = ["user", "director", "admin"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function cleanEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 200 || isPhoneLoginEmail(email)) {
    throw new InputError("Enter a valid email address.");
  }
  return email;
}

export function cleanPhone(value: unknown): string {
  const phone = typeof value === "string" ? normalisePhone(value) : null;
  if (!phone) throw new InputError("Enter a valid cellphone number, for example 082 123 4567.");
  return phone;
}

/** How someone signs in and gets messages: an email address, or a cellphone number (SMS). */
export interface Contact {
  email: string | null;
  phone: string | null;
  /** The email Supabase signs them in with (a stand-in one for a cellphone number). */
  loginEmail: string;
}

export function cleanContact(input: Record<string, unknown>): Contact {
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const phone = typeof input.phone === "string" ? input.phone.trim() : "";
  if (email && phone) {
    throw new InputError("Give an email address or a cellphone number, not both.");
  }
  if (phone) {
    const clean = cleanPhone(phone);
    return { email: null, phone: clean, loginEmail: phoneLoginEmail(clean) };
  }
  if (email) {
    const clean = cleanEmail(email);
    return { email: clean, phone: null, loginEmail: clean };
  }
  throw new InputError("Enter an email address or a cellphone number.");
}

export function cleanPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < 8) {
    throw new InputError("The password must be at least 8 characters.");
  }
  if (value.length > 72) {
    throw new InputError("The password can be at most 72 characters.");
  }
  return value;
}

function cleanDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new InputError(`Enter a valid ${label}.`);
  }
  return value;
}

function cleanNumber(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) {
    throw new InputError(`${label} must be a number from ${min} to ${max}.`);
  }
  if (Math.round(n * 4) !== n * 4) {
    throw new InputError(`${label} must be in quarter days (for example 7.25 or 3.5).`);
  }
  return n;
}

function cleanOptionalNumber(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number | null {
  if (value === null || value === undefined || value === "") return null;
  return cleanNumber(value, label, min, max);
}

/**
 * Validates the profile fields present in `input`. With `creating`, the
 * required fields must be there and missing optional ones get their defaults.
 */
export function cleanProfile(
  input: Record<string, unknown>,
  creating: boolean,
  today: string,
): ProfileFields {
  const out: ProfileFields = {};
  const has = (key: string) => creating || key in input;

  if (has("full_name")) {
    const name = typeof input.full_name === "string" ? input.full_name.trim() : "";
    if (!name || name.length > 120) throw new InputError("Enter the person's full name.");
    out.full_name = name;
  }
  if (has("role")) {
    const role = (input.role ?? "user") as Role;
    if (!ROLES.includes(role)) throw new InputError("Choose a role.");
    out.role = role;
  }
  if (has("job_title")) {
    const title = typeof input.job_title === "string" ? input.job_title.trim() : "";
    if (title.length > 120) throw new InputError("The job title is too long.");
    out.job_title = title || null;
  }
  if (has("has_leave")) {
    out.has_leave = input.has_leave === undefined ? out.role !== "admin" : input.has_leave === true;
  }
  if (has("start_date")) {
    out.start_date = cleanDate(input.start_date ?? today, "start date");
  }
  if (has("annual_days_per_year")) {
    out.annual_days_per_year = cleanNumber(
      input.annual_days_per_year ?? 15,
      "Annual leave days per year",
      0,
      60,
    );
  }
  if (has("opening_date")) {
    out.opening_date = input.opening_date
      ? cleanDate(input.opening_date, "date for the opening balances")
      : out.start_date;
  }
  if (has("opening_annual")) {
    out.opening_annual = cleanOptionalNumber(input.opening_annual, "Annual leave balance", -100, 200) ??
      0;
  }
  if (has("opening_family")) {
    out.opening_family = cleanOptionalNumber(
      input.opening_family,
      "Family responsibility balance",
      -30,
      30,
    );
  }
  if (has("opening_sick")) {
    out.opening_sick = cleanOptionalNumber(input.opening_sick, "Sick leave balance", -120, 120);
  }

  if (out.start_date && out.opening_date && out.opening_date < out.start_date) {
    throw new InputError("The opening balances date cannot be before the start date.");
  }
  return out;
}
