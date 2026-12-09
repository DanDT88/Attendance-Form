// Every call the app makes to Supabase. Errors come back as plain Error objects
// whose message can be shown to the person as it is.

import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import type {
  Adjustment,
  AppNotification,
  Balance,
  LeaveRow,
  LeaveStatus,
  LeaveType,
  Preview,
  Profile,
  RequestDetail,
  Settings,
  TeamRow,
} from "./types";

function fail(error: { message: string } | null): never {
  const message = error?.message ?? "Something went wrong.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) {
    throw new Error("No connection. Check your internet and try again.");
  }
  throw new Error(message);
}

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) fail(error);
  return data as T;
}

export interface Period {
  start_date: string;
  end_date: string;
  start_half: boolean;
  end_half: boolean;
}

// --- Reading -----------------------------------------------------------------

export const getBalances = (userId?: string) =>
  rpc<Balance[]>("get_balances", userId ? { p_user: userId } : {});

export const listRequests = (options: { userId?: string; status?: LeaveStatus; limit?: number } = {}) =>
  rpc<LeaveRow[]>("list_requests", {
    p_user: options.userId ?? null,
    p_status: options.status ?? null,
    p_limit: options.limit ?? 200,
  });

export const getRequest = (id: string) => rpc<RequestDetail>("get_request", { p_id: id });

export const teamOverview = () => rpc<TeamRow[]>("team_overview");

export const listAdjustments = (userId?: string) =>
  rpc<Adjustment[]>("list_adjustments", userId ? { p_user: userId } : {});

export const previewLeave = (type: LeaveType, period: Period, userId?: string) =>
  rpc<Preview>("preview_leave", {
    p_leave_type: type,
    p_start_date: period.start_date,
    p_end_date: period.end_date,
    p_start_half: period.start_half,
    p_end_half: period.end_half,
    p_user: userId ?? null,
  });

export async function getProfile(id: string): Promise<Profile | null> {
  const { data, error } = await supabase.from("profiles").select("*").eq("id", id).maybeSingle();
  if (error) fail(error);
  return data as Profile | null;
}

export async function listProfiles(): Promise<Profile[]> {
  const { data, error } = await supabase.from("profiles").select("*").order("full_name");
  if (error) fail(error);
  return data as Profile[];
}

export async function listNotifications(limit = 50): Promise<AppNotification[]> {
  const { data, error } = await supabase
    .from("notifications")
    .select("id, kind, title, body, link, read_at, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) fail(error);
  return data as AppNotification[];
}

export async function unreadCount(): Promise<number> {
  const { count, error } = await supabase
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .is("read_at", null);
  if (error) fail(error);
  return count ?? 0;
}

export const markRead = (ids?: string[]) =>
  rpc<void>("mark_notifications_read", ids ? { p_ids: ids } : {});

export async function getSettings(): Promise<Settings> {
  const { data, error } = await supabase
    .from("settings")
    .select("company_name, working_days, default_annual_days, family_days_per_year, sick_days_per_cycle")
    .single();
  if (error) fail(error);
  return data as Settings;
}

export async function listExtraHolidays(): Promise<{ day: string; name: string }[]> {
  const { data, error } = await supabase.from("extra_holidays").select("day, name").order("day");
  if (error) fail(error);
  return data ?? [];
}

export const publicHolidays = (from: string, to: string) =>
  rpc<{ day: string; name: string }[]>("public_holidays", { p_from: from, p_to: to });

// --- Files ---------------------------------------------------------------------

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  heif: "image/heif",
  webp: "image/webp",
};
export const ACCEPTED_FILES = ".pdf,.doc,.docx,.jpg,.jpeg,.png,.heic,.heif,.webp,image/*";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The file's type, or an error message if it cannot be uploaded. */
export function checkFile(file: File): { type: string } | { error: string } {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = Object.values(MIME_BY_EXTENSION).includes(file.type)
    ? file.type
    : MIME_BY_EXTENSION[extension];
  if (!type) return { error: `${file.name}: only PDF, Word documents and photos can be attached.` };
  if (file.size > MAX_FILE_BYTES) return { error: `${file.name} is larger than 10 MB.` };
  return { type };
}

