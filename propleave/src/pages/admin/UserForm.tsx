import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router";
import { BalanceCards } from "../../components/Balances";
import { normalisePhone } from "../../../supabase/functions/_shared/phone.ts";
import { ErrorNote, InfoNote, Loading, Modal, Section, Segmented } from "../../components/Bits";
import { AdjustDialog } from "../../components/Dialogs";
import { PageHeader } from "../../components/Layout";
import { adminUsers, getBalances, getProfile, getSettings } from "../../lib/api";
import { useMe } from "../../lib/auth";
import { formatPhone, todayIso } from "../../lib/format";
import { useToast } from "../../lib/toast";
import type { Profile, Role } from "../../lib/types";
import { useAsync } from "../../lib/useAsync";

type ContactKind = "email" | "phone";

interface FormState {
  full_name: string;
  /** Sign in and get messages with an email address, or with a cellphone number (SMS). */
  contact: ContactKind;
  email: string;
  phone: string;
  password: string;
  role: Role;
  job_title: string;
  has_leave: boolean;
  start_date: string;
  annual_days_per_year: string;
  existing: boolean;
  opening_date: string;
  opening_annual: string;
  opening_family: string;
  opening_sick: string;
}

function makePassword() {
  const words = ["prop", "leave", "sun", "river", "maple", "cedar", "ocean", "amber", "delta", "kite", "lion", "zebra"];
  const pick = () => words[crypto.getRandomValues(new Uint32Array(1))[0] % words.length];
  const n = 100 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900);
  return `${pick()}-${pick()}-${n}`;
}

const fromNumber = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
const toNumber = (s: string) => (s.trim() === "" ? null : Number(s));

function fromProfile(p: Profile): FormState {
  return {
    full_name: p.full_name,
    contact: p.email ? "email" : "phone",
    email: p.email ?? "",
    phone: p.phone ? formatPhone(p.phone) : "",
    password: "",
    role: p.role,
    job_title: p.job_title ?? "",
    has_leave: p.has_leave,
    start_date: p.start_date,
    annual_days_per_year: String(p.annual_days_per_year),
    existing: p.opening_date !== p.start_date || p.opening_annual !== 0 || p.opening_family !== null || p.opening_sick !== null,
    opening_date: p.opening_date,
    opening_annual: fromNumber(p.opening_annual),
    opening_family: fromNumber(p.opening_family),
    opening_sick: fromNumber(p.opening_sick),
  };
}

