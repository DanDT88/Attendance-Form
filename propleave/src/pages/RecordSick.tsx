import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { InfoNote } from "../components/Bits";
import { FilePicker } from "../components/FilePicker";
import { PageHeader } from "../components/Layout";
import { PeriodFields } from "../components/PeriodFields";
import { recordSickLeave, teamOverview, type Period } from "../lib/api";
import { useMe } from "../lib/auth";
import { addDaysIso, todayIso } from "../lib/format";
import { useToast } from "../lib/toast";
import type { Preview } from "../lib/types";
import { useAsync } from "../lib/useAsync";

export function RecordSick() {
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const isDirector = me.role === "director";
  const team = useAsync(() => (isDirector ? teamOverview() : Promise.resolve([])), [isDirector]);
  const [employeeId, setEmployeeId] = useState(params.get("for") ?? me.id);
  const [period, setPeriod] = useState<Period>({ start_date: "", end_date: "", start_half: false, end_half: false });
  const [reason, setReason] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayIso();
  const forSomeoneElse = employeeId !== me.id;
  const employeeName = team.data?.find((t) => t.user_id === employeeId)?.full_name;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const id = await recordSickLeave({ employeeId, forSomeoneElse, period, reason, files });
      toast(files.length ? "Sick leave recorded and the note sent to the directors." : "Sick leave recorded.");
      navigate(`/requests/${id}`, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const longAbsence = (preview?.days ?? 0) > 2;

  return (
    <div className="page">
      <PageHeader title="Record sick leave" back />
      <form className="form card" onSubmit={submit}>
        {isDirector ? (
          <label className="field">
            <span>Who was sick?</span>
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              {me.has_leave ? <option value={me.id}>Me</option> : null}
              {(team.data ?? [])
                .filter((t) => t.user_id !== me.id)
                .map((t) => (
                  <option key={t.user_id} value={t.user_id}>
                    {t.full_name}
                  </option>
                ))}
            </select>
          </label>
        ) : null}

        <InfoNote>
          Sick leave does not need approval. Fill it in once you are back (or while you are off), and attach the doctor's
          note if you have one.
        </InfoNote>

        <PeriodFields
          type="sick"
          period={period}
          onChange={setPeriod}
          onPreview={setPreview}
          userId={forSomeoneElse ? employeeId : undefined}
          minDate={addDaysIso(today, -180)}
          maxDate={today}
        />

        <label className="field">
          <span>Note (optional)</span>
          <textarea rows={2} maxLength={1000} value={reason} placeholder="e.g. Flu" onChange={(e) => setReason(e.target.value)} />
        </label>

        <div className="field">
          <span>Doctor's note</span>
          <FilePicker files={files} onChange={setFiles} label="Attach the doctor's note" />
        </div>
        {longAbsence && files.length === 0 ? (
          <InfoNote tone="warn">
            For more than two days in a row a doctor's note is needed. You can also add it later from the leave's page.
          </InfoNote>
        ) : null}

        {error ? <div className="field-error" role="alert">{error}</div> : null}
        <button type="submit" className="button button-primary button-big" disabled={busy || !preview?.ok}>
          {busy ? "Saving…" : forSomeoneElse && employeeName ? `Record for ${employeeName}` : "Record sick leave"}
        </button>
      </form>
    </div>
  );
}
