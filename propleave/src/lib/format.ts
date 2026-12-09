import { formatPhone } from "../../supabase/functions/_shared/phone.ts";
import type { LeaveStatus, LeaveType } from "./types";

export { formatPhone };

/** How to reach someone: their email address, or their cellphone number. */
export function contactLabel(p: { email: string | null; phone: string | null }): string {
  return p.email ?? (p.phone ? formatPhone(p.phone) : "");
}

/** How someone gets their messages: "email", or "SMS" for people with only a cellphone number. */
export function messagesBy(p: { email: string | null }): "email" | "SMS" {
  return p.email ? "email" : "SMS";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Parses "YYYY-MM-DD" without time zones getting involved. */
function parts(date: string) {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return { y, m, d, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** "Mon 15 Dec 2026"; without the year when it is this year and `short`. */
export function formatDate(date: string, options: { short?: boolean; weekday?: boolean } = {}) {
  const { y, m, d, weekday } = parts(date);
  const showYear = !options.short || y !== Number(todayIso().slice(0, 4));
  return [
    options.weekday === false ? null : WEEKDAYS[weekday],
    d,
    MONTHS[m - 1],
    showYear ? y : null,
  ]
    .filter((x) => x !== null)
    .join(" ");
}

export function periodLabel(r: {
  start_date: string;
  end_date: string;
  start_half: boolean;
  end_half: boolean;
}) {
  if (r.start_date === r.end_date) {
    const part = r.start_half ? " (afternoon)" : r.end_half ? " (morning)" : "";
    return formatDate(r.start_date, { short: true }) + part;
  }
  return (
    formatDate(r.start_date, { short: true }) +
    (r.start_half ? " (afternoon)" : "") +
    " – " +
    formatDate(r.end_date, { short: true }) +
    (r.end_half ? " (morning)" : "")
  );
}

/** 12.5, 1.25, 30 */
export function formatNumber(n: number | null | undefined) {
  if (n === null || n === undefined || Number.isNaN(n)) return "–";
  return String(Math.round(n * 100) / 100);
}

export function formatDays(n: number) {
  return `${formatNumber(n)} ${n === 1 ? "day" : "days"}`;
}

export const TYPE_LABEL: Record<LeaveType, string> = {
  annual: "Annual leave",
  family: "Family responsibility",
  sick: "Sick leave",
};

export const TYPE_SHORT: Record<LeaveType, string> = {
  annual: "Annual",
  family: "Family",
  sick: "Sick",
};

export function statusLabel(status: LeaveStatus, type: LeaveType) {
  if (type === "sick" && status === "approved") return "Recorded";
  return { pending: "Pending", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" }[status];
}

export const ROLE_LABEL = { user: "Employee", director: "Director", admin: "Administrator" } as const;

/** Today in South Africa as "YYYY-MM-DD". */
export function todayIso() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());
}

export function addDaysIso(date: string, days: number) {
  const { y, m, d } = parts(date);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function formatDateTime(iso: string) {
  const dt = new Date(iso);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(dt);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Johannesburg",
    hour: "2-digit",
    minute: "2-digit",
  }).format(dt);
  return `${formatDate(date, { short: true })}, ${time}`;
}

export function timeAgo(iso: string) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)} d ago`;
  return formatDateTime(iso);
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function firstName(name: string) {
  return name.trim().split(/\s+/)[0];
}
