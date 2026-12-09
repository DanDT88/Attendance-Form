// The demo's copy of supabase/functions/admin-users: the same checks (it reuses
// the function's own input rules), run against the in-browser database.

import {
  cleanContact,
  cleanPassword,
  cleanPhone,
  cleanProfile,
  type Contact,
  InputError,
} from "../../supabase/functions/_shared/users.ts";
import { asApiError, asUser, ident, type Db } from "./db";

function sastToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
}

type Reply = { status: number; json: Record<string, unknown> };
const reply = (status: number, json: Record<string, unknown>): Reply => ({ status, json });

function alreadyUsed(contact: Contact, creating: boolean): string {
  const what = contact.phone ? "that cellphone number" : "that email address";
  return creating ? `Someone with ${what} already has a login.` : `Someone else already uses ${what}.`;
}

export async function adminUsers(db: Db, callerId: string | null, input: Record<string, unknown>): Promise<Reply> {
  if (!callerId) return reply(401, { error: "Sign in first." });
  try {
    const me = await asUser(db, callerId, (tx) =>
      tx.query<{ id: string; role: string; active: boolean }>("select id, role, active from public.profiles where id = $1", [callerId]),
    );
    const caller = me.rows[0];
    if (!caller || caller.role !== "admin" || !caller.active) {
      return reply(403, { error: "Only the administrator can manage users." });
    }
    const id = typeof input.id === "string" ? input.id : "";

    switch (input.action) {
      case "create": {
        const contact = cleanContact(input);
        const password = cleanPassword(input.password);
        const profile = cleanProfile(input, true, sastToday());
        const taken = await db.query("select 1 from auth.users where email = $1", [contact.loginEmail]);
        if (taken.rows.length) return reply(400, { error: alreadyUsed(contact, true) });
        const newId = await db.transaction(async (tx) => {
          const user = await tx.query<{ id: string }>("insert into auth.users (email, password) values ($1, $2) returning id", [
            contact.loginEmail,
            password,
          ]);
          const userId = user.rows[0].id;
          // The profile is written with the administrator's own permissions, as in the real function.
          await tx.query("select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ sub: callerId, role: "authenticated" }),
          ]);
          const values: Record<string, unknown> = { id: userId, email: contact.email, phone: contact.phone, ...profile };
          const keys = Object.keys(values);
          await tx.query(
            `insert into public.profiles (${keys.map(ident).join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
            keys.map((k) => values[k] ?? null),
          );
          return userId;
        });
        return reply(200, { id: newId });
      }

      case "update": {
        if (!id) throw new InputError("Which user?");
        const profile = cleanProfile(input, false, sastToday()) as Record<string, unknown>;
        const contact = "email" in input || "phone" in input ? cleanContact(input) : undefined;
        const password = input.password ? cleanPassword(input.password) : undefined;
        if (Object.keys(profile).length) {
          const keys = Object.keys(profile);
          const updated = await asUser(db, callerId, (tx) =>
            tx.query(
              `update public.profiles set ${keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(", ")} where id = $${keys.length + 1} returning id`,
              [...keys.map((k) => profile[k] ?? null), id],
            ),
          );
          if (!updated.rows.length) return reply(404, { error: "That user does not exist." });
        }
        if (contact) {
          const taken = await db.query("select 1 from auth.users where email = $1 and id <> $2", [contact.loginEmail, id]);
          if (taken.rows.length) return reply(400, { error: alreadyUsed(contact, false) });
          await db.transaction(async (tx) => {
            await tx.query("update auth.users set email = $1 where id = $2", [contact.loginEmail, id]);
            await tx.query("update public.profiles set email = $1, phone = $2 where id = $3", [contact.email, contact.phone, id]);
          });
        }
        if (password) await db.query("update auth.users set password = $1 where id = $2", [password, id]);
        return reply(200, { id });
      }

      case "set_active": {
        if (!id) throw new InputError("Which user?");
        if (id === callerId) throw new InputError("You cannot deactivate your own account.");
        const active = input.active === true;
        await db.transaction(async (tx) => {
          await tx.query("update auth.users set banned_until = $1 where id = $2", [active ? null : "2126-01-01T00:00:00Z", id]);
          await tx.query("update public.profiles set active = $1 where id = $2", [String(active), id]);
          if (!active) await tx.query("delete from public.push_subscriptions where user_id = $1", [id]);
        });
        return reply(200, { id, active });
      }

      case "delete": {
        if (!id) throw new InputError("Which user?");
        if (id === callerId) throw new InputError("You cannot delete your own account.");
        const count = await db.query<{ n: number }>("select count(*) as n from public.leave_requests where user_id = $1", [id]);
        if (count.rows[0].n) {
          throw new InputError("This person has leave records, which have to be kept. Deactivate the account instead.");
        }
        await db.query("delete from auth.users where id = $1", [id]);
        return reply(200, { id, deleted: true });
      }

      case "test_sms": {
        cleanPhone(input.phone);
        return reply(400, { error: "SMS messages are switched off in the demo. In the live app this sends a test SMS." });
      }

      default:
        return reply(400, { error: "Unknown action." });
    }
  } catch (error) {
    if (error instanceof InputError) return reply(400, { error: error.message });
    return reply(400, { error: asApiError(error).message });
  }
}
