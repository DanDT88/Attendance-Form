// The push encryption, checked by decrypting with http_ece (the reference
// implementation the web-push library uses), and the VAPID signature.

import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  encryptPayload,
  MAX_PAYLOAD_BYTES,
  sendWebPush,
  vapidAuthorization,
} from "../supabase/functions/_shared/webpush";

const require = createRequire(import.meta.url);
const ece = require("http_ece") as {
  decrypt(buffer: Buffer, params: Record<string, unknown>): Buffer;
};

/** A browser's side of a subscription. */
function browser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    target: {
      endpoint: "https://push.example.net/send/abc",
      p256dh: bytesToBase64Url(ecdh.getPublicKey()),
      auth: bytesToBase64Url(auth),
    },
  };
}

function decrypt(body: Uint8Array, b: ReturnType<typeof browser>) {
  return ece
    .decrypt(Buffer.from(body), {
      version: "aes128gcm",
      privateKey: b.ecdh,
      authSecret: b.auth,
    })
    .toString("utf8");
}

/** A VAPID key pair in the format `web-push generate-vapid-keys` prints. */
function vapidKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: bytesToBase64Url(ecdh.getPublicKey()),
    privateKey: bytesToBase64Url(ecdh.getPrivateKey()),
    subject: "mailto:leave@example.com",
  };
}

describe("web push", () => {
  it("encrypts so that the browser can decrypt", async () => {
    const b = browser();
    const message = JSON.stringify({ title: "Leave approved", body: "Enjoy your holiday ✈️" });
    const body = await encryptPayload(new TextEncoder().encode(message), b.target);
    expect(decrypt(body, b)).toBe(message);
  });

  it("uses a fresh key and salt for every message", async () => {
    const b = browser();
    const data = new TextEncoder().encode("same");
    const one = await encryptPayload(data, b.target);
    const two = await encryptPayload(data, b.target);
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(false);
  });

  it("refuses payloads that do not fit one record", async () => {
    const b = browser();
    await expect(encryptPayload(new Uint8Array(MAX_PAYLOAD_BYTES + 1), b.target)).rejects.toThrow(
      /limit/,
    );
    const largest = await encryptPayload(new Uint8Array(MAX_PAYLOAD_BYTES).fill(65), b.target);
    expect(decrypt(largest, b)).toHaveLength(MAX_PAYLOAD_BYTES);
  });

  it("signs a VAPID token the push service can verify", async () => {
    const keys = vapidKeys();
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/xyz", keys, 1_700_000_000_000);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, token, k] = match!;
    expect(k).toBe(keys.publicKey);

    const [h, c, s] = token.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_700_000_000 + 12 * 3600,
      sub: "mailto:leave@example.com",
    });

    const pub = base64UrlToBytes(keys.publicKey);
    const publicKey = createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(pub.slice(1, 33)).toString("base64url"),
        y: Buffer.from(pub.slice(33, 65)).toString("base64url"),
      },
      format: "jwk",
    });
    const ok = verify(
      "sha256",
      Buffer.from(`${h}.${c}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(s, "base64url"),
    );
    expect(ok).toBe(true);
  });

  it("sends the right headers and reports dead subscriptions", async () => {
    const b = browser();
    const keys = vapidKeys();
    let seen: { url: string; init: RequestInit } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response("", { status: 201 });
    }) as unknown as typeof fetch;

    const ok = await sendWebPush(b.target, { title: "Hi" }, keys, { fetchImpl: fakeFetch });
    expect(ok).toEqual({ ok: true, status: 201, gone: false });
    const headers = seen!.init.headers as Record<string, string>;
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.Authorization).toMatch(/^vapid t=/);
    expect(decrypt(seen!.init.body as Uint8Array, b)).toBe('{"title":"Hi"}');

    const gone = await sendWebPush(b.target, {}, keys, {
      fetchImpl: (async () => new Response("expired", { status: 410 })) as unknown as typeof fetch,
    });
    expect(gone).toMatchObject({ ok: false, status: 410, gone: true });
  });
});
