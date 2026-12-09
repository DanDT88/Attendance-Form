// Cellphone numbers and SMS: number clean-up, the stand-in login email, the
// text of a notification SMS, and the requests sent to BulkSMS and Twilio.

import { describe, expect, it } from "vitest";
import {
  formatPhone,
  isPhoneLoginEmail,
  loginEmailFor,
  normalisePhone,
  phoneLoginEmail,
} from "../supabase/functions/_shared/phone";
import { gsmLength, renderSms, sendSms, SMS_MAX_PLAIN, SMS_MAX_UNICODE } from "../supabase/functions/_shared/sms";
import { cleanContact, cleanEmail, InputError } from "../supabase/functions/_shared/users";

describe("cellphone numbers", () => {
  it("reads South African and international numbers", () => {
    expect(normalisePhone("082 123 4567")).toBe("+27821234567");
    expect(normalisePhone("082-123-4567")).toBe("+27821234567");
    expect(normalisePhone("(082) 123 4567")).toBe("+27821234567");
    expect(normalisePhone("+27 82 123 4567")).toBe("+27821234567");
    expect(normalisePhone("27821234567")).toBe("+27821234567");
    expect(normalisePhone("0027821234567")).toBe("+27821234567");
    expect(normalisePhone("+44 7700 900123")).toBe("+447700900123");
  });

  it("refuses what is not a phone number", () => {
    for (const bad of ["", "hello", "082 123 456", "082 123 45678", "+27 82 123 45", "+0821234567", "12345"]) {
      expect(normalisePhone(bad), bad).toBeNull();
    }
  });

  it("makes a stand-in login email that the sign-in page finds again", () => {
    const email = phoneLoginEmail("+27821234567");
    expect(email).toBe("27821234567@phone.propleave.invalid");
    expect(isPhoneLoginEmail(email)).toBe(true);
    expect(loginEmailFor(" 082 123 4567 ")).toBe(email);
    expect(loginEmailFor("+27821234567")).toBe(email);
    expect(loginEmailFor("Lerato@Example.co.za ")).toBe("lerato@example.co.za");
    expect(loginEmailFor("not a number")).toBeNull();
  });

  it("shows South African numbers the local way", () => {
    expect(formatPhone("+27821234567")).toBe("082 123 4567");
    expect(formatPhone("+447700900123")).toBe("+447700900123");
  });

  it("takes an email address or a cellphone number, not both", () => {
    expect(cleanContact({ email: "A@Example.com" })).toEqual({
      email: "a@example.com",
      phone: null,
      loginEmail: "a@example.com",
    });
    expect(cleanContact({ email: "", phone: "082 123 4567" })).toEqual({
      email: null,
      phone: "+27821234567",
      loginEmail: "27821234567@phone.propleave.invalid",
    });
    expect(cleanContact({ email: null, phone: "082 123 4567" }).phone).toBe("+27821234567");
    expect(() => cleanContact({})).toThrow(InputError);
    expect(() => cleanContact({ email: "a@example.com", phone: "0821234567" })).toThrow(/not both/);
    expect(() => cleanContact({ phone: "123" })).toThrow(/valid cellphone number/);
    // Nobody can take over a cellphone login by typing its stand-in email.
    expect(() => cleanEmail("27821234567@phone.propleave.invalid")).toThrow(InputError);
  });
});

