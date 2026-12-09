// The demo build's in-browser database and client (src/demo), run in Node:
// the real migrations in PGlite behave like Supabase for the calls the app makes.

import { beforeAll, describe, expect, it } from "vitest";
import { loginEmailFor } from "../supabase/functions/_shared/phone";
import { demoAccounts, demoReady, demoSignInAs, supabase } from "../src/demo/client";

type Row = Record<string, unknown>;

async function rpc(name: string, args: Row = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as unknown;
}

describe("demo build", () => {
  beforeAll(async () => {
    await demoReady;
  }, 60_000);

  it("signs in and reads balances and notifications like Supabase", async () => {
    const { error } = await demoSignInAs("lerato@demo.local");
    expect(error).toBeNull();
    const balances = (await rpc("get_balances")) as Row[];
    expect(balances.map((b) => b.leave_type).sort()).toEqual(["annual", "family", "sick"]);
    expect(typeof balances[0].available).toBe("number");
    expect(typeof balances[0].period_start).toBe("string");

    const { data: profile } = await supabase.from("profiles").select("*").eq("id", (await supabase.auth.getSession()).data.session!.user.id).maybeSingle();
    expect((profile as Row).full_name).toBe("Lerato Dlamini");

    const { count } = await supabase.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null);
    expect(typeof count).toBe("number");
  });

  it("runs the request and approval flow with the real rules", async () => {
    await demoSignInAs("johan@demo.local");
    const preview = (await rpc("preview_leave", {
      p_leave_type: "annual",
      p_start_date: "2027-03-01",
      p_end_date: "2027-03-05",
      p_start_half: true,
      p_end_half: false,
    })) as Row;
    expect(preview.ok).toBe(true);
    expect(preview.days).toBe(4.5);

    const id = (await rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: "2027-03-01",
      p_end_date: "2027-03-05",
      p_start_half: true,
      p_reason: "Demo test",
    })) as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    // An employee cannot decide; row-level security hides others' leave.
    await expect(rpc("decide_leave", { p_id: id, p_approve: true })).rejects.toThrow();
    await demoSignInAs("aisha@demo.local");
    const theirs = (await rpc("list_requests", {})) as Row[];
    expect(theirs.some((r) => r.id === id)).toBe(false);

    await demoSignInAs("thandi@demo.local");
    await rpc("decide_leave", { p_id: id, p_approve: true, p_note: "Fine" });
    const detail = (await rpc("get_request", { p_id: id })) as Row;
    expect(detail.status).toBe("approved");

    await demoSignInAs("johan@demo.local");
    const { data: notes } = await supabase.from("notifications").select("id, title, body").order("created_at", { ascending: false }).limit(5);
    expect((notes as Row[])[0].title).toMatch(/approved/i);
  });

  it("keeps files private and lets the administrator manage people", async () => {
    await demoSignInAs("lerato@demo.local");
    const sick = ((await rpc("list_requests", {})) as Row[]).find((r) => r.leave_type === "sick")!;
    const detail = (await rpc("get_request", { p_id: sick.id })) as { attachments: { path: string }[] };
    const path = detail.attachments[0].path;
    const own = await supabase.storage.from("leave-files").createSignedUrl(path);
    expect(own.error).toBeNull();

    await demoSignInAs("johan@demo.local");
    const other = await supabase.storage.from("leave-files").createSignedUrl(path);
    expect(other.error).not.toBeNull();

    await demoSignInAs("admin@demo.local");
    const created = await supabase.functions.invoke("admin-users", {
      body: { action: "create", email: "new@demo.local", password: "longenough", full_name: "New Person", start_date: "2026-01-05" },
    });
    expect(created.error).toBeNull();
    const newId = (created.data as Row).id as string;

    const updated = await supabase.functions.invoke("admin-users", { body: { action: "update", id: newId, job_title: "Cleaner", opening_annual: 3 } });
    expect(updated.error).toBeNull();
    const { data: person } = await supabase.from("profiles").select("*").eq("id", newId).maybeSingle();
    expect((person as Row).job_title).toBe("Cleaner");

    await supabase.functions.invoke("admin-users", { body: { action: "set_active", id: newId, active: false } });
    const blocked = await supabase.auth.signInWithPassword({ email: "new@demo.local", password: "longenough" });
    expect(blocked.error?.message).toMatch(/banned/);

    await demoSignInAs("admin@demo.local");
    const removed = await supabase.functions.invoke("admin-users", { body: { action: "delete", id: newId } });
    expect(removed.error).toBeNull();

    await demoSignInAs("lerato@demo.local");
    const refused = await supabase.functions.invoke("admin-users", { body: { action: "delete", id: newId } });
    expect(refused.error).not.toBeNull();
  });

  it("signs in people without an email address with their cellphone number", async () => {
    const sipho = demoAccounts().find((a) => a.full_name === "Sipho Nkosi")!;
    expect(sipho.phone).toBe("+27825550123");
    expect(sipho.email).toBe(loginEmailFor("082 555 0123"));
    const { error } = await supabase.auth.signInWithPassword({ email: loginEmailFor("082 555 0123")!, password: "demo-password" });
    expect(error).toBeNull();
    const id = (await supabase.auth.getSession()).data.session!.user.id;
    const { data: me } = await supabase.from("profiles").select("*").eq("id", id).maybeSingle();
    expect(me).toMatchObject({ full_name: "Sipho Nkosi", email: null, phone: "+27825550123" });

    await demoSignInAs("admin@demo.local");
    const created = await supabase.functions.invoke("admin-users", {
      body: { action: "create", email: null, phone: "072 555 0199", password: "longenough", full_name: "Phone Person" },
    });
    expect(created.error).toBeNull();
    const dup = await supabase.functions.invoke("admin-users", {
      body: { action: "create", phone: "+27725550199", password: "longenough", full_name: "Again" },
    });
    expect(dup.error).not.toBeNull();
    const test = await supabase.functions.invoke("admin-users", { body: { action: "test_sms", phone: "072 555 0199" } });
    expect(test.error).not.toBeNull();
    const signedIn = await supabase.auth.signInWithPassword({ email: loginEmailFor("0725550199")!, password: "longenough" });
    expect(signedIn.error).toBeNull();
  });

  it("lets the administrator change settings and holidays", async () => {
    await demoSignInAs("admin@demo.local");
    const upd = await supabase.from("settings").update({ working_days: [1, 2, 3, 4, 5, 6], company_name: "Propeller Centre" }).eq("id", true);
    expect(upd.error).toBeNull();
    const { data } = await supabase.from("settings").select("company_name, working_days").single();
    expect((data as Row).working_days).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await supabase.from("extra_holidays").insert({ day: "2027-11-03", name: "Election day" })).error).toBeNull();
    expect((await supabase.from("extra_holidays").delete().eq("day", "2027-11-03")).error).toBeNull();
    await supabase.from("settings").update({ working_days: [1, 2, 3, 4, 5] }).eq("id", true);
  });
});
