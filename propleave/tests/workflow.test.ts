// The leave workflow and who may do what, through the same API the app uses.

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addDays,
  cleanWeek,
  closeDb,
  makeUser,
  messageOf,
  serviceClient,
  sql,
  today,
  type TestUser,
} from "./helpers";

let director: TestUser;
let director2: TestUser;
let employee: TestUser;
let colleague: TestUser;
let admin: TestUser;
let week: string; // a Monday with no public holidays that week
let week2: string;

beforeAll(async () => {
  director = await makeUser("Dina Director", { role: "director" });
  director2 = await makeUser("Dave Director", { role: "director" });
  employee = await makeUser("Emma Employee", { opening_date: "2026-01-05", opening_annual: 12 });
  colleague = await makeUser("Colin Colleague");
  admin = await makeUser("Ada Admin", { role: "admin", has_leave: false });
  week = await cleanWeek(21);
  week2 = await cleanWeek(35);
});

afterAll(closeDb);

async function notificationsFor(user: TestUser, requestId: string) {
  return sql<{ kind: string; title: string; body: string; attachment_ids: string[] }>(
    "select kind, title, body, attachment_ids from public.notifications where user_id = $1 and request_id = $2 order by created_at",
    [user.id, requestId],
  );
}

/**
 * A balance as the app shows it, or with leaveDay the balance that leave on
 * that day comes out of (annual leave is counted per year).
 */
async function balance(user: TestUser, type: string, leaveDay?: string) {
  if (leaveDay) {
    const [row] = await sql<{ available: string; pending: string }>(
      `select available::text, pending::text from private.balances($1, private.balance_date($2))
        where leave_type = $3::leave_type`,
      [user.id, leaveDay, type],
    );
    return { leave_type: type, available: Number(row.available), pending: Number(row.pending) };
  }
  const { data, error } = await user.client.rpc("get_balances");
  if (error) throw error;
  return (data as { leave_type: string; available: number; pending: number }[]).find(
    (b) => b.leave_type === type,
  )!;
}

