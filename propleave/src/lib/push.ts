// Push notifications on this device: asking permission, subscribing, and
// telling the database where to send them.

import { supabase } from "./supabase";

const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;

export type PushState =
  | "unsupported" // this browser cannot do push
  | "ios-install" // iPhone/iPad: only works once added to the Home Screen
  | "not-configured" // the app was built without a VAPID key
  | "denied" // the person blocked notifications for this site
  | "off"
  | "on"
  | "demo"; // the in-browser demo, which has no service worker

export function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function supported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function registration() {
  return navigator.serviceWorker.ready;
}

export async function pushState(): Promise<PushState> {
  if (import.meta.env.VITE_DEMO) return "demo";
  if (isIos() && !isStandalone()) return "ios-install";
  if (!supported()) return "unsupported";
  if (!vapidKey) return "not-configured";
  if (Notification.permission === "denied") return "denied";
  const sub = await (await registration()).pushManager.getSubscription();
  return sub && Notification.permission === "granted" ? "on" : "off";
}

function keyBytes(base64url: string) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function save(sub: PushSubscription) {
  const json = sub.toJSON();
  const { error } = await supabase.rpc("save_push_subscription", {
    p_endpoint: sub.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_user_agent: navigator.userAgent,
  });
  if (error) throw new Error(error.message);
}

export async function enablePush(): Promise<PushState> {
  if (!vapidKey || !supported()) return pushState();
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return pushState();
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(vapidKey),
    });
  }
  await save(sub);
  return "on";
}

export async function disablePush(): Promise<PushState> {
  await removeThisDevice();
  return pushState();
}

/** Stops push to this device, e.g. before someone else signs in on it. */
export async function removeThisDevice() {
  if (import.meta.env.VITE_DEMO || !supported()) return;
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  await supabase.rpc("remove_push_subscription", { p_endpoint: sub.endpoint });
  await sub.unsubscribe();
}

/** Keeps the database's copy of this device's subscription current. */
export async function refreshSubscription() {
  if (import.meta.env.VITE_DEMO || !supported() || !vapidKey || Notification.permission !== "granted") return;
  const sub = await (await registration()).pushManager.getSubscription();
  if (sub) await save(sub);
}
