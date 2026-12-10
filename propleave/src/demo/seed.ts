// The demo's made-up people and leave (the same as scripts/demo-data.mjs),
// with dates worked out from today so the demo always looks current.

import { phoneLoginEmail } from "../../supabase/functions/_shared/phone.ts";
import { asUser, callFunction, type Db } from "./db";

export interface DemoAccount {
  /** The login email (a stand-in one for people who sign in with a cellphone number). */
  email: string;
  phone: string | null;
  password: string;
  full_name: string;
  role: "admin" | "director" | "user";
  job_title: string | null;
}

const PASSWORD = "demo-password";

// earlier: annual leave taken earlier this year, as [days before today, length in
// working days]. opening_*: sick or family leave left on 31 December, for people
// part-way through a cycle when Prop Leave started. "email" is only a key
// for people with a phone: they have no email address and get SMS messages.
const PEOPLE = [
  { email: "lerato@demo.local", full_name: "Lerato Dlamini", job_title: "Receptionist", opening_sick: 26, earlier: [[240, 4]] },
  { email: "thandi@demo.local", full_name: "Thandi Mokoena", role: "director", job_title: "Director", earlier: [[160, 5]] },
  { email: "admin@demo.local", full_name: "Sam Admin", role: "admin", has_leave: false },
  { email: "pieter@demo.local", full_name: "Pieter van Wyk", role: "director", job_title: "Director", earlier: [[65, 5]] },
  { email: "johan@demo.local", full_name: "Johan Botha", job_title: "Technician", opening_family: 2, earlier: [[150, 5], [75, 1]] },
  { email: "aisha@demo.local", full_name: "Aisha Patel", job_title: "Bookkeeper", earlier: [[280, 5]] },
  { email: "sipho@demo.local", phone: "+27825550123", full_name: "Sipho Nkosi", job_title: "Technician", started_days_ago: 128 },
] as const;

const addDays = (date: string, n: number) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** A picture of a (made-up) doctor's note, so the demo has a file to open. */
async function notePicture(day: string): Promise<{ blob: Blob; name: string; type: string }> {
  if (typeof document === "undefined") {
    return { blob: new Blob(["%PDF-1.4\n% demo doctor's note\n"], { type: "application/pdf" }), name: "Doctor's note.pdf", type: "application/pdf" };
  }
  const canvas = document.createElement("canvas");
  canvas.width = 900;
  canvas.height = 1200;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 900, 1200);
  g.fillStyle = "#0f2a5c";
  g.fillRect(0, 0, 900, 150);
  g.fillStyle = "#ffffff";
  g.font = "bold 44px sans-serif";
  g.fillText("Medical certificate", 60, 95);
  g.fillStyle = "#1f2937";
  g.font = "30px sans-serif";
  const date = new Date(day + "T00:00:00Z").toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const lines = [
    "Example Family Practice",
    "",
    "This is to certify that",
    "Lerato Dlamini",
    `was examined on ${date}`,
    "and is unfit for work for 1 day.",
    "",
    "Diagnosis: influenza",
    "",
    "Dr A. Example (demo document)",
  ];
  lines.forEach((line, i) => g.fillText(line, 60, 260 + i * 56));
  g.strokeStyle = "#94a3b8";
  g.lineWidth = 2;
  g.strokeRect(30, 180, 840, 980);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
  return { blob, name: "Doctor's note.png", type: "image/png" };
}

