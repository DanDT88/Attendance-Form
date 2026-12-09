// Cellphone numbers, for people who sign in without an email address. Pure
// TypeScript: used by the edge functions, the web app and the tests.
//
// Supabase signs people in by email and password. Someone without an email
// address gets a stand-in login email made from their number, which is never
// shown and never sent to: the ".invalid" ending (RFC 2606) cannot receive mail.
// The sign-in page turns a typed cellphone number into the same address.

const LOGIN_DOMAIN = "phone.propleave.invalid";

/**
 * The number in international form (+27821234567), or null if it is not a
 * phone number. Numbers starting with 0 are South African.
 */
export function normalisePhone(value: string): string | null {
  let s = value.trim().replace(/[\s().-]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (/^0\d{9}$/.test(s)) s = "+27" + s.slice(1);
  if (/^27\d{9}$/.test(s)) s = "+" + s;
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  if (s.startsWith("+27") && s.length !== 12) return null;
  return s;
}

/** The stand-in login email for a cellphone number in international form. */
export function phoneLoginEmail(phone: string): string {
  return `${phone.replace(/^\+/, "")}@${LOGIN_DOMAIN}`;
}

export function isPhoneLoginEmail(email: string): boolean {
  return email.toLowerCase().endsWith("@" + LOGIN_DOMAIN);
}

/** The login email for what someone typed on the sign-in page: an email, or a cellphone number. */
export function loginEmailFor(typed: string): string | null {
  const value = typed.trim();
  if (value.includes("@")) return value.toLowerCase();
  const phone = normalisePhone(value);
  return phone ? phoneLoginEmail(phone) : null;
}

/** For showing: South African numbers as "082 123 4567", others as stored. */
export function formatPhone(phone: string): string {
  const m = /^\+27(\d{2})(\d{3})(\d{4})$/.exec(phone);
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : phone;
}