describe("requesting and approving leave", () => {
  let requestId: string;

  it("shows the employee their three balances", async () => {
    const { data, error } = await employee.client.rpc("get_balances");
    expect(error).toBeNull();
    expect(data.map((b: { leave_type: string }) => b.leave_type)).toEqual(["annual", "sick", "family"]);
  });

  it("previews the days and flags a weekend", async () => {
    const ok = await employee.client.rpc("preview_leave", {
      p_leave_type: "annual",
      p_start_date: week,
      p_end_date: addDays(week, 4),
      p_start_half: true,
    });
    expect(ok.data).toMatchObject({ ok: true, days: 4.5 });

    const weekend = await employee.client.rpc("preview_leave", {
      p_leave_type: "annual",
      p_start_date: addDays(week, -2),
      p_end_date: week,
    });
    expect(weekend.data.ok).toBe(false);
    expect(weekend.data.message).toMatch(/Saturday .* is not a working day/);
  });

  it("sends a request to both directors", async () => {
    const before = await balance(employee, "annual", week);
    const result = await employee.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: week,
      p_end_date: addDays(week, 4),
      p_reason: "Family holiday",
    });
    expect(result.error).toBeNull();
    requestId = result.data;

    const after = await balance(employee, "annual", week);
    expect(after.available).toBe(before.available);
    expect(after.pending).toBe(5);

    for (const d of [director, director2]) {
      const [n] = await notificationsFor(d, requestId);
      expect(n.kind).toBe("request_submitted");
      expect(n.title).toBe("Leave request from Emma Employee");
      expect(n.body).toMatch(/asked for annual leave: .* \(5 days\)\.\nReason: Family holiday/);
      const year = Number(week.slice(0, 4));
      expect(n.body).toMatch(
        year > Number(today().slice(0, 4))
          ? new RegExp(`\\nAvailable before this request: .* of their ${year} leave, as at 1 January\\.$`)
          : /\nAvailable before this request: [^\n]* days?\.$/,
      );
    }
    expect(await notificationsFor(employee, requestId)).toHaveLength(0);
  });

  it("refuses an overlapping request", async () => {
    const result = await employee.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: addDays(week, 2),
      p_end_date: addDays(week, 3),
    });
    expect(messageOf(result)).toMatch(/overlaps annual leave already booked/);
  });

  it("allows a morning and an afternoon off on the same day", async () => {
    const day = week2;
    const morning = await employee.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: day,
      p_end_date: day,
      p_end_half: true,
    });
    expect(morning.error).toBeNull();
    const afternoon = await employee.client.rpc("request_leave", {
      p_leave_type: "family",
      p_start_date: day,
      p_end_date: day,
      p_start_half: true,
      p_reason: "Child's hospital appointment",
    });
    expect(afternoon.error).toBeNull();
    const again = await employee.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: day,
      p_end_date: day,
      p_start_half: true,
    });
    expect(messageOf(again)).toMatch(/overlaps/);
  });

  it("asks for a reason for family responsibility leave, and does not take sick requests", async () => {
    const family = await employee.client.rpc("request_leave", {
      p_leave_type: "family",
      p_start_date: addDays(week2, 2),
      p_end_date: addDays(week2, 2),
    });
    expect(messageOf(family)).toMatch(/what the family responsibility leave is for/);
    const sick = await employee.client.rpc("request_leave", {
      p_leave_type: "sick",
      p_start_date: addDays(week2, 2),
      p_end_date: addDays(week2, 2),
    });
    expect(messageOf(sick)).toMatch(/Record sick leave/);
  });

  it("keeps employees out of other people's leave and the approval buttons", async () => {
    const seen = await colleague.client.from("leave_requests").select("id").eq("id", requestId);
    expect(seen.data).toEqual([]);
    const listed = await colleague.client.rpc("list_requests", { p_user: employee.id });
    expect(messageOf(listed)).toMatch(/only see your own/);
    const detail = await colleague.client.rpc("get_request", { p_id: requestId });
    expect(messageOf(detail)).toMatch(/does not exist, or you cannot see it/);
    const decide = await colleague.client.rpc("decide_leave", { p_id: requestId, p_approve: true });
    expect(messageOf(decide)).toMatch(/Only directors/);
    const team = await colleague.client.rpc("team_overview");
    expect(messageOf(team)).toMatch(/Only directors/);
  });

  it("does not let anyone write to the tables directly", async () => {
    const insert = await employee.client.from("leave_requests").insert({
      user_id: employee.id,
      leave_type: "annual",
      start_date: week,
      end_date: week,
      days: 1,
      status: "approved",
    });
    expect(insert.error?.code).toBe("42501");
    const approve = await employee.client
      .from("leave_requests")
      .update({ status: "approved" })
      .eq("id", requestId);
    expect(approve.error?.code).toBe("42501");
    const promote = await employee.client
      .from("profiles")
      .update({ role: "director" })
      .eq("id", employee.id)
      .select();
    expect(promote.data ?? []).toEqual([]);
    const [{ role }] = await sql<{ role: string }>("select role from public.profiles where id = $1", [
      employee.id,
    ]);
    expect(role).toBe("user");
  });

  it("shows the director the request, the balances and the buttons", async () => {
    const { data, error } = await director.client.rpc("get_request", { p_id: requestId });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      employee_name: "Emma Employee",
      leave_type: "annual",
      status: "pending",
      days: 5,
      permissions: { can_decide: true, can_cancel: true },
    });
    expect(data.balances).toHaveLength(3);

    const pending = await director.client.rpc("list_requests", { p_status: "pending" });
    expect(pending.data.some((r: { id: string }) => r.id === requestId)).toBe(true);
  });

  it("lets a director approve, and tells the employee", async () => {
    const before = await balance(employee, "annual", week);
    const result = await director.client.rpc("decide_leave", {
      p_id: requestId,
      p_approve: true,
      p_note: "Enjoy!",
    });
    expect(result.error).toBeNull();

    const after = await balance(employee, "annual", week);
    expect(after.available).toBe(before.available - 5);
    const [n] = await notificationsFor(employee, requestId);
    expect(n.kind).toBe("request_approved");
    expect(n.title).toBe("Leave approved");
    expect(n.body).toMatch(/was approved by Dina Director\.\nNote: Enjoy!/);

    const twice = await director2.client.rpc("decide_leave", { p_id: requestId, p_approve: false, p_note: "x" });
    expect(messageOf(twice)).toMatch(/already been approved/);
  });

  it("needs a reason to reject, and passes it on", async () => {
    const { data: id } = await colleague.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: addDays(week, 1),
      p_end_date: addDays(week, 1),
    });
    const noReason = await director.client.rpc("decide_leave", { p_id: id, p_approve: false });
    expect(messageOf(noReason)).toMatch(/reason for rejecting/);
    const rejected = await director.client.rpc("decide_leave", {
      p_id: id,
      p_approve: false,
      p_note: "Year-end stock take that day",
    });
    expect(rejected.error).toBeNull();
    const [n] = await notificationsFor(colleague, id);
    expect(n.title).toBe("Leave not approved");
    expect(n.body).toMatch(/was rejected by Dina Director\.\nReason: Year-end stock take that day/);
  });

  it("does not let a director approve their own leave", async () => {
    const { data: id, error } = await director.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: addDays(week, 2),
      p_end_date: addDays(week, 2),
    });
    expect(error).toBeNull();
    const own = await director.client.rpc("decide_leave", { p_id: id, p_approve: true });
    expect(messageOf(own)).toMatch(/cannot approve or reject your own leave/);
    // Only the other director hears about it.
    expect(await notificationsFor(director, id)).toHaveLength(0);
    expect(await notificationsFor(director2, id)).toHaveLength(1);
    const other = await director2.client.rpc("decide_leave", { p_id: id, p_approve: true });
    expect(other.error).toBeNull();
  });

  it("lets the employee cancel approved leave that has not started", async () => {
    const result = await employee.client.rpc("cancel_leave", { p_id: requestId });
    expect(result.error).toBeNull();
    const [, cancelled] = await notificationsFor(director, requestId);
    expect(cancelled.kind).toBe("request_cancelled");
    expect(cancelled.body).toMatch(/Emma Employee cancelled their approved annual leave/);
    expect((await balance(employee, "annual", week2)).pending).toBe(0.5); // the morning off is still pending
  });
});

