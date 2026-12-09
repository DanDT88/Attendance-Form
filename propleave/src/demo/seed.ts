// The demo's made-up people and leave (the same as scripts/demo-data.mjs),
// with dates worked out from today so the demo always looks current.

import { asUser, callFunction, type Db } from "./db";

export interface DemoAccount {
  email: string;
  password: string;
  full_name: string;
  role: "admin" | "director" | "user";
  job_title: string | null;
}

const PASSWORD = "demo-password";

const PEOPLE = [
  { email: "lerato@demo.local", full_name: "Lerato Dlamini", job_title: "Receptionist", opening_annual: 11.5, opening_sick: 26 },
  { email: "thandi@demo.local", full_name: "Thandi Mokoena", role: "director", job_title: "Director" },
  { email: "admin@demo.local", full_name: "Sam Admin", role: "admin", has_leave: false },
  { email: "pieter@demo.local", full_name: "Pieter van Wyk", role: "director", job_title: "Director" },
  { email: "johan@demo.local", full_name: "Johan Botha", job_title: "Technician", opening_annual: 4, opening_family: 2 },
  { email: "aisha@demo.local", full_name: "Aisha Patel", job_title: "Bookkeeper", opening_annual: 16.25 },
  { email: "sipho@demo.local", full_name: "Sipho Nkosi", job_title: "Technician", start_date: "2026-08-03" },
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

  for (const p of PEOPLE) {
    const user = await db.query<{ id: string }>("insert into auth.users (email, password) values ($1, $2) returning id", [p.email, PASSWORD]);
    const id = user.rows[0].id;
    ids[p.email] = id;
    const start = "start_date" in p ? p.start_date : "2021-03-01";
    await db.query(
      `insert into public.profiles (id, email, full_name, role, job_title, has_leave, start_date, opening_date,
         opening_annual, opening_family, opening_sick)
       values ($1, $2, $3, $4::app_role, $5, $6::boolean, $7::date, $8::date, $9::numeric, $10::numeric, $11::numeric)`,
      [
        id,
        p.email,
        p.full_name,
        "role" in p ? p.role : "user",
        "job_title" in p ? p.job_title : null,
        String("has_leave" in p ? p.has_leave : true),
        start,
        "start_date" in p ? start : addDays(today, -40),
        "opening_annual" in p ? p.opening_annual : 0,
        "opening_family" in p ? p.opening_family : null,
        "opening_sick" in p ? p.opening_sick : null,
      ],
    );
  }

  const call = (email: string, name: string, args: Record<string, unknown>) =>
    asUser(db, ids[email], (tx) => callFunction(tx, fns, name, args)) as Promise<unknown>;
  const workingDay = async (from: string, step: number) => {
    let day = from;
    for (;;) {
      const r = await db.query<{ ok: boolean }>("select public.is_working_day($1::date) as ok", [day]);
      if (r.rows[0].ok) return day;
      day = addDays(day, step);
    }
  };

  // Lerato: annual leave in three weeks, waiting for a director.
  const next = await workingDay(addDays(today, 21), 1);
  await call("lerato@demo.local", "request_leave", {
    p_leave_type: "annual",
    p_start_date: next,
    p_end_date: await workingDay(addDays(next, 4), -1),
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
    p_end_date: await workingDay(addDays(later, 1), 1),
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
    email: p.email,
    password: PASSWORD,
    full_name: p.full_name,
    role: "role" in p ? p.role : "user",
    job_title: "job_title" in p ? p.job_title : null,
  }));
}
