// User management for the administrator: add people, change their details,
// reset passwords, deactivate and reactivate, and delete accounts made by mistake.
//
// Logins (email, password, blocking) need the service key and the Auth admin API.
// Profile rows are written with the administrator's own session, so the
// database's own rules (only an administrator may edit profiles, nobody may
// change their own role, ...) still apply.

import { createClient } from "npm:@supabase/supabase-js@2";
import { publishableKey, serviceKey, supabaseUrl } from "../_shared/env.ts";
import { cleanEmail, cleanPassword, cleanProfile, InputError } from "../_shared/users.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(status: number, body: unknown) {
  return Response.json(body, { status, headers: CORS });
}

function sastToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
}

/** Blocks sign-in for about 100 years; "none" lifts the block. */
const BANNED = "876000h";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (request.method !== "POST") return reply(405, { error: "Method not allowed." });

  try {
    const jwt = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return reply(401, { error: "Sign in first." });

    const admin = createClient(supabaseUrl(), serviceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: caller, error: callerError } = await admin.auth.getUser(jwt);
    if (callerError || !caller.user) {
      return reply(401, { error: "Your session has expired. Sign in again." });
    }

    const asCaller = createClient(supabaseUrl(), publishableKey(), {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: me } = await asCaller
      .from("profiles")
      .select("id, role, active")
      .eq("id", caller.user.id)
      .maybeSingle();
    if (!me || me.role !== "admin" || !me.active) {
      return reply(403, { error: "Only the administrator can manage users." });
    }

    const input = (await request.json()) as Record<string, unknown>;
    const id = typeof input.id === "string" ? input.id : "";

    switch (input.action) {
      case "create": {
        const email = cleanEmail(input.email);
        const password = cleanPassword(input.password);
        const profile = cleanProfile(input, true, sastToday());

        const { data: created, error } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: profile.full_name },
        });
        if (error || !created.user) {
          const exists = /already|registered|exists/i.test(error?.message ?? "");
          return reply(400, {
            error: exists ? "Someone with that email address already has a login." : error?.message,
          });
        }
        const { error: profileError } = await asCaller
          .from("profiles")
          .insert({ id: created.user.id, email, ...profile });
        if (profileError) {
          await admin.auth.admin.deleteUser(created.user.id);
          return reply(400, { error: profileError.message });
        }
        return reply(200, { id: created.user.id });
      }

      case "update": {
        if (!id) throw new InputError("Which user?");
        const profile = cleanProfile(input, false, sastToday());
        const email = input.email !== undefined ? cleanEmail(input.email) : undefined;
        const password = input.password ? cleanPassword(input.password) : undefined;

        if (Object.keys(profile).length) {
          const { data, error } = await asCaller
            .from("profiles")
            .update(profile)
            .eq("id", id)
            .select("id");
          if (error) return reply(400, { error: error.message });
          if (!data?.length) return reply(404, { error: "That user does not exist." });
        }
        if (email || password) {
          const { error } = await admin.auth.admin.updateUserById(id, {
            ...(email ? { email, email_confirm: true } : {}),
            ...(password ? { password } : {}),
          });
          if (error) {
            const exists = /already|registered|exists/i.test(error.message);
            return reply(400, {
              error: exists ? "Someone else already uses that email address." : error.message,
            });
          }
          if (email) {
            const { error: emailError } = await admin.from("profiles").update({ email }).eq("id", id);
            if (emailError) return reply(400, { error: emailError.message });
          }
        }
        return reply(200, { id });
      }

      case "set_active": {
        if (!id) throw new InputError("Which user?");
        if (id === me.id) throw new InputError("You cannot deactivate your own account.");
        const active = input.active === true;
        const { error } = await admin.auth.admin.updateUserById(id, {
          ban_duration: active ? "none" : BANNED,
        });
        if (error) return reply(400, { error: error.message });
        const { error: profileError } = await admin.from("profiles").update({ active }).eq("id", id);
        if (profileError) {
          await admin.auth.admin.updateUserById(id, { ban_duration: active ? BANNED : "none" });
          return reply(400, { error: profileError.message });
        }
        if (!active) {
          await admin.from("push_subscriptions").delete().eq("user_id", id);
        }
        return reply(200, { id, active });
      }

      case "delete": {
        if (!id) throw new InputError("Which user?");
        if (id === me.id) throw new InputError("You cannot delete your own account.");
        const { count } = await admin
          .from("leave_requests")
          .select("id", { count: "exact", head: true })
          .eq("user_id", id);
        if (count) {
          throw new InputError(
            "This person has leave records, which have to be kept. Deactivate the account instead.",
          );
        }
        const { error } = await admin.auth.admin.deleteUser(id);
        if (error) return reply(400, { error: error.message });
        return reply(200, { id, deleted: true });
      }

      default:
        return reply(400, { error: "Unknown action." });
    }
  } catch (error) {
    if (error instanceof InputError) return reply(400, { error: error.message });
    console.error(error);
    return reply(500, { error: "Something went wrong. Please try again." });
  }
});