describe("annual leave by year", () => {
  const thisYear = Number(today().slice(0, 4));

  /** The last working day of this year and the first of next year. */
  async function newYear() {
    const [row] = await sql<{ last: string; first: string }>(
      `select
         (select max(d)::date from generate_series(make_date($1, 12, 20), make_date($1, 12, 31), interval '1 day') d
           where public.is_working_day(d::date))::text as last,
         (select min(d)::date from generate_series(make_date($1 + 1, 1, 1), make_date($1 + 1, 1, 10), interval '1 day') d
           where public.is_working_day(d::date))::text as first`,
      [thisYear],
    );
    return row;
  }

  it("asks for leave over New Year to be booked as two requests", async () => {
    const { last, first } = await newYear();
    const result = await colleague.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: last,
      p_end_date: first,
    });
    expect(messageOf(result)).toMatch(/book this as two requests: one that ends by 31 December and one that starts in January/);
    const preview = await colleague.client.rpc("preview_leave", {
      p_leave_type: "annual",
      p_start_date: last,
      p_end_date: first,
    });
    expect(preview.data).toMatchObject({ ok: false, year: thisYear });

    // Family responsibility leave runs on its own cycle, so it may cross New Year.
    const family = await colleague.client.rpc("preview_leave", {
      p_leave_type: "family",
      p_start_date: last,
      p_end_date: first,
    });
    expect(family.data.message ?? "").not.toMatch(/two requests/);
  });

  it("shows next year's leave for a request in next year", async () => {
    const { first: day } = await newYear();
    const preview = await employee.client.rpc("preview_leave", {
      p_leave_type: "annual",
      p_start_date: day,
      p_end_date: day,
    });
    const jan = await balance(employee, "annual", day);
    expect(preview.data).toMatchObject({
      year: thisYear + 1,
      balance_on: `${thisYear + 1}-01-01`,
      available: jan.available,
      pending: jan.pending,
    });

    const team = await director.client.rpc("team_overview");
    const emma = team.data.find((t: { user_id: string }) => t.user_id === employee.id);
    expect(emma).toMatchObject({ annual_next_available: jan.available, annual_next_pending: jan.pending });
  });
});

