import { useEffect, useState, type FormEvent } from "react";
import { ErrorNote, Loading, Section } from "../../components/Bits";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/Layout";
import {
  addExtraHoliday,
  adminUsers,
  getSettings,
  listExtraHolidays,
  publicHolidays,
  removeExtraHoliday,
  updateSettings,
} from "../../lib/api";
import { formatDate, todayIso } from "../../lib/format";
import { useToast } from "../../lib/toast";
import type { Settings as SettingsRow } from "../../lib/types";
import { useAsync } from "../../lib/useAsync";

const DAYS = [
  { n: 1, label: "Mon" },
  { n: 2, label: "Tue" },
  { n: 3, label: "Wed" },
  { n: 4, label: "Thu" },
  { n: 5, label: "Fri" },
  { n: 6, label: "Sat" },
  { n: 7, label: "Sun" },
];

export function Settings() {
  const toast = useToast();
  const settings = useAsync(() => getSettings(), []);
  const extra = useAsync(() => listExtraHolidays(), []);
  const year = Number(todayIso().slice(0, 4));
  const holidays = useAsync(() => publicHolidays(`${year}-01-01`, `${year + 1}-12-31`), [extra.data]);
  const [form, setForm] = useState<SettingsRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [smsBusy, setSmsBusy] = useState(false);

  useEffect(() => {
    if (settings.data) setForm(settings.data);
  }, [settings.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      await updateSettings({
        company_name: form.company_name,
        working_days: [...form.working_days].sort(),
        default_annual_days: Number(form.default_annual_days),
        family_days_per_year: Number(form.family_days_per_year),
        sick_days_per_cycle: Number(form.sick_days_per_cycle),
      });
      toast("Settings saved.");
      settings.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendTestSms(e: FormEvent) {
    e.preventDefault();
    setSmsBusy(true);
    try {
      await adminUsers({ action: "test_sms", phone: testPhone });
      toast("Test SMS sent. Check the phone.");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSmsBusy(false);
    }
  }

  async function addHoliday(e: FormEvent) {
    e.preventDefault();
    try {
      await addExtraHoliday(day, name.trim());
      setDay("");
      setName("");
      extra.reload();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  }

  if (settings.error) return <div className="page"><PageHeader title="Settings" back="/admin" /><ErrorNote message={settings.error} /></div>;
  if (!form) return <div className="page"><PageHeader title="Settings" back="/admin" /><Loading /></div>;

  return (
    <div className="page">
      <PageHeader title="Settings" back="/admin" />
      <form className="form card" onSubmit={save}>
        <label className="field">
          <span>Company name (shown in emails)</span>
          <input required value={form.company_name} onChange={(e) => setForm({ ...form, company_name: e.target.value })} />
        </label>
        <div className="field">
          <span>Working days</span>
          <div className="weekdays">
            {DAYS.map((d) => (
              <label key={d.n} className={form.working_days.includes(d.n) ? "weekday on" : "weekday"}>
                <input
                  type="checkbox"
                  checked={form.working_days.includes(d.n)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      working_days: e.target.checked ? [...form.working_days, d.n] : form.working_days.filter((x) => x !== d.n),
                    })
                  }
                />
                {d.label}
              </label>
            ))}
          </div>
          <span className="hint">Only these days count as leave days.</span>
        </div>
        <div className="field-row three">
          <label className="field">
            <span>Annual days a year</span>
            <input type="number" step="0.25" min="0" value={form.default_annual_days} onChange={(e) => setForm({ ...form, default_annual_days: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Family days a year</span>
            <input type="number" step="0.25" min="0" value={form.family_days_per_year} onChange={(e) => setForm({ ...form, family_days_per_year: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Sick days per 3 years</span>
            <input type="number" step="0.25" min="0" value={form.sick_days_per_cycle} onChange={(e) => setForm({ ...form, sick_days_per_cycle: Number(e.target.value) })} />
          </label>
        </div>
        <p className="hint">
          The annual figure is the default for people you add from now on; each person's own figure is on their page. The
          law's minimums (BCEA) on a 5-day week: 15 annual days a year, 3 family responsibility days a year and 30 sick days
          every 3 years.
        </p>
        {error ? <div className="field-error">{error}</div> : null}
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? "Saving…" : "Save settings"}
        </button>
      </form>

      <Section title="SMS messages">
        <p className="muted small">
          People who sign in with a cellphone number get their messages by SMS. Send a test to check that SMS works. If it
          says SMS has not been set up, add the SMS provider's details to Supabase (see the setup guide).
        </p>
        <form className="form card" onSubmit={sendTestSms}>
          <label className="field">
            <span>Cellphone number</span>
            <input
              type="tel"
              inputMode="tel"
              required
              placeholder="082 123 4567"
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
            />
          </label>
          <button type="submit" className="button button-secondary" disabled={smsBusy}>
            {smsBusy ? "Sending…" : "Send a test SMS"}
          </button>
        </form>
      </Section>

      <Section title="Extra public holidays">
        <p className="muted small">
          The usual South African public holidays are built in. Add any once-off day the government declares, such as an
          election day.
        </p>
        <form className="form card" onSubmit={addHoliday}>
          <div className="field-row">
            <label className="field">
              <span>Date</span>
              <input type="date" required value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
            <label className="field">
              <span>Name</span>
              <input required maxLength={80} value={name} placeholder="e.g. Election day" onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
          <button type="submit" className="button button-secondary">
            <Icon name="plus" /> Add holiday
          </button>
        </form>
        {extra.data?.length ? (
          <ul className="mini-list">
            {extra.data.map((h) => (
              <li key={h.day} className="spread">
                <span>
                  {formatDate(h.day)} · {h.name}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${h.name}`}
                  onClick={() => removeExtraHoliday(h.day).then(extra.reload).catch((e: Error) => toast(e.message, "error"))}
                >
                  <Icon name="x" size={18} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title={`Public holidays ${year}–${year + 1}`}>
        {holidays.data ? (
          <ul className="mini-list">
            {holidays.data.map((h) => (
              <li key={h.day}>
                {formatDate(h.day)} · {h.name}
              </li>
            ))}
          </ul>
        ) : (
          <Loading />
        )}
      </Section>
    </div>
  );
}
