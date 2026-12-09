// The edge functions, running in the local Supabase edge runtime:
//   admin-users  creating, editing, deactivating and deleting people
//   notify       email (to a fake Resend), SMS (to a fake BulkSMS) and push (to a
//                fake push service), called by the database through pg_net as soon
//                as something happens.
//
// Needs supabase/functions/.env from `node scripts/local-env.mjs`, loaded by
// `npx supabase start`.

import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { phoneLoginEmail } from "../supabase/functions/_shared/phone";
import {
  addDays,
  API_URL,
  closeDb,
  makeUser,
  PUBLISHABLE_KEY,
  signIn,
  sql,
  today,
  type TestUser,
} from "./helpers";

const require = createRequire(import.meta.url);
const ece = require("http_ece") as { decrypt(b: Buffer, p: Record<string, unknown>): Buffer };

const MOCK_PORT = 54399;
const MOCK_HOST = "http://host.docker.internal:" + MOCK_PORT;
/** Push endpoints are unique, so each run gets its own. */
const RUN = randomUUID().slice(0, 8);

interface SentEmail {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: string }[];
}
interface SentSms {
  path: string;
  authorization: string | undefined;
  to: string;
  body: string;
}
interface SentPush {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

const emails: SentEmail[] = [];
const smses: SentSms[] = [];
const pushes: SentPush[] = [];
let server: Server;
/** Push endpoints that answer 410 Gone, as for an uninstalled app. */
const goneEndpoints = new Set<string>();

let admin: TestUser;
let director: TestUser;
let employee: TestUser;
let directorBrowser: ReturnType<typeof makeBrowser>;

/** A cellphone number nobody else in the test database has: [as typed, as stored]. */
function newPhone(): [string, string] {
  const rest = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  return [`083 ${rest.slice(0, 3)} ${rest.slice(3)}`, `+2783${rest}`];
}

function makeBrowser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, p256dh: ecdh.getPublicKey().toString("base64url"), authB64: auth.toString("base64url") };
}

