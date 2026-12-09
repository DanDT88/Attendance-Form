// Text messages (SMS) for people without an email address, sent through
// BulkSMS (https://www.bulksms.com, South African) or Twilio
// (https://www.twilio.com). Pure TypeScript with fetch, so the tests can run
// it in Node.

export type SmsConfig =
  | {
    provider: "bulksms";
    /** An API token made under Settings > API Tokens in BulkSMS. */
    tokenId: string;
    tokenSecret: string;
    /** Optional sender ID; leave unset to use BulkSMS's default number. */
    from?: string;
    /** Overridable for tests. */
    apiUrl?: string;
  }
  | {
    provider: "twilio";
    accountSid: string;
    authToken: string;
    /** A Twilio number (+1...), an approved sender ID, or a Messaging Service SID (MG...). */
    from: string;
    /** Overridable for tests. */
    apiUrl?: string;
  };

/**
 * One SMS holds 160 plain characters; longer texts are sent in parts of 153,
 * each charged as one SMS. Keep notifications to two parts.
 */
export const SMS_MAX_PLAIN = 306;
/** With characters outside the plain SMS alphabet, a part holds 67 characters. */
export const SMS_MAX_UNICODE = 134;

// The GSM 03.38 alphabet: phones show these without switching to Unicode.
const GSM_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
const GSM_EXTENDED = new Set("^{}\\[~]|€");

/** Swaps typographic characters for plain ones, so the text stays in the cheaper alphabet. */
export function plainSmsText(text: string): string {
  return text
    .replace(/[–—−]/g, "-")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/…/g, "...")
    .replace(/[   ]/g, " ");
}

/** Length in SMS characters (extended ones count twice), or null if it needs Unicode. */
export function gsmLength(text: string): number | null {
  let n = 0;
  for (const ch of text) {
    if (GSM_BASIC.has(ch)) n += 1;
    else if (GSM_EXTENDED.has(ch)) n += 2;
    else return null;
  }
  return n;
}

function fits(text: string): boolean {
  const gsm = gsmLength(text);
  return gsm === null ? [...text].length <= SMS_MAX_UNICODE : gsm <= SMS_MAX_PLAIN;
}

/**
 * The SMS for a notification: title, body and a link, shortened to two SMS
 * parts. Lines about attached files are left out (an SMS cannot carry them;
 * the link opens them).
 */
export function renderSms(input: { title: string; body: string; url: string }): string {
  const head = `Prop Leave: ${plainSmsText(input.title)}`;
  const tail = input.url;
  const body = plainSmsText(input.body)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/\battached\b/i.test(line))
    .join("\n");

  const join = (b: string) => [head, b, tail].filter(Boolean).join("\n");
  if (fits(join(body))) return join(body);
  const chars = [...body];
  for (let keep = Math.min(chars.length - 1, SMS_MAX_PLAIN); keep > 0; keep--) {
    const shortened = chars.slice(0, keep).join("").trimEnd() + "...";
    if (fits(join(shortened))) return join(shortened);
  }
  return fits(join("")) ? join("") : head.slice(0, 120);
}

function basicAuth(user: string, password: string): string {
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

async function failure(provider: string, response: Response): Promise<Error> {
  const raw = (await response.text()).slice(0, 1000);
  let detail = raw;
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    // BulkSMS answers with {title, detail}; Twilio with {code, message}.
    detail = String(json.detail ?? json.message ?? json.title ?? raw);
  } catch {
    // not JSON: keep the text
  }
  return new Error(`${provider} answered ${response.status}: ${detail}`.slice(0, 500));
}

/** Sends one SMS to a number in international form (+27821234567). */
export async function sendSms(
  to: string,
  text: string,
  config: SmsConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  let response: Response;
  if (config.provider === "bulksms") {
    response = await fetchImpl(
      `${config.apiUrl ?? "https://api.bulksms.com/v1"}/messages?auto-unicode=true`,
      {
        method: "POST",
        headers: {
          Authorization: basicAuth(config.tokenId, config.tokenSecret),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ to, body: text, ...(config.from ? { from: config.from } : {}) }),
      },
    );
  } else {
    const form = new URLSearchParams({ To: to, Body: text });
    if (/^MG[0-9a-f]{32}$/i.test(config.from)) form.set("MessagingServiceSid", config.from);
    else form.set("From", config.from);
    response = await fetchImpl(
      `${config.apiUrl ?? "https://api.twilio.com"}/2010-04-01/Accounts/${
        encodeURIComponent(config.accountSid)
      }/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: basicAuth(config.accountSid, config.authToken),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      },
    );
  }
  if (!response.ok) throw await failure(config.provider === "bulksms" ? "BulkSMS" : "Twilio", response);
  await response.body?.cancel();
}
