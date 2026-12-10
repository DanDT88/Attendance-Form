import { useState, type FormEvent } from "react";
import { adjustBalance, cancelLeave, decideLeave } from "../lib/api";
import { formatDays, periodLabel, todayIso, TYPE_LABEL } from "../lib/format";
import { useToast } from "../lib/toast";
import type { LeaveRow, LeaveType } from "../lib/types";
import { Modal, Segmented } from "./Bits";

/** Approve or reject, with a note that goes to the employee. */
export function DecideDialog({
  request,
  approve,
  onClose,
  onDone,
}: {
  request: Pick<LeaveRow, "id" | "employee_name" | "leave_type" | "days" | "start_date" | "end_date" | "start_half" | "end_half">;
  approve: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await decideLeave(request.id, approve, note);
      toast(approve ? `Approved. ${request.employee_name} has been told.` : `Rejected. ${request.employee_name} has been told.`);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={approve ? "Approve leave" : "Reject leave"} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <p className="dialog-summary">
          <strong>{request.employee_name}</strong>
          <br />
          {TYPE_LABEL[request.leave_type]} · {formatDays(request.days)}
          <br />
          {periodLabel(request)}
        </p>
        <label className="field">
          <span>{approve ? "Message to the employee (optional)" : "Reason (sent to the employee)"}</span>
          <textarea
            rows={3}
            value={note}
            required={!approve}
            maxLength={1000}
            placeholder={approve ? "e.g. Enjoy your break!" : "e.g. We are short-staffed that week"}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {error ? <div className="field-error">{error}</div> : null}
        <button type="submit" className={approve ? "button button-approve" : "button button-reject"} disabled={busy}>
          {busy ? "Saving…" : approve ? "Approve" : "Reject"}
        </button>
      </form>
    </Modal>
  );
}

export function CancelDialog({
  requestId,
  needsNote,
  onClose,
  onDone,
}: {
  requestId: string;
  needsNote: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await cancelLeave(requestId, note);
      toast("Cancelled.");
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Cancel this leave?" onClose={onClose}>
      <form onSubmit={submit} className="form">
        <label className="field">
          <span>{needsNote ? "Reason (required)" : "Reason (optional)"}</span>
          <textarea rows={3} value={note} required={needsNote} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error ? <div className="field-error">{error}</div> : null}
        <button type="submit" className="button button-reject" disabled={busy}>
          {busy ? "Cancelling…" : "Cancel the leave"}
        </button>
      </form>
    </Modal>
  );
}

/** Add or take away days, e.g. an extra day agreed by the directors or a correction. */
export function AdjustDialog({
  userId,
  name,
  onClose,
  onDone,
}: {
  userId: string;
  name: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [type, setType] = useState<LeaveType>("annual");
  const [direction, setDirection] = useState<"add" | "remove">("add");
  const [days, setDays] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(days);
    if (!(n > 0)) {
      setError("Enter the number of days.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await adjustBalance({ userId, type, days: direction === "add" ? n : -n, reason, effectiveDate: date });
      toast(`${name}'s balance has been updated.`);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title={`Adjust ${name}'s leave`} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <label className="field">
          <span>Type of leave</span>
          <select value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
            <option value="annual">Annual leave</option>
            <option value="family">Family responsibility leave</option>
            <option value="sick">Sick leave</option>
          </select>
        </label>
        <div className="field">
          <span>Change</span>
          <Segmented
            label="Add or remove"
            value={direction}
            onChange={setDirection}
            options={[
              { value: "add", label: "Add days" },
              { value: "remove", label: "Remove days" },
            ]}
          />
        </div>
        <div className="field-row">
          <label className="field">
            <span>Days</span>
            <input type="number" inputMode="decimal" min="0.25" step="0.25" required value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <label className="field">
            <span>From</span>
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Reason</span>
          <input
            type="text"
            required
            maxLength={500}
            value={reason}
            placeholder="e.g. Extra day agreed by the directors"
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <p className="muted small">{name} will be told about the change and the reason.</p>
        {error ? <div className="field-error">{error}</div> : null}
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? "Saving…" : "Save adjustment"}
        </button>
      </form>
    </Modal>
  );
}