describe("sick leave", () => {
  async function upload(user: TestUser, owner: string, requestId: string, name: string) {
    const path = `${owner}/${requestId}/${name}`;
    const { error } = await user.client.storage
      .from("leave-files")
      .upload(path, new Blob(["%PDF-1.4 sick note"], { type: "application/pdf" }), {
        contentType: "application/pdf",
      });
    return { path, error };
  }

  it("cannot be recorded for the future", async () => {
    const result = await employee.client.rpc("record_sick_leave", {
      p_start_date: await cleanWeek(7),
      p_end_date: await cleanWeek(7),
    });
    expect(messageOf(result)).toMatch(/cannot start after today/);
  });

  let sickId: string;

  it("is recorded with a doctor's note and emailed to the directors", async () => {
    // The last working day before today, so the test works on any day.
    let day = addDays(today(), -1);
    for (;;) {
      const [{ ok }] = await sql<{ ok: boolean }>("select public.is_working_day($1) as ok", [day]);
      if (ok) break;
      day = addDays(day, -1);
    }
    sickId = randomUUID();
    const file = await upload(employee, employee.id, sickId, "doctors-note.pdf");
    expect(file.error).toBeNull();

    const result = await employee.client.rpc("record_sick_leave", {
      p_id: sickId,
      p_start_date: day,
      p_end_date: day,
      p_reason: "Flu",
      p_files: [{ path: file.path, name: "Doctor's note.pdf" }],
    });
    expect(result.error).toBeNull();
    expect(result.data).toBe(sickId);

    const { data } = await employee.client.rpc("get_request", { p_id: sickId });
    expect(data).toMatchObject({ status: "approved", leave_type: "sick", days: 1 });
    expect(data.attachments).toHaveLength(1);
    expect(data.attachments[0]).toMatchObject({ file_name: "Doctor's note.pdf", mime_type: "application/pdf" });
    expect(data.permissions.can_cancel).toBe(false);

    const [n] = await notificationsFor(director, sickId);
    expect(n.kind).toBe("sick_recorded");
    expect(n.attachment_ids).toHaveLength(1);
    expect(n.body).toMatch(/The sick note is attached/);
    expect((await balance(employee, "sick")).available).toBe(29);
  });

  it("keeps the files private", async () => {
    const other = await colleague.client.storage.from("leave-files").download(`${employee.id}/${sickId}/doctors-note.pdf`);
    expect(other.error).not.toBeNull();
    const intoSomeoneElse = await upload(colleague, employee.id, sickId, "fake.pdf");
    expect(intoSomeoneElse.error).not.toBeNull();
    const asDirector = await director.client.storage.from("leave-files").download(`${employee.id}/${sickId}/doctors-note.pdf`);
    expect(asDirector.error).toBeNull();
  });

  it("only links files uploaded for that request", async () => {
    const id = randomUUID();
    const result = await employee.client.rpc("add_attachments", {
      p_request_id: sickId,
      p_files: [{ path: `${employee.id}/${id}/x.pdf`, name: "x.pdf" }],
    });
    expect(messageOf(result)).toMatch(/not uploaded for this request/);
  });

  it("takes a note added later and sends it on", async () => {
    const file = await upload(employee, employee.id, sickId, "certificate.pdf");
    const result = await employee.client.rpc("add_attachments", {
      p_request_id: sickId,
      p_files: [{ path: file.path, name: "certificate.pdf" }],
    });
    expect(result.error).toBeNull();
    const all = await notificationsFor(director, sickId);
    expect(all.at(-1)).toMatchObject({ kind: "attachment_added", title: "Sick note from Emma Employee" });
    expect(all.at(-1)!.attachment_ids).toEqual(result.data);
  });

  it("can only be cancelled by a director, with a reason", async () => {
    const own = await employee.client.rpc("cancel_leave", { p_id: sickId });
    expect(messageOf(own)).toMatch(/only be cancelled by a director/);
    const noNote = await director.client.rpc("cancel_leave", { p_id: sickId });
    expect(messageOf(noNote)).toMatch(/reason for cancelling/);
    const ok = await director.client.rpc("cancel_leave", { p_id: sickId, p_note: "Captured twice" });
    expect(ok.error).toBeNull();
    expect((await balance(employee, "sick")).available).toBe(30);
  });

  it("can be recorded by a director for someone else", async () => {
    let day = addDays(today(), -1);
    for (;;) {
      const [{ ok }] = await sql<{ ok: boolean }>("select public.is_working_day($1) as ok", [day]);
      if (ok) break;
      day = addDays(day, -1);
    }
    const id = randomUUID();
    const file = await upload(director, colleague.id, id, "note.pdf");
    expect(file.error).toBeNull();
    const result = await director.client.rpc("record_sick_leave", {
      p_id: id,
      p_user: colleague.id,
      p_start_date: day,
      p_end_date: day,
      p_end_half: true,
      p_files: [{ path: file.path, name: "note.pdf" }],
    });
    expect(result.error).toBeNull();
    const [mine] = await notificationsFor(colleague, id);
    expect(mine.kind).toBe("sick_recorded_for_you");
    expect(await notificationsFor(director, id)).toHaveLength(0);
    const [other] = await notificationsFor(director2, id);
    expect(other.body).toMatch(/Dina Director recorded sick leave for Colin Colleague/);

    const notAllowed = await employee.client.rpc("record_sick_leave", {
      p_user: colleague.id,
      p_start_date: day,
      p_end_date: day,
    });
    expect(messageOf(notAllowed)).toMatch(/Only directors/);
  });
});