describe("notification SMS", () => {
  const url = "https://leave.example.co.za/requests/0b6f3f0e-8a7d-4b8e-9c55-2f1d1c7a9e11";

  it("has the title, the body and a link, in the plain SMS alphabet", () => {
    const text = renderSms({
      title: "Leave not approved",
      body:
        "Your annual leave for Wed 30 Dec 2026 – Thu 31 Dec 2026 (2 days) was rejected by Thandi Mokoena.\nReason: We’re short-staffed…",
      url,
    });
    expect(text).toBe(
      "Prop Leave: Leave not approved\n" +
        "Your annual leave for Wed 30 Dec 2026 - Thu 31 Dec 2026 (2 days) was rejected by Thandi Mokoena.\n" +
        "Reason: We're short-staffed...\n" +
        url,
    );
    expect(gsmLength(text)).not.toBeNull();
  });

  it("leaves out the lines about attached files", () => {
    const text = renderSms({
      title: "Sick leave: Sipho Nkosi",
      body: "Sipho Nkosi recorded sick leave: Mon 7 Dec 2026 (1 day).\nThe sick note is attached.",
      url,
    });
    expect(text).not.toMatch(/attached/);
    expect(text).toContain("Sipho Nkosi recorded sick leave");
  });

  it("is cut to two SMS parts, keeping the link", () => {
    const text = renderSms({ title: "Leave request from Johan Botha", body: "Reason: " + "long ".repeat(200), url });
    expect(gsmLength(text)).toBeLessThanOrEqual(SMS_MAX_PLAIN);
    expect(gsmLength(text)).toBeGreaterThan(SMS_MAX_PLAIN - 10);
    expect(text.endsWith("...\n" + url)).toBe(true);
  });

  it("is cut shorter when it needs Unicode", () => {
    const text = renderSms({ title: "Leave approved", body: "Note: 好 " + "x".repeat(300), url });
    expect(gsmLength(text)).toBeNull();
    expect([...text].length).toBeLessThanOrEqual(SMS_MAX_UNICODE);
    expect(text.endsWith(url)).toBe(true);
  });
});

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function fakeFetch(status: number, reply: string, sent: Sent[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    sent.push({ url: String(input), headers, body: String(init?.body) });
    return new Response(reply, { status });
  }) as typeof fetch;
}

describe("sending an SMS", () => {
  it("posts JSON to BulkSMS with the API token", async () => {
    const sent: Sent[] = [];
    await sendSms(
      "+27821234567",
      "Hello",
      { provider: "bulksms", tokenId: "id", tokenSecret: "secret" },
      fakeFetch(201, '[{"id":"1"}]', sent),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://api.bulksms.com/v1/messages?auto-unicode=true");
    expect(sent[0].headers.authorization).toBe("Basic " + Buffer.from("id:secret").toString("base64"));
    expect(sent[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(sent[0].body)).toEqual({ to: "+27821234567", body: "Hello" });
  });

  it("adds the sender ID when there is one", async () => {
    const sent: Sent[] = [];
    await sendSms(
      "+27821234567",
      "Hello",
      { provider: "bulksms", tokenId: "id", tokenSecret: "secret", from: "PropLeave", apiUrl: "http://fake/v1" },
      fakeFetch(201, "[]", sent),
    );
    expect(sent[0].url).toBe("http://fake/v1/messages?auto-unicode=true");
    expect(JSON.parse(sent[0].body).from).toBe("PropLeave");
  });

  it("posts a form to Twilio, with a number or a messaging service", async () => {
    const sent: Sent[] = [];
    const fetchImpl = fakeFetch(201, '{"sid":"SM1"}', sent);
    await sendSms("+27821234567", "Hello", { provider: "twilio", accountSid: "AC1", authToken: "tok", from: "+15005550006" }, fetchImpl);
    const service = "MG" + "0".repeat(32);
    await sendSms("+27821234567", "Hello", { provider: "twilio", accountSid: "AC1", authToken: "tok", from: service }, fetchImpl);

    expect(sent[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    expect(sent[0].headers.authorization).toBe("Basic " + Buffer.from("AC1:tok").toString("base64"));
    expect(sent[0].headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(sent[0].body))).toEqual({
      To: "+27821234567",
      Body: "Hello",
      From: "+15005550006",
    });
    expect(new URLSearchParams(sent[1].body).get("MessagingServiceSid")).toBe(service);
    expect(new URLSearchParams(sent[1].body).get("From")).toBeNull();
  });

  it("explains what the provider said when it refuses", async () => {
    await expect(
      sendSms(
        "+27821234567",
        "Hello",
        { provider: "bulksms", tokenId: "id", tokenSecret: "wrong" },
        fakeFetch(401, '{"title":"Unauthorized","detail":"Invalid credentials","status":401}', []),
      ),
    ).rejects.toThrow("BulkSMS answered 401: Invalid credentials");
    await expect(
      sendSms(
        "+27821234567",
        "Hello",
        { provider: "twilio", accountSid: "AC1", authToken: "tok", from: "+15005550006" },
        fakeFetch(400, '{"code":21211,"message":"The \'To\' number is not a valid phone number.","status":400}', []),
      ),
    ).rejects.toThrow("Twilio answered 400: The 'To' number is not a valid phone number.");
  });
});
