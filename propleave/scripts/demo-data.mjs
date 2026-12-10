// Fills a LOCAL Supabase with made-up people and leave, to try the app.
// Never run it against the real project. Run: node scripts/demo-data.mjs
//
// Everyone's password is "demo-password".

import { createClient } from "@supabase/supabase-js";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const status = Object.fromEntries(
  [...execSync("npx supabase status -o env", { encoding: "utf8" }).matchAll(/^([A-Z_]+)="(.*)"$/gm)].map((m) => [
    m[1],
    m[2],
  ]),
);
if (!/127\.0\.0\.1|localhost/.test(status.API_URL ?? "")) {
  console.error("This script only runs against a local Supabase.");
  process.exit(1);
}

const PASSWORD = "demo-password";
const admin = createClient(status.API_URL, status.SECRET_KEY, { auth: { persistSession: false } });

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
const addDays = (date, n) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
async function workingDay(from, step) {
  let day = from;
  for (;;) {
    const { data } = await admin.rpc("is_working_day", { p_day: day });
    if (data) return day;
    day = addDays(day, step);
  }
}

// earlier: annual leave taken earlier this year, as [days before today, working
// days]. opening_*: sick or family leave left on 31 December, for people part-way
// through a cycle when Prop Leave started.
// Sipho has no email address: he signs in with his cellphone number and gets SMS
// messages ("email" is only a key here).
const people = [
  { email: "admin@demo.local", full_name: "Sam Admin", role: "admin", has_leave: false },
  { email: "thandi@demo.local", full_name: "Thandi Mokoena", role: "director", job_title: "Director", earlier: [[160, 5]] },
  { email: "pieter@demo.local", full_name: "Pieter van Wyk", role: "director", job_title: "Director", earlier: [[65, 5]] },
  { email: "lerato@demo.local", full_name: "Lerato Dlamini", job_title: "Receptionist", opening_sick: 26, earlier: [[240, 4]] },
  { email: "johan@demo.local", full_name: "Johan Botha", job_title: "Technician", opening_family: 2, earlier: [[150, 5], [75, 1]] },
  { email: "aisha@demo.local", full_name: "Aisha Patel", job_title: "Bookkeeper", earlier: [[280, 5]] },
  { email: "sipho@demo.local", phone: "+27825550123", full_name: "Sipho Nkosi", job_title: "Technician", started_days_ago: 128 },
];
// The stand-in login email for a cellphone number, as in supabase/functions/_shared/phone.ts.
const loginEmail = (p) => (p.phone ? `${p.phone.slice(1)}@phone.propleave.invalid` : p.email);