/** Uploads files for a request; returns what the database functions expect. */
async function uploadFiles(ownerId: string, requestId: string, files: File[]) {
  const uploaded: { path: string; name: string }[] = [];
  for (const file of files) {
    const checked = checkFile(file);
    if ("error" in checked) throw new Error(checked.error);
    const safe = file.name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80) || "file";
    const path = `${ownerId}/${requestId}/${crypto.randomUUID().slice(0, 8)}-${safe}`;
    const { error } = await supabase.storage
      .from("leave-files")
      .upload(path, file, { contentType: checked.type, upsert: false });
    if (error) fail({ message: `Could not upload ${file.name}: ${error.message}` });
    uploaded.push({ path, name: file.name });
  }
  return uploaded;
}

export async function openFile(path: string) {
  const { data, error } = await supabase.storage.from("leave-files").createSignedUrl(path, 120);
  if (error || !data) fail(error ?? { message: "Could not open the file." });
  return data.signedUrl;
}

// --- Writing -------------------------------------------------------------------

export async function requestLeave(
  ownerId: string,
  input: { type: LeaveType; period: Period; reason: string; files: File[] },
) {
  const id = crypto.randomUUID();
  const files = await uploadFiles(ownerId, id, input.files);
  return rpc<string>("request_leave", {
    p_id: id,
    p_leave_type: input.type,
    p_start_date: input.period.start_date,
    p_end_date: input.period.end_date,
    p_start_half: input.period.start_half,
    p_end_half: input.period.end_half,
    p_reason: input.reason,
    p_files: files,
  });
}

export async function recordSickLeave(input: {
  employeeId: string;
  forSomeoneElse: boolean;
  period: Period;
  reason: string;
  files: File[];
}) {
  const id = crypto.randomUUID();
  const files = await uploadFiles(input.employeeId, id, input.files);
  return rpc<string>("record_sick_leave", {
    p_id: id,
    p_user: input.forSomeoneElse ? input.employeeId : null,
    p_start_date: input.period.start_date,
    p_end_date: input.period.end_date,
    p_start_half: input.period.start_half,
    p_end_half: input.period.end_half,
    p_reason: input.reason,
    p_files: files,
  });
}

export async function addAttachments(request: { id: string; user_id: string }, files: File[]) {
  const uploaded = await uploadFiles(request.user_id, request.id, files);
  return rpc<string[]>("add_attachments", { p_request_id: request.id, p_files: uploaded });
}

export const decideLeave = (id: string, approve: boolean, note: string) =>
  rpc<void>("decide_leave", { p_id: id, p_approve: approve, p_note: note });

export const cancelLeave = (id: string, note: string) =>
  rpc<void>("cancel_leave", { p_id: id, p_note: note });

export const adjustBalance = (input: {
  userId: string;
  type: LeaveType;
  days: number;
  reason: string;
  effectiveDate: string;
}) =>
  rpc<string>("adjust_balance", {
    p_user: input.userId,
    p_leave_type: input.type,
    p_days: input.days,
    p_reason: input.reason,
    p_effective_date: input.effectiveDate,
  });

export async function updateSettings(values: Partial<Settings>) {
  const { error } = await supabase.from("settings").update(values).eq("id", true);
  if (error) fail(error);
}

export async function addExtraHoliday(day: string, name: string) {
  const { error } = await supabase.from("extra_holidays").insert({ day, name });
  if (error) fail(error.code === "23505" ? { message: "That date is already a holiday." } : error);
}

export async function removeExtraHoliday(day: string) {
  const { error } = await supabase.from("extra_holidays").delete().eq("day", day);
  if (error) fail(error);
}

// --- Administrator ---------------------------------------------------------------

/** Create and update take an email address or a cellphone number (the other one null). */
export type AdminAction =
  | ({ action: "create"; email: string | null; phone: string | null; password: string } & Record<string, unknown>)
  | ({ action: "update"; id: string } & Record<string, unknown>)
  | { action: "set_active"; id: string; active: boolean }
  | { action: "delete"; id: string }
  | { action: "test_sms"; phone: string };

export async function adminUsers(body: AdminAction): Promise<{ id: string }> {
  const { data, error } = await supabase.functions.invoke("admin-users", { body });
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const detail = await error.context.json().catch(() => null);
      fail({ message: detail?.error ?? "The request was refused." });
    }
    fail(error);
  }
  return data;
}
