export type Role = "user" | "director" | "admin";
export type LeaveType = "annual" | "family" | "sick";
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface Profile {
  id: string;
  /** Everyone has an email address or a cellphone number (+27...), not both. */
  email: string | null;
  phone: string | null;
  full_name: string;
  role: Role;
  job_title: string | null;
  has_leave: boolean;
  start_date: string;
  annual_days_per_year: number;
  opening_date: string;
  opening_annual: number;
  opening_family: number | null;
  opening_sick: number | null;
  active: boolean;
  created_at: string;
}

export interface Balance {
  leave_type: LeaveType;
  available: number;
  pending: number;
  taken: number;
  credited: number;
  period_start: string;
  period_end: string | null;
  accrual_per_month: number | null;
  /** Annual only: the opening balance entered for someone who already worked here, if its date is this year (else 0). */
  brought_in: number | null;
  /** Annual only: months of this year counted so far, the current one included. */
  months_credited: number | null;
  /** Annual only: directors' adjustments this year. */
  adjusted: number | null;
  /** Annual only: leave approved or waiting in later years, which comes out of those years' days. */
  booked_later: number | null;
}

export interface LeaveRow {
  id: string;
  user_id: string;
  employee_name: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  start_half: boolean;
  end_half: boolean;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  created_at: string;
  decided_at: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  cancelled_at: string | null;
  cancelled_by_name: string | null;
  cancel_note: string | null;
  created_by_name: string | null;
  attachment_count: number;
}

export interface Attachment {
  id: string;
  path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface RequestDetail extends LeaveRow {
  employee_email: string | null;
  attachments: Attachment[];
  balances: Balance[];
  permissions: {
    can_decide: boolean;
    can_cancel: boolean;
    cancel_needs_note: boolean;
    can_attach: boolean;
  };
}

export interface TeamRow {
  user_id: string;
  full_name: string;
  email: string | null;
  job_title: string | null;
  role: Role;
  start_date: string;
  annual_available: number;
  annual_pending: number;
  /** Next year's annual leave as at 1 January, for requests in next year. */
  annual_next_available: number;
  annual_next_pending: number;
  family_available: number;
  family_pending: number;
  sick_available: number;
  pending_requests: number;
  away_today: boolean;
  next_leave_start: string | null;
}

export interface Adjustment {
  id: string;
  leave_type: LeaveType;
  days: number;
  reason: string;
  effective_date: string;
  created_at: string;
  created_by_name: string | null;
}

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface Preview {
  ok: boolean;
  days?: number;
  message?: string;
  holidays: { day: string; name: string }[];
  available: number | null;
  pending: number | null;
  /** Annual only: the year the leave is in, and the day its balance is read on (today, or 1 January for a later year). */
  year?: number;
  balance_on?: string;
}

export interface Settings {
  company_name: string;
  working_days: number[];
  default_annual_days: number;
  family_days_per_year: number;
  sick_days_per_cycle: number;
}
