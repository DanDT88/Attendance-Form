// Web Push without dependencies: VAPID authentication (RFC 8292) and aes128gcm
// payload encryption (RFC 8291), using only the Web Crypto API. It runs on Deno
// (Supabase Edge Functions) and on Node 20+ (the tests).

export interface PushTarget {
  endpoint: string;
  /** The browser's P-256 public key, base64url (65 bytes uncompressed). */
  p256dh: string;
  /** The browser's 16-byte auth secret, base64url. */
  auth: string;
}

export interface VapidKeys {
  /** base64url, 65-byte uncompressed P-256 point, as made by `npx web-push generate-vapid-keys`. */
  publicKey: string;
  /** base64url, 32-byte private scalar. */
  privateKey: string;
  /** "mailto:someone@example.com" or an https URL, so push services can reach you. */
  subject: string;
}

export interface PushResult {
  ok: boolean;
  status: number;
  /** The subscription no longer exists (404/410) and should be deleted. */
  gone: boolean;
  error?: string;
}

const encoder = new TextEncoder();

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** Record size written in the header; one record must hold the whole message. */
const RECORD_SIZE = 4096;
/** Largest payload that fits one record: record size - 16 (GCM tag) - 1 (delimiter). */
export const MAX_PAYLOAD_BYTES = RECORD_SIZE - 17;

/**
 * Encrypts a push message for one browser (RFC 8291, "aes128gcm").
 * `options` exist for tests; normally a fresh key pair and salt are made.
 */
export async function encryptPayload(
  payload: Uint8Array,
  target: Pick<PushTarget, "p256dh" | "auth">,
  options: { salt?: Uint8Array; keyPair?: CryptoKeyPair } = {},
): Promise<Uint8Array> {
  if (payload.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Push payload is ${payload.length} bytes; the limit is ${MAX_PAYLOAD_BYTES}.`);
  }
  const uaPublic = base64UrlToBytes(target.p256dh);
  const authSecret = base64UrlToBytes(target.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("Invalid p256dh key.");
  if (authSecret.length !== 16) throw new Error("Invalid auth secret.");

  const asKeys = options.keyPair ??
    (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]) as CryptoKeyPair);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeys.privateKey, 256),
  );

  const keyInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  // A single record: the payload followed by the 0x02 "last record" delimiter.
  const record = concat(payload, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce as BufferSource }, aesKey, record as BufferSource),
  );

  // Header: salt (16) | record size (4, big-endian) | key id length (1) | key id
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

async function importVapidKey(vapid: VapidKeys): Promise<CryptoKey> {
  const pub = base64UrlToBytes(vapid.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("VAPID_PUBLIC_KEY is not a P-256 public key.");
  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: vapid.privateKey,
      x: bytesToBase64Url(pub.slice(1, 33)),
      y: bytesToBase64Url(pub.slice(33, 65)),
      ext: true,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** The Authorization header value for one push service (RFC 8292). */
export async function vapidAuthorization(
  endpoint: string,
  vapid: VapidKeys,
  now: number = Date.now(),
): Promise<string> {
  const segment = (value: unknown) => bytesToBase64Url(encoder.encode(JSON.stringify(value)));
  const unsigned = segment({ typ: "JWT", alg: "ES256" }) + "." + segment({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: vapid.subject,
  });
  const key = await importVapidKey(vapid);
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned)),
  );
  return `vapid t=${unsigned}.${bytesToBase64Url(signature)}, k=${vapid.publicKey}`;
}

/** Sends one push message. Never throws; network failures come back as status 0. */
export async function sendWebPush(
  target: PushTarget,
  message: unknown,
  vapid: VapidKeys,
  options: { ttlSeconds?: number; fetchImpl?: typeof fetch } = {},
): Promise<PushResult> {
  try {
    const body = await encryptPayload(encoder.encode(JSON.stringify(message)), target);
    const response = await (options.fetchImpl ?? fetch)(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuthorization(target.endpoint, vapid),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(options.ttlSeconds ?? 4 * 24 * 60 * 60),
        Urgency: "high",
      },
      body: body as BufferSource,
    });
    if (response.ok) {
      await response.body?.cancel();
      return { ok: true, status: response.status, gone: false };
    }
    const text = (await response.text()).slice(0, 300);
    return {
      ok: false,
      status: response.status,
      gone: response.status === 404 || response.status === 410,
      error: `Push service answered ${response.status}: ${text}`,
    };
  } catch (error) {
    return { ok: false, status: 0, gone: false, error: String(error) };
  }
}