const ids = {};
const clients = {};
for (const p of people) {
  const { data: existing } = await admin
    .from("profiles")
    .select("id")
    .eq(p.phone ? "phone" : "email", p.phone ?? p.email)
    .maybeSingle();
  if (existing) {
    console.log("already there:", p.email);
    ids[p.email] = existing.id;
  } else {
    const { data, error } = await admin.auth.admin.createUser({ email: loginEmail(p), password: PASSWORD, email_confirm: true });
    if (error) throw error;
    const start = p.started_days_ago ? await workingDay(addDays(today, -p.started_days_ago), 1) : "2021-03-01";
    const { error: profileError } = await admin.from("profiles").insert({
      id: data.user.id,
      email: p.phone ? null : p.email,
      phone: p.phone ?? null,
      full_name: p.full_name,
      role: p.role ?? "user",
      job_title: p.job_title ?? null,
      has_leave: p.has_leave ?? true,
      start_date: start,
      opening_date: p.opening_sick !== undefined || p.opening_family !== undefined ? addDays(`${today.slice(0, 4)}-01-01`, -1) : start,
      opening_annual: 0,
      opening_family: p.opening_family ?? null,
      opening_sick: p.opening_sick ?? null,
    });
    if (profileError) throw profileError;
    ids[p.email] = data.user.id;
    console.log("added:", p.email);
  }
  const c = createClient(status.API_URL, status.PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await c.auth.signInWithPassword({ email: loginEmail(p), password: PASSWORD });
  clients[p.email] = c;
}

const { count } = await admin.from("leave_requests").select("id", { count: "exact", head: true });
if (count) {
  console.log("Leave already added; done.");
  process.exit(0);
}

// Annual leave taken earlier this year, approved at the time.
for (const p of people) {
  for (const [daysAgo, length] of p.earlier ?? []) {
    const first = await workingDay(addDays(today, -daysAgo), 1);
    let last = first;
    for (let n = 1; n < length; n++) last = await workingDay(addDays(last, 1), 1);
    if (first < `${today.slice(0, 4)}-01-01` || last >= today) continue;
    const { data: days, error: daysError } = await admin.rpc("count_leave_days", { p_start: first, p_end: last });
    if (daysError) throw daysError;
    const { error } = await admin.from("leave_requests").insert({
      user_id: ids[p.email],
      leave_type: "annual",
      start_date: first,
      end_date: last,
      days,
      status: "approved",
      decided_by: ids[p.email === "thandi@demo.local" ? "pieter@demo.local" : "thandi@demo.local"],
      decided_at: addDays(first, -14) + "T08:00:00Z",
      created_by: ids[p.email],
    });
    if (error) throw error;
  }
}

async function call(email, fn, args) {
  const { data, error } = await clients[email].rpc(fn, args);
  if (error) throw new Error(`${email} ${fn}: ${error.message}`);
  return data;
}

// Annual leave cannot run over New Year, so it ends by 31 December.
const inYear = async (start, end) =>
  end.slice(0, 4) === start.slice(0, 4) ? end : workingDay(`${start.slice(0, 4)}-12-31`, -1);

// Lerato: annual leave next month, pending.
const next = await workingDay(addDays(today, 21), 1);
await call("lerato@demo.local", "request_leave", {
  p_leave_type: "annual",
  p_start_date: next,
  p_end_date: await inYear(next, await workingDay(addDays(next, 4), -1)),
  p_reason: "Family holiday in Durban",
});

// Johan: half a day of family responsibility leave, pending.
const soon = await workingDay(addDays(today, 3), 1);
await call("johan@demo.local", "request_leave", {
  p_leave_type: "family",
  p_start_date: soon,
  p_end_date: soon,
  p_start_half: true,
  p_reason: "Taking my son to the paediatrician",
});

// Aisha: annual leave, approved.
const later = await workingDay(addDays(today, 10), 1);
const aishaId = await call("aisha@demo.local", "request_leave", {
  p_leave_type: "annual",
  p_start_date: later,
  p_end_date: await inYear(later, await workingDay(addDays(later, 1), 1)),
});
await call("thandi@demo.local", "decide_leave", { p_id: aishaId, p_approve: true, p_note: "Enjoy!" });

// Lerato: sick leave last week, with a note.
const sickDay = await workingDay(addDays(today, -6), -1);
const sickId = randomUUID();
const path = `${ids["lerato@demo.local"]}/${sickId}/doctors-note.pdf`;
await clients["lerato@demo.local"].storage
  .from("leave-files")
  .upload(path, new Blob(["%PDF-1.4\n% demo doctor's note\n"], { type: "application/pdf" }), {
    contentType: "application/pdf",
  });
await call("lerato@demo.local", "record_sick_leave", {
  p_id: sickId,
  p_start_date: sickDay,
  p_end_date: sickDay,
  p_reason: "Flu",
  p_files: [{ path, name: "Doctor's note.pdf" }],
});

// Johan: a rejected request.
const rejectDay = await workingDay(addDays(today, 30), 1);
const johanId = await call("johan@demo.local", "request_leave", {
  p_leave_type: "annual",
  p_start_date: rejectDay,
  p_end_date: rejectDay,
});
await call("pieter@demo.local", "decide_leave", {
  p_id: johanId,
  p_approve: false,
  p_note: "Stock take that day, sorry. Please pick another day.",
});

// Sipho is off today (approved), so the team page has someone away.
const todayWorking = await workingDay(today, 1);
const siphoId = await call("sipho@demo.local", "request_leave", {
  p_leave_type: "annual",
  p_start_date: todayWorking,
  p_end_date: todayWorking,
});
await call("thandi@demo.local", "decide_leave", { p_id: siphoId, p_approve: true });

console.log(
  `Done. Sign in as any of: ${people.map((p) => (p.phone ? `${p.phone} (cellphone)` : p.email)).join(", ")} (password "${PASSWORD}").`,
);
