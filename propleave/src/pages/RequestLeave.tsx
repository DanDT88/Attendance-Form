import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { InfoNote, Segmented } from "../components/Bits";
import { FilePicker } from "../components/FilePicker";
import { PageHeader } from "../components/Layout";
import { PeriodFields } from "../components/PeriodFields";
import { requestLeave, type Period } from "../lib/api";
import { useMe } from "../lib/auth";
import { addDaysIso, messagesBy, todayIso } from "../lib/format";
import { useToast } from "../lib/toast";
import type { Preview } from "../lib/types";

type Kind = "annual" | "family";

export function RequestLeave() {
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const [type, setType] = useState<Kind>(params.get("type") === "family" ? "family" : "annual");
  const [period, setPeriod] = useState<Period>({ start_date: "", end_date: "", start_half: false, end_half: false });
  const [reason, setReason] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const id = await requestLeave(me.id, { type, period, reason, files });
      toast("Request sent to the directors.");
      navigate(`/requests/${id}`, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHeader title="Request leave" back="/" />
      <form className="form card" onSubmit={submit}>
        <div className="field">
          <span>Type of leave</span>
          <Segmented<Kind>
            label="Type of leave"
            value={type}
            onChange={setType}
            options={[
              { value: "annual", label: "Annual" },
              { value: "family", label: "Family responsibility" },
            ]}
          />
        </div>
        {type === "family" ? (
          <InfoNote>
            For when your child is born or is sick, or when your spouse, partner, parent, adoptive parent, grandparent,
            child, adopted child, grandchild or sibling dies.
          </InfoNote>
        ) : null}

        <PeriodFields
          type={type}
          period={period}
          onChange={setPeriod}
          onPreview={setPreview}
          minDate={addDaysIso(todayIso(), -60)}
        />

        <label className="field">
          <span>{type === "family" ? "What is it for?" : "Note for the directors (optional)"}</span>
          <textarea
            rows={3}
            maxLength={1000}
            required={type === "family"}
            value={reason}
            placeholder={type === "family" ? "e.g. My daughter is ill" : "e.g. Family holiday"}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>

        {type === "family" ? (
          <div className="field">
            <span>Proof (optional)</span>
            <FilePicker files={files} onChange={setFiles} label="Attach proof" />
          </div>
        ) : null}

        {error ? <div className="field-error" role="alert">{error}</div> : null}
        <button type="submit" className="button button-primary button-big" disabled={busy || !preview?.ok}>
          {busy ? "Sending…" : "Send request"}
        </button>
        <p className="muted small center">
          The directors are told straight away. You hear back by {messagesBy(me)} and in the app.
        </p>
      </form>
    </div>
  );
}