export function UserForm() {
  const { id } = useParams();
  const creating = !id;
  const me = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const profile = useAsync(() => (id ? getProfile(id) : Promise.resolve(null)), [id]);
  const balances = useAsync(() => (id ? getBalances(id) : Promise.resolve([])), [id]);
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"deactivate" | "delete" | null>(null);
  const [adjusting, setAdjusting] = useState(false);

  useEffect(() => {
    if (creating) {
      getSettings()
        .then((s) =>
          setForm({
            full_name: "",
            contact: "email",
            email: "",
            phone: "",
            password: makePassword(),
            role: "user",
            job_title: "",
            has_leave: true,
            start_date: todayIso(),
            annual_days_per_year: String(s.default_annual_days),
            existing: false,
            opening_date: todayIso(),
            opening_annual: "",
            opening_family: "",
            opening_sick: "",
          }),
        )
        .catch((e: Error) => setError(e.message));
    } else if (profile.data) {
      setForm(fromProfile(profile.data));
    }
  }, [creating, profile.data]);

  if (profile.error) return <div className="page"><PageHeader title="Person" back="/admin" /><ErrorNote message={profile.error} /></div>;
  if (!form) return <div className="page"><PageHeader title={creating ? "Add a person" : "Person"} back="/admin" />{error ? <ErrorNote message={error} /> : <Loading />}</div>;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const isSelf = id === me.id;
  const p = profile.data;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError(null);
    const fields = {
      full_name: form.full_name,
      role: form.role,
      job_title: form.job_title,
      has_leave: form.has_leave,
      start_date: form.start_date,
      annual_days_per_year: Number(form.annual_days_per_year),
      opening_date: form.existing ? form.opening_date : form.start_date,
      opening_annual: form.existing ? toNumber(form.opening_annual) ?? 0 : 0,
      opening_family: form.existing ? toNumber(form.opening_family) : null,
      opening_sick: form.existing ? toNumber(form.opening_sick) : null,
    };
    const contact = form.contact === "email" ? { email: form.email, phone: null } : { email: null, phone: form.phone };
    const contactChanged =
      form.contact === "email"
        ? form.email.trim().toLowerCase() !== p?.email
        : (normalisePhone(form.phone) ?? form.phone) !== p?.phone;
    try {
      if (creating) {
        const { id: newId } = await adminUsers({ action: "create", ...contact, password: form.password, ...fields });
        toast(`${form.full_name} can now sign in.`);
        navigate(`/admin/users/${newId}`, { replace: true, state: { password: form.password } });
      } else {
        await adminUsers({
          action: "update",
          id: id!,
          ...(isSelf ? { ...fields, role: undefined } : fields),
          ...(contactChanged ? contact : {}),
          ...(form.password ? { password: form.password } : {}),
        });
        toast(form.password ? "Saved, with the new password." : "Saved.");
        set("password", "");
        profile.reload();
        balances.reload();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function setActive(active: boolean) {
    setBusy(true);
    try {
      await adminUsers({ action: "set_active", id: id!, active });
      toast(active ? "Reactivated: they can sign in again." : "Deactivated: they can no longer sign in.");
      setConfirm(null);
      profile.reload();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await adminUsers({ action: "delete", id: id! });
      toast("Deleted.");
      navigate("/admin", { replace: true });
    } catch (err) {
      toast((err as Error).message, "error");
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHeader title={creating ? "Add a person" : form.full_name || "Person"} back="/admin" />
      {p && !p.active ? <InfoNote tone="warn">This account is deactivated. They cannot sign in.</InfoNote> : null}

      <form className="form card" onSubmit={submit}>
        <label className="field">
          <span>Full name</span>
          <input required maxLength={120} value={form.full_name} onChange={(e) => set("full_name", e.target.value)} />
        </label>
        <div className="field">
          <span>Signs in with</span>
          <Segmented<ContactKind>
            label="Signs in with"
            value={form.contact}
            onChange={(v) => set("contact", v)}
            options={[
              { value: "email", label: "Email address" },
              { value: "phone", label: "Cellphone number" },
            ]}
          />
        </div>
        {form.contact === "email" ? (
          <label className="field">
            <span>Email address</span>
            <input type="email" required value={form.email} autoComplete="off" onChange={(e) => set("email", e.target.value)} />
            <span className="hint">They sign in with it and get emails about their leave.</span>
          </label>
        ) : (
          <label className="field">
            <span>Cellphone number</span>
            <input
              type="tel"
              inputMode="tel"
              required
              placeholder="082 123 4567"
              value={form.phone}
              autoComplete="off"
              onChange={(e) => set("phone", e.target.value)}
            />
            <span className="hint">For people without an email address. They sign in with this number and get SMS messages about their leave.</span>
          </label>
        )}
        <label className="field">
          <span>{creating ? "Password" : "New password (leave empty to keep the current one)"}</span>
          <div className="input-with-button">
            <input
              type="text"
              minLength={8}
              required={creating}
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => set("password", e.target.value)}
            />
            <button type="button" className="button button-ghost" onClick={() => set("password", makePassword())}>
              New
            </button>
          </div>
          <span className="hint">Give this to the person. They can change it under Account.</span>
        </label>
        <div className="field-row">
          <label className="field">
            <span>Role</span>
            <select
              value={form.role}
              disabled={isSelf}
              onChange={(e) => {
                const role = e.target.value as Role;
                setForm((f) => (f ? { ...f, role, has_leave: role === "admin" ? f.has_leave && !creating : true } : f));
              }}
            >
              <option value="user">Employee</option>
              <option value="director">Director</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
          <label className="field">
            <span>Job title (optional)</span>
            <input maxLength={120} value={form.job_title} onChange={(e) => set("job_title", e.target.value)} />
          </label>
        </div>
        <p className="hint">
          Employees request leave. Directors also approve leave and see everyone's balances. The administrator manages
          people and settings.
        </p>

        <label className="check">
          <input type="checkbox" checked={form.has_leave} onChange={(e) => set("has_leave", e.target.checked)} />
          <span>Takes leave (has leave balances)</span>
        </label>

        {form.has_leave ? (
          <>
            <div className="field-row">
              <label className="field">
                <span>Started working here</span>
                <input type="date" required value={form.start_date} onChange={(e) => set("start_date", e.target.value)} />
              </label>
              <label className="field">
                <span>Annual leave days a year</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="60"
                  step="0.25"
                  required
                  value={form.annual_days_per_year}
                  onChange={(e) => set("annual_days_per_year", e.target.value)}
                />
              </label>
            </div>

            <label className="check">
              <input type="checkbox" checked={form.existing} onChange={(e) => set("existing", e.target.checked)} />
              <span>Already worked here before Prop Leave: enter their current balances</span>
            </label>
            {form.existing ? (
              <div className="opening">
                <label className="field">
                  <span>Balances as at</span>
                  <input
                    type="date"
                    required
                    min={form.start_date}
                    value={form.opening_date}
                    onChange={(e) => set("opening_date", e.target.value)}
                  />
                </label>
                <div className="field-row three">
                  <label className="field">
                    <span>Annual</span>
                    <input type="number" inputMode="decimal" step="0.25" min="0" required value={form.opening_annual} onChange={(e) => set("opening_annual", e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Family resp.</span>
                    <input type="number" inputMode="decimal" step="0.25" min="0" placeholder="full" value={form.opening_family} onChange={(e) => set("opening_family", e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Sick</span>
                    <input type="number" inputMode="decimal" step="0.25" min="0" placeholder="full" value={form.opening_sick} onChange={(e) => set("opening_sick", e.target.value)} />
                  </label>
                </div>
                <p className="hint">
                  Days they have left at the end of that date. From the next month, annual leave grows on the 1st of every
                  month (1.25 days for 15 a year), and on 1 January it starts again: unused days are not carried over.
                  Leave family responsibility or sick empty if they have the full amount for their current cycle.
                </p>
              </div>
            ) : null}
          </>
        ) : null}

        {error ? <div className="field-error" role="alert">{error}</div> : null}
        <button type="submit" className="button button-primary button-big" disabled={busy}>
          {busy ? "Saving…" : creating ? "Add and create login" : "Save changes"}
        </button>
      </form>

      {!creating && p?.has_leave && balances.data?.length ? (
        <Section
          title="Current balances"
          action={
            !isSelf ? (
              <button type="button" className="link-button" onClick={() => setAdjusting(true)}>
                Adjust
              </button>
            ) : undefined
          }
        >
          <BalanceCards balances={balances.data} compact />
        </Section>
      ) : null}

      {!creating && !isSelf && p ? (
        <Section title="Access">
          <div className="stack">
            {p.active ? (
              <button type="button" className="button button-ghost danger-text" onClick={() => setConfirm("deactivate")}>
                Deactivate (block sign-in, keep their records)
              </button>
            ) : (
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => setActive(true)}>
                Reactivate
              </button>
            )}
            <button type="button" className="button button-ghost danger-text" onClick={() => setConfirm("delete")}>
              Delete permanently
            </button>
          </div>
        </Section>
      ) : null}

      {confirm === "deactivate" ? (
        <Modal title={`Deactivate ${form.full_name}?`} onClose={() => setConfirm(null)}>
          <p>They will not be able to sign in. Their leave history stays, and you can reactivate them later.</p>
          <button type="button" className="button button-reject" disabled={busy} onClick={() => setActive(false)}>
            Deactivate
          </button>
        </Modal>
      ) : null}
      {confirm === "delete" ? (
        <Modal title={`Delete ${form.full_name}?`} onClose={() => setConfirm(null)}>
          <p>
            Only for accounts added by mistake. People with leave records cannot be deleted (the law asks you to keep
            them); deactivate them instead.
          </p>
          <button type="button" className="button button-reject" disabled={busy} onClick={remove}>
            Delete permanently
          </button>
        </Modal>
      ) : null}
      {adjusting && p ? (
        <AdjustDialog
          userId={p.id}
          name={p.full_name.split(" ")[0]}
          onClose={() => setAdjusting(false)}
          onDone={() => {
            setAdjusting(false);
            balances.reload();
          }}
        />
      ) : null}
    </div>
  );
}