describe("balances, notifications and accounts", () => {
  it("lets a director adjust someone's balance, but not their own", async () => {
    const before = await balance(colleague, "annual");
    const ok = await director.client.rpc("adjust_balance", {
      p_user: colleague.id,
      p_leave_type: "annual",
      p_days: 2.5,
      p_reason: "Carried over from 2025",
    });
    expect(ok.error).toBeNull();
    expect((await balance(colleague, "annual")).available).toBe(before.available + 2.5);
    const own = await director.client.rpc("adjust_balance", {
      p_user: director.id,
      p_leave_type: "annual",
      p_days: 5,
      p_reason: "x",
    });
    expect(messageOf(own)).toMatch(/cannot adjust your own balance/);
    const byUser = await employee.client.rpc("adjust_balance", {
      p_user: colleague.id,
      p_leave_type: "annual",
      p_days: 5,
      p_reason: "x",
    });
    expect(messageOf(byUser)).toMatch(/Only directors and the administrator/);
    const odd = await admin.client.rpc("adjust_balance", {
      p_user: colleague.id,
      p_leave_type: "annual",
      p_days: 0.3,
      p_reason: "x",
    });
    expect(messageOf(odd)).toMatch(/quarter days/);
  });

  it("shows the team overview to directors", async () => {
    const { data, error } = await director.client.rpc("team_overview");
    expect(error).toBeNull();
    const emma = data.find((r: { user_id: string }) => r.user_id === employee.id);
    expect(emma).toMatchObject({ full_name: "Emma Employee", sick_available: 30 });
    expect(data.some((r: { user_id: string }) => r.user_id === admin.id)).toBe(false);
  });

  it("shows people only their own notifications, and marks them read", async () => {
    const { data } = await employee.client.from("notifications").select("user_id, read_at");
    expect(data!.length).toBeGreaterThan(0);
    expect(data!.every((n) => n.user_id === employee.id)).toBe(true);
    await employee.client.rpc("mark_notifications_read");
    const { count } = await employee.client
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .is("read_at", null);
    expect(count).toBe(0);
    const steal = await employee.client.from("notifications").update({ user_id: colleague.id }).eq("user_id", employee.id);
    expect(steal.error?.code).toBe("42501");
  });

  it("keeps the delivery functions for the notify function only", async () => {
    const claim = await employee.client.rpc("claim_notifications");
    expect(claim.error).not.toBeNull();
    const claimAsService = await serviceClient().rpc("claim_notifications", { p_limit: 1 });
    expect(claimAsService.error).toBeNull();
  });

  it("does not give leave to accounts without it", async () => {
    const result = await admin.client.rpc("request_leave", {
      p_leave_type: "annual",
      p_start_date: week,
      p_end_date: week,
    });
    expect(messageOf(result)).toMatch(/does not have leave/);
  });

  it("stops deactivated people at the door", async () => {
    const temp = await makeUser("Tim Temporary");
    await sql("update public.profiles set active = false where id = $1", [temp.id]);
    const result = await temp.client.rpc("get_balances");
    expect(messageOf(result)).toMatch(/deactivated/);
  });

  it("does not let the administrator change their own role", async () => {
    const result = await admin.client.from("profiles").update({ role: "user" }).eq("id", admin.id);
    expect(messageOf(result)).toMatch(/cannot change your own role/);
    const other = await admin.client
      .from("profiles")
      .update({ job_title: "Sales" })
      .eq("id", colleague.id)
      .select("job_title");
    expect(other.data).toEqual([{ job_title: "Sales" }]);
  });

  it("needs an email address or a cellphone number, changed only with the login", async () => {
    await expect(sql("update public.profiles set email = null where id = $1", [colleague.id])).rejects.toThrow(
      /profiles_email_or_phone/,
    );
    await expect(
      sql("update public.profiles set email = 'x@test.local', phone = '+27821234567' where id = $1", [colleague.id]),
    ).rejects.toThrow(/profiles_email_or_phone/);
    await expect(
      sql("update public.profiles set email = null, phone = '0821234567' where id = $1", [colleague.id]),
    ).rejects.toThrow(/profiles_phone_format/);
    // The admin-users function changes these together with the login, using the service key.
    const direct = await admin.client.from("profiles").update({ phone: "+27821234567" }).eq("id", colleague.id);
    expect(messageOf(direct)).toMatch(/permission denied/);
  });

  it("only lets the administrator change settings and holidays", async () => {
    const byUser = await employee.client.from("settings").update({ company_name: "X" }).eq("id", true).select();
    expect(byUser.data ?? []).toEqual([]);
    const holiday = await employee.client.from("extra_holidays").insert({ day: "2031-01-02", name: "x" });
    expect(holiday.error).not.toBeNull();
    const byAdmin = await admin.client.from("extra_holidays").insert({ day: "2031-01-02", name: "Test day" }).select();
    expect(byAdmin.error).toBeNull();
    await admin.client.from("extra_holidays").delete().eq("day", "2031-01-02");
  });
});