async function waitFor<T>(what: string, check: () => T | undefined, ms = 20_000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = check();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function callAdmin(user: TestUser | null, body: Record<string, unknown>) {
  const token = user ? (await user.client.auth.getSession()).data.session!.access_token : "";
  const response = await fetch(`${API_URL}/functions/v1/admin-users`, {
    method: "POST",
    headers: {
      apikey: PUBLISHABLE_KEY,
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function lastWorkingDay() {
  let day = addDays(today(), -1);
  for (;;) {
    const [{ ok }] = await sql<{ ok: boolean }>("select public.is_working_day($1) as ok", [day]);
    if (ok) return day;
    day = addDays(day, -1);
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (req.url === "/resend/emails") {
        emails.push(JSON.parse(body.toString()));
        res.writeHead(200, { "Content-Type": "application/json" }).end('{"id":"test"}');
      } else if (req.url?.startsWith("/bulksms/v1/messages")) {
        const { to, body: text } = JSON.parse(body.toString());
        smses.push({ path: req.url, authorization: req.headers.authorization, to, body: text });
        res.writeHead(201, { "Content-Type": "application/json" }).end('[{"id":"test"}]');
      } else if (req.url?.startsWith("/push/")) {
        if (goneEndpoints.has(req.url)) {
          res.writeHead(410).end("gone");
          return;
        }
        pushes.push({ path: req.url, headers: req.headers, body });
        res.writeHead(201).end();
      } else {
        res.writeHead(404).end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(MOCK_PORT, "0.0.0.0", resolve));

  // Point the database at the local notify function, and set aside whatever
  // earlier test runs left undelivered.
  await sql(
    `insert into private.config (key, value) values
       ('notify_url', 'http://supabase_kong_propleave:8000/functions/v1/notify'),
       ('notify_secret', 'local-notify-secret')
     on conflict (key) do update set value = excluded.value`,
  );
  await sql(
    `update public.notifications set email_status = 'skipped', sms_status = 'skipped', push_status = 'skipped'
     where email_status <> 'sent' or sms_status <> 'sent' or push_status <> 'sent'`,
  );

  admin = await makeUser("Alex Admin", { role: "admin", has_leave: false });
  director = await makeUser("Dora Director", { role: "director" });
  employee = await makeUser("Eddie Employee");
  directorBrowser = makeBrowser();
  await sql(
    "insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4), ($1, $5, $3, $4)",
    [
      director.id,
      `${MOCK_HOST}/push/${RUN}-dora-phone`,
      directorBrowser.p256dh,
      directorBrowser.authB64,
      `${MOCK_HOST}/push/${RUN}-dora-old-laptop`,
    ],
  );
  goneEndpoints.add(`/push/${RUN}-dora-old-laptop`);
});

afterAll(async () => {
  await sql("delete from private.config where key in ('notify_url', 'notify_secret')");
  await closeDb();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

describe("admin-users", () => {
  let newId: string;
  const email = `new.starter.${randomUUID().slice(0, 6)}@test.local`;

  it("only works for the administrator", async () => {
    expect((await callAdmin(null, { action: "create" })).status).toBe(401);
    const asDirector = await callAdmin(director, { action: "create" });
    expect(asDirector.status).toBe(403);
    expect(asDirector.body.error).toMatch(/Only the administrator/);
  });

  it("adds a person who can then sign in", async () => {
    const result = await callAdmin(admin, {
      action: "create",
      email: email.toUpperCase(),
      password: "first-password",
      full_name: "  Nina New ",
      role: "user",
      job_title: "Receptionist",
      start_date: "2025-02-03",
      opening_date: "2026-12-01",
      opening_annual: 6.5,
      opening_sick: 27,
    });
    expect(result.status).toBe(200);
    newId = result.body.id as string;

    const [profile] = await sql(
      "select email, full_name, role, job_title, has_leave, start_date::text, opening_annual::text, opening_family, opening_sick::text from public.profiles where id = $1",
      [newId],
    );
    expect(profile).toEqual({
      email,
      full_name: "Nina New",
      role: "user",
      job_title: "Receptionist",
      has_leave: true,
      start_date: "2025-02-03",
      opening_annual: "6.50",
      opening_family: null,
      opening_sick: "27.00",
    });
    const nina = await signIn(email, "first-password");
    const { data } = await nina.rpc("get_balances");
    expect(data.find((b: { leave_type: string }) => b.leave_type === "sick").available).toBe(27);
  });

  it("explains bad input and duplicate emails", async () => {
    const short = await callAdmin(admin, { action: "create", email: "x@test.local", password: "short", full_name: "X" });
    expect(short.body.error).toMatch(/at least 8 characters/);
    const dup = await callAdmin(admin, { action: "create", email, password: "long-enough-1", full_name: "Dup" });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toMatch(/already has a login/);
    const [{ n }] = await sql<{ n: number }>("select count(*)::int as n from public.profiles where full_name = 'Dup'");
    expect(n).toBe(0);
  });

  it("edits details and resets the password", async () => {
    const result = await callAdmin(admin, {
      action: "update",
      id: newId,
      full_name: "Nina Newman",
      role: "director",
      password: "second-password",
    });
    expect(result.status).toBe(200);
    const [p] = await sql("select full_name, role from public.profiles where id = $1", [newId]);
    expect(p).toEqual({ full_name: "Nina Newman", role: "director" });
    await expect(signIn(email, "first-password")).rejects.toThrow();
    await signIn(email, "second-password");
  });

  it("deactivates and reactivates", async () => {
    const off = await callAdmin(admin, { action: "set_active", id: newId, active: false });
    expect(off.status).toBe(200);
    await expect(signIn(email, "second-password")).rejects.toThrow();
    const on = await callAdmin(admin, { action: "set_active", id: newId, active: true });
    expect(on.status).toBe(200);
    await signIn(email, "second-password");

    const self = await callAdmin(admin, { action: "set_active", id: admin.id, active: false });
    expect(self.body.error).toMatch(/your own account/);
  });

  it("deletes only people without leave records", async () => {
    const day = await lastWorkingDay();
    const sick = await employee.client.rpc("record_sick_leave", { p_start_date: day, p_end_date: day });
    expect(sick.error).toBeNull();
    const withLeave = await callAdmin(admin, { action: "delete", id: employee.id });
    expect(withLeave.status).toBe(400);
    expect(withLeave.body.error).toMatch(/Deactivate the account instead/);

    const gone = await callAdmin(admin, { action: "delete", id: newId });
    expect(gone.status).toBe(200);
    const [{ n }] = await sql<{ n: number }>("select count(*)::int as n from auth.users where id = $1", [newId]);
    expect(n).toBe(0);
  });
});

describe("admin-users with a cellphone number", () => {
  const [typed, phone] = newPhone();
  const login = phoneLoginEmail(phone);
  let id: string;

  it("adds a person without an email address, who signs in with their cellphone number", async () => {
    const result = await callAdmin(admin, {
      action: "create",
      email: null,
      phone: typed,
      password: "phone-password",
      full_name: "Pat Phone",
      start_date: "2024-05-06",
    });
    expect(result.status).toBe(200);
    id = result.body.id as string;
    const [profile] = await sql("select email, phone from public.profiles where id = $1", [id]);
    expect(profile).toEqual({ email: null, phone });
    const [user] = await sql("select email from auth.users where id = $1", [id]);
    expect(user).toEqual({ email: login });
    const pat = await signIn(login, "phone-password");
    expect((await pat.rpc("get_balances")).error).toBeNull();
  });

  it("refuses a cellphone number that someone else uses", async () => {
    const dup = await callAdmin(admin, { action: "create", phone: phone, password: "long-enough-1", full_name: "Dup Phone" });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toBe("Someone with that cellphone number already has a login.");
    const both = await callAdmin(admin, {
      action: "create",
      email: "both@test.local",
      phone: newPhone()[0],
      password: "long-enough-1",
      full_name: "Both",
    });
    expect(both.body.error).toMatch(/not both/);
    const bad = await callAdmin(admin, { action: "create", phone: "082 12", password: "long-enough-1", full_name: "Bad" });
    expect(bad.body.error).toMatch(/valid cellphone number/);
  });

  it("switches someone from a cellphone number to an email address and back", async () => {
    const email = `pat.${randomUUID().slice(0, 6)}@test.local`;
    const toEmail = await callAdmin(admin, { action: "update", id, email, phone: null });
    expect(toEmail.status).toBe(200);
    expect(await sql("select email, phone from public.profiles where id = $1", [id])).toEqual([{ email, phone: null }]);
    await signIn(email, "phone-password");
    await expect(signIn(login, "phone-password")).rejects.toThrow();

    const toPhone = await callAdmin(admin, { action: "update", id, email: "", phone });
    expect(toPhone.status).toBe(200);
    expect(await sql("select email, phone from public.profiles where id = $1", [id])).toEqual([{ email: null, phone }]);
    await signIn(login, "phone-password");
  });

  it("sends a test SMS", async () => {
    const sent = await callAdmin(admin, { action: "test_sms", phone: typed });
    expect(sent).toEqual({ status: 200, body: { sent: true } });
    const sms = smses.find((s) => s.to === phone);
    expect(sms?.body).toMatch(/test message/);
    expect(sms?.path).toBe("/bulksms/v1/messages?auto-unicode=true");
    expect(sms?.authorization).toBe("Basic " + Buffer.from("local-token:local-secret").toString("base64"));

    const bad = await callAdmin(admin, { action: "test_sms", phone: "hello" });
    expect(bad.status).toBe(400);
    expect((await callAdmin(director, { action: "test_sms", phone: typed })).status).toBe(403);
  });
});

describe("notify", () => {
  it("emails the directors a sick note and pushes to their phone", async () => {
    const id = randomUUID();
    const day = addDays(await lastWorkingDay(), -7);
    const path = `${employee.id}/${id}/note.pdf`;
    const pdf = "%PDF-1.4 Dr Smith: Eddie was ill.";
    const upload = await employee.client.storage
      .from("leave-files")
      .upload(path, new Blob([pdf], { type: "application/pdf" }), { contentType: "application/pdf" });
    expect(upload.error).toBeNull();
    const result = await employee.client.rpc("record_sick_leave", {
      p_id: id,
      p_start_date: day,
      p_end_date: day,
      p_files: [{ path, name: "Sick note.pdf" }],
    });
    expect(result.error).toBeNull();

    const email = await waitFor("the sick note email", () =>
      emails.find((e) => e.to[0] === director.email && e.html.includes(`/requests/${id}`)),
    );
    expect(email.subject).toBe("Sick leave: Eddie Employee");
    expect(email.from).toBe("Prop Leave <leave@example.com>");
    expect(email.attachments).toHaveLength(1);
    expect(email.attachments![0].filename).toBe("Sick note.pdf");
    expect(Buffer.from(email.attachments![0].content, "base64").toString()).toBe(pdf);
    expect(email.html).toContain(`http://127.0.0.1:5173/requests/${id}`);
    expect(email.text).toMatch(/Eddie Employee recorded sick leave/);

    const push = await waitFor("the push message", () =>
      pushes.find((p) => {
        if (p.path !== `/push/${RUN}-dora-phone`) return false;
        const text = ece
          .decrypt(p.body, { version: "aes128gcm", privateKey: directorBrowser.ecdh, authSecret: directorBrowser.auth })
          .toString();
        return text.includes(id);
      }),
    );
    expect(push.headers["content-encoding"]).toBe("aes128gcm");
    expect(String(push.headers.authorization)).toMatch(/^vapid t=.+, k=/);
    const message = JSON.parse(
      ece
        .decrypt(push.body, { version: "aes128gcm", privateKey: directorBrowser.ecdh, authSecret: directorBrowser.auth })
        .toString(),
    );
    expect(message).toMatchObject({ title: "Sick leave: Eddie Employee", url: `/requests/${id}`, tag: id });

    const until = Date.now() + 10_000;
    let status: { email_status: string; push_status: string } | undefined;
    while (Date.now() < until) {
      [status] = await sql<{ email_status: string; push_status: string }>(
        "select email_status, push_status from public.notifications where user_id = $1 and request_id = $2",
        [director.id, id],
      );
      if (status?.email_status === "sent" && status.push_status === "sent") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(status).toEqual({ email_status: "sent", push_status: "sent" });

    // The laptop that answered 410 Gone has been forgotten.
    const subs = await sql<{ endpoint: string }>("select endpoint from public.push_subscriptions where user_id = $1", [
      director.id,
    ]);
    expect(subs.map((s) => s.endpoint)).toEqual([`${MOCK_HOST}/push/${RUN}-dora-phone`]);
  });

  it("emails the employee when a director decides", async () => {
    const start = addDays(today(), 40);
    let day = start;
    for (;;) {
      const [{ ok }] = await sql<{ ok: boolean }>("select public.is_working_day($1) as ok", [day]);
      if (ok) break;
      day = addDays(day, 1);
    }
    const { data: id, error } = await employee.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: day,
      p_end_date: day,
      p_start_half: true,
    });
    expect(error).toBeNull();
    await waitFor("the request email", () =>
      emails.find((e) => e.to[0] === director.email && e.subject === "Leave request from Eddie Employee"),
    );

    await director.client.rpc("decide_leave", { p_id: id, p_approve: false, p_note: "We are short-staffed that afternoon" });
    const email = await waitFor("the decision email", () =>
      emails.find((e) => e.to[0] === employee.email && e.subject === "Leave not approved"),
    );
    expect(email.text).toMatch(/Reason: We are short-staffed that afternoon/);
    expect(email.html).toContain("Hi Eddie,");
  });

  it("texts people who have no email address instead of emailing them", async () => {
    const [typed, phone] = newPhone();
    const created = await callAdmin(admin, {
      action: "create",
      phone: typed,
      password: "sms-password",
      full_name: "Simon Sms",
      start_date: "2023-01-09",
    });
    expect(created.status).toBe(200);
    const simonId = created.body.id as string;
    const simon = await signIn(phoneLoginEmail(phone), "sms-password");

    let day = addDays(today(), 45);
    for (;;) {
      const [{ ok }] = await sql<{ ok: boolean }>("select public.is_working_day($1) as ok", [day]);
      if (ok) break;
      day = addDays(day, 1);
    }
    const { data: id, error } = await simon.rpc("request_leave", { p_leave_type: "annual", p_start_date: day, p_end_date: day });
    expect(error).toBeNull();
    await waitFor("the request email to the director", () =>
      emails.find((e) => e.to[0] === director.email && e.subject === "Leave request from Simon Sms"),
    );

    await director.client.rpc("decide_leave", { p_id: id, p_approve: false, p_note: "We need you on site that day" });
    const sms = await waitFor("the decision SMS", () => smses.find((s) => s.to === phone));
    expect(sms.body.split("\n")).toEqual([
      "Prop Leave: Leave not approved",
      expect.stringMatching(/^Your annual leave for .* \(1 day\) was rejected by Dora Director\.$/),
      "Reason: We need you on site that day",
      `http://127.0.0.1:5173/requests/${id}`,
    ]);
    expect(sms.body).not.toMatch(/[\u2013\u2014]/);
    expect(emails.some((e) => e.subject === "Leave not approved" && e.to[0].includes("phone.propleave"))).toBe(false);

    let status: Record<string, string> | undefined;
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      [status] = await sql("select email_status, sms_status from public.notifications where user_id = $1 and request_id = $2", [
        simonId,
        id,
      ]);
      if (status?.sms_status === "sent") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(status).toEqual({ email_status: "skipped", sms_status: "sent" });
    // People with an email address are not texted.
    const [directorNote] = await sql("select email_status, sms_status from public.notifications where user_id = $1 and request_id = $2", [
      director.id,
      id,
    ]);
    expect(directorNote).toEqual({ email_status: "sent", sms_status: "skipped" });
  });

  it("refuses callers without the secret", async () => {
    const response = await fetch(`${API_URL}/functions/v1/notify`, { method: "POST" });
    expect(response.status).toBe(401);
  });
});
