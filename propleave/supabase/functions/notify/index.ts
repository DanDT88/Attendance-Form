// Sends waiting notifications by email (Resend), SMS (BulkSMS or Twilio, for
// people who have a cellphone number instead of an email address) and web push.
//
// Called by the database (pg_net) whenever notifications are added, and every
// 5 minutes by pg_cron while anything is undelivered. It must be called with the
// header "x-notify-secret: <NOTIFY_SECRET>"; the same value is stored in
// private.config in the database.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { bytesToBase64, type EmailAttachment, renderEmail, sendEmail } from "../_shared/email.ts";
import {
  appUrl,
  emailSettings,
  notifySecret,
  serviceKey,
  smsSettings,
  supabaseUrl,
  vapidSettings,
} from "../_shared/env.ts";
import { renderSms, sendSms } from "../_shared/sms.ts";
import { sendWebPush } from "../_shared/webpush.ts";

interface ClaimedNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  request_id: string | null;
  email_status: string;
  sms_status: string;
  push_status: string;
  /** People have an email address or a cellphone number. */
  recipient_email: string | null;
  recipient_phone: string | null;
  recipient_name: string;
  attachments: { path: string; file_name: string; mime_type: string; size_bytes: number }[];
  subscriptions: { endpoint: string; p256dh: string; auth: string }[];
}

/** Resend accepts up to 40 MB per email; stay well below. */
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
/** Stop claiming new work after this long, so one call never runs into the time limit. */
const TIME_BUDGET_MS = 60_000;

const BUTTON_LABELS: Record<string, string> = {
  request_submitted: "Review the request",
  sick_recorded: "View sick leave",
  attachment_added: "View the file",
};

function needsSending(status: string) {
  return status === "pending" || status === "failed";
}

async function loadAttachments(
  db: SupabaseClient,
  files: ClaimedNotification["attachments"],
): Promise<{ attachments: EmailAttachment[]; skipped: string[] }> {
  const attachments: EmailAttachment[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const file of files) {
    if (total + file.size_bytes > MAX_ATTACHMENT_BYTES) {
      skipped.push(file.file_name);
      continue;
    }
    const { data, error } = await db.storage.from("leave-files").download(file.path);
    if (error || !data) throw new Error(`Could not read ${file.file_name}: ${error?.message}`);
    const bytes = new Uint8Array(await data.arrayBuffer());
    total += bytes.length;
    attachments.push({ filename: file.file_name, content: bytesToBase64(bytes) });
  }
  return { attachments, skipped };
}

async function deliver(
  db: SupabaseClient,
  n: ClaimedNotification,
  companyName: string,
): Promise<void> {
  const errors: string[] = [];
  let emailStatus: string | null = null;
  let smsStatus: string | null = null;
  let pushStatus: string | null = null;
  const url = n.link ? appUrl() + n.link : appUrl();

  if (needsSending(n.email_status)) {
    const settings = emailSettings();
    if (!settings || !n.recipient_email) {
      emailStatus = "skipped";
    } else {
      try {
        const { attachments, skipped } = await loadAttachments(db, n.attachments);
        const body = skipped.length
          ? `${n.body}\nToo large to attach (open Prop Leave to see): ${skipped.join(", ")}`
          : n.body;
        const { html, text } = renderEmail({
          title: n.title,
          body,
          recipientName: n.recipient_name,
          buttonLabel: BUTTON_LABELS[n.kind] ?? "Open Prop Leave",
          buttonUrl: url,
          companyName,
          attachmentNames: attachments.map((a) => a.filename),
        });
        await sendEmail(
          { to: n.recipient_email, subject: n.title, html, text, attachments },
          settings,
        );
        emailStatus = "sent";
      } catch (error) {
        emailStatus = "failed";
        errors.push(`email: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (needsSending(n.sms_status)) {
    const settings = smsSettings();
    if (!settings || !n.recipient_phone) {
      smsStatus = "skipped";
    } else {
      try {
        await sendSms(n.recipient_phone, renderSms({ title: n.title, body: n.body, url }), settings);
        smsStatus = "sent";
      } catch (error) {
        smsStatus = "failed";
        errors.push(`sms: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (needsSending(n.push_status)) {
    const vapid = vapidSettings();
    if (!vapid || n.subscriptions.length === 0) {
      pushStatus = "skipped";
    } else {
      const message = {
        title: n.title,
        body: n.body.length > 300 ? n.body.slice(0, 297) + "..." : n.body,
        url: n.link ?? "/",
        tag: n.request_id ?? n.id,
      };
      const results = await Promise.all(
        n.subscriptions.map((s) => sendWebPush(s, message, vapid)),
      );
      const gone = n.subscriptions.filter((_, i) => results[i].gone).map((s) => s.endpoint);
      if (gone.length) {
        await db.from("push_subscriptions").delete().in("endpoint", gone);
      }
      const delivered = n.subscriptions.filter((_, i) => results[i].ok).map((s) => s.endpoint);
      if (delivered.length) {
        await db.from("push_subscriptions")
          .update({ last_success_at: new Date().toISOString() })
          .in("endpoint", delivered);
      }
      if (delivered.length) {
        pushStatus = "sent";
      } else if (gone.length === n.subscriptions.length) {
        pushStatus = "skipped";
      } else {
        pushStatus = "failed";
        errors.push(...results.filter((r) => r.error).map((r) => `push: ${r.error}`));
      }
    }
  }

  const { error } = await db.rpc("finish_notification", {
    p_id: n.id,
    p_email_status: emailStatus,
    p_sms_status: smsStatus,
    p_push_status: pushStatus,
    p_error: errors.length ? errors.join("\n") : null,
  });
  if (error) throw new Error(`Could not record delivery: ${error.message}`);
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const secret = notifySecret();
  if (!secret || request.headers.get("x-notify-secret") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const db = createClient(supabaseUrl(), serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings } = await db.from("settings").select("company_name").maybeSingle();
  const companyName = settings?.company_name ?? "Propeller Centre";

  const started = Date.now();
  let delivered = 0;
  let failed = 0;
  while (Date.now() - started < TIME_BUDGET_MS) {
    const { data, error } = await db.rpc("claim_notifications", { p_limit: 20 });
    if (error) {
      console.error("claim_notifications failed", error);
      return Response.json({ error: error.message }, { status: 500 });
    }
    const batch = (data ?? []) as ClaimedNotification[];
    if (batch.length === 0) break;
    for (const notification of batch) {
      try {
        await deliver(db, notification, companyName);
        delivered++;
      } catch (error) {
        failed++;
        console.error("delivery failed", notification.id, error);
      }
    }
  }

  return Response.json({ delivered, failed });
});