export async function seed(db: Db, fns: Parameters<typeof callFunction>[1], files: Map<string, Blob>): Promise<DemoAccount[]> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
  const ids: Record<string, string> = {};

  const yearStart = `${today.slice(0, 4)}-01-01`;
  const lastYearEnd = addDays(yearStart, -1);
  const isWorkingDay = async (day: string) =>
    (await db.query<{ ok: boolean }>("select public.is_working_day($1::date) as ok", [day])).rows[0].ok;
  const workingDay = async (from: string, step: number) => {
    let day = from;
    while (!(await isWorkingDay(day))) day = addDays(day, step);
    return day;
  };

  const loginEmail = (p: (typeof PEOPLE)[number]) => ("phone" in p ? phoneLoginEmail(p.phone) : p.email);
  for (const p of PEOPLE) {
    const user = await db.query<{ id: string }>("insert into auth.users (email, password) values ($1, $2) returning id", [
      loginEmail(p),
      PASSWORD,
    ]);
    const id = user.rows[0].id;
    ids[p.email] = id;
    // People with sick or family leave already used came in with balances as at 31 December.
    const start = "started_days_ago" in p ? await workingDay(addDays(today, -p.started_days_ago), 1) : "2021-03-01";
    await db.query(
      `insert into public.profiles (id, email, phone, full_name, role, job_title, has_leave, start_date, opening_date,
         opening_annual, opening_family, opening_sick)
       values ($1, $2, $3, $4, $5::app_role, $6, $7::boolean, $8::date, $9::date, $10::numeric, $11::numeric, $12::numeric)`,
      [
        id,
        "phone" in p ? null : p.email,
        "phone" in p ? p.phone : null,
        p.full_name,
        "role" in p ? p.role : "user",
        "job_title" in p ? p.job_title : null,
        String("has_leave" in p ? p.has_leave : true),
        start,
        "opening_sick" in p || "opening_family" in p ? lastYearEnd : start,
        0,
        "opening_family" in p ? p.opening_family : null,
        "opening_sick" in p ? p.opening_sick : null,
      ],
    );
  }

  // Annual leave taken earlier this year, approved at the time.
  const approver = ids["thandi@demo.local"];
  for (const p of PEOPLE) {
    if (!("earlier" in p)) continue;
    for (const [daysAgo, length] of p.earlier) {
      const first = await workingDay(addDays(today, -daysAgo), 1);
      let last = first;
      for (let n = 1; n < length; n++) last = await workingDay(addDays(last, 1), 1);
      if (first < yearStart || last >= today) continue;
      await db.query(
        `insert into public.leave_requests (user_id, leave_type, start_date, end_date, days, status, decided_by, decided_at,
           created_by, created_at)
         values ($1, 'annual', $2::date, $3::date, public.count_leave_days($2::date, $3::date), 'approved',
           $4, $2::date - 14, $1, $2::date - 20)`,
        [ids[p.email], first, last, p.email === "thandi@demo.local" ? ids["pieter@demo.local"] : approver],
      );
    }
  }

  const call = (email: string, name: string, args: Record<string, unknown>) =>
    asUser(db, ids[email], (tx) => callFunction(tx, fns, name, args)) as Promise<unknown>;

  // Annual leave cannot run over New Year, so it ends by 31 December.
  const inYear = async (start: string, end: string) =>
    end.slice(0, 4) === start.slice(0, 4) ? end : workingDay(`${start.slice(0, 4)}-12-31`, -1);

  // Lerato: annual leave in three weeks, waiting for a director.
  const next = await workingDay(addDays(today, 21), 1);
  await call("lerato@demo.local", "request_leave", {
    p_leave_type: "annual",
    p_start_date: next,
    p_end_date: await inYear(next, await workingDay(addDays(next, 4), -1)),
    p_reason: "Family holiday in Durban",
  });

  // Johan: half a day of family responsibility leave, waiting.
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

  // Lerato: sick last week, with a doctor's note.
  const sickDay = await workingDay(addDays(today, -6), -1);
  const sickId = crypto.randomUUID();
  const note = await notePicture(sickDay);
  const path = `${ids["lerato@demo.local"]}/${sickId}/doctors-note.${note.type === "image/png" ? "png" : "pdf"}`;
  await asUser(db, ids["lerato@demo.local"], (tx) =>
    tx.query("insert into storage.objects (bucket_id, name, owner, metadata) values ('leave-files', $1, auth.uid(), $2::jsonb)", [
      path,
      JSON.stringify({ mimetype: note.type, size: note.blob.size }),
    ]),
  );
  files.set(`leave-files/${path}`, note.blob);
  await call("lerato@demo.local", "record_sick_leave", {
    p_id: sickId,
    p_start_date: sickDay,
    p_end_date: sickDay,
    p_reason: "Flu",
    p_files: [{ path, name: note.name }],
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

  return PEOPLE.map((p) => ({
    email: loginEmail(p),
    phone: "phone" in p ? p.phone : null,
    password: PASSWORD,
    full_name: p.full_name,
    role: "role" in p ? p.role : "user",
    job_title: "job_title" in p ? p.job_title : null,
  }));
}
