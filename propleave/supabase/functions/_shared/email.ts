// Emails for Prop Leave, sent through Resend's HTTP API (https://resend.com).

export interface EmailAttachment {
  filename: string;
  /** File contents, base64. */
  content: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

export interface EmailConfig {
  apiKey: string;
  /** e.g. "Prop Leave <leave@propellercentre.co.za>" (the domain must be verified in Resend). */
  from: string;
  /** Overridable for tests. */
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function sendEmail(message: EmailMessage, config: EmailConfig): Promise<void> {
  const response = await (config.fetchImpl ?? fetch)(
    `${config.apiUrl ?? "https://api.resend.com"}/emails`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: config.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        attachments: message.attachments?.length ? message.attachments : undefined,
      }),
    },
  );
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Resend answered ${response.status}: ${detail}`);
  }
  await response.body?.cancel();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface RenderInput {
  title: string;
  /** Plain text; line breaks are kept. */
  body: string;
  recipientName?: string;
  buttonLabel?: string;
  buttonUrl?: string;
  companyName: string;
  attachmentNames?: string[];
}

/** A plain, mobile-friendly email with one button. */
export function renderEmail(input: RenderInput): { html: string; text: string } {
  const greeting = input.recipientName ? `Hi ${input.recipientName.split(" ")[0]},` : "Hi,";
  const paragraphs = input.body
    .split("\n")
    .map((line) => `<p style="margin:0 0 12px">${escapeHtml(line)}</p>`)
    .join("");
  const files = input.attachmentNames?.length
    ? `<p style="margin:0 0 12px;color:#475569">Attached: ${
      input.attachmentNames.map(escapeHtml).join(", ")
    }</p>`
    : "";
  const button = input.buttonUrl
    ? `<p style="margin:20px 0 4px"><a href="${escapeHtml(input.buttonUrl)}"
        style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;
        font-weight:600;padding:12px 20px;border-radius:10px">${
      escapeHtml(input.buttonLabel ?? "Open Prop Leave")
    }</a></p>`
    : "";

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f1f5f9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
  style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;
  color:#0f172a;font-size:15px;line-height:1.5">
<tr><td style="background:#0f2a5c;color:#ffffff;padding:16px 24px;font-weight:700;font-size:17px">
  Prop Leave <span style="font-weight:400;opacity:.75">· ${escapeHtml(input.companyName)}</span>
</td></tr>
<tr><td style="padding:24px">
  <h1 style="margin:0 0 16px;font-size:19px">${escapeHtml(input.title)}</h1>
  <p style="margin:0 0 12px">${escapeHtml(greeting)}</p>
  ${paragraphs}
  ${files}
  ${button}
</td></tr>
<tr><td style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:12px">
  You get this email because you use Prop Leave at ${escapeHtml(input.companyName)}.
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

  const text = [
    greeting,
    "",
    input.body,
    input.attachmentNames?.length ? `\nAttached: ${input.attachmentNames.join(", ")}` : "",
    input.buttonUrl ? `\n${input.buttonLabel ?? "Open Prop Leave"}: ${input.buttonUrl}` : "",
    "",
    `-- Prop Leave · ${input.companyName}`,
  ].join("\n");

  return { html, text };
}

/** Base64 of a file, in chunks so large files do not overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
