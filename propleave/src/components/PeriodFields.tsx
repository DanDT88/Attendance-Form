import { useEffect, useState } from "react";
import { previewLeave, type Period } from "../lib/api";
import { addDaysIso, formatDate, formatDays, formatNumber, todayIso, TYPE_LABEL } from "../lib/format";
import type { LeaveType, Preview } from "../lib/types";
import { Segmented } from "./Bits";

type DayPart = "full" | "morning" | "afternoon";

/**
 * Start and end date, half days, and a live check from the server of how many
 * days it is and whether it can be booked.
 */
export function PeriodFields({
  type,
  period,
  onChange,
  onPreview,
  userId,
  minDate,
  maxDate,
}: {
  type: LeaveType;
  period: Period;
  onChange: (p: Period) => void;
  onPreview: (p: Preview | null) => void;
  userId?: string;
  minDate?: string;
  maxDate?: string;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [checking, setChecking] = useState(false);
  const single = period.start_date !== "" && period.start_date === period.end_date;
  const dayPart: DayPart = period.start_half ? "afternoon" : period.end_half ? "morning" : "full";

  useEffect(() => {
    if (!period.start_date || !period.end_date) {
      setPreview(null);
      onPreview(null);
      return;
    }
    let cancelled = false;
    setChecking(true);
    const timer = setTimeout(() => {
      previewLeave(type, period, userId)
        .then((p) => {
          if (cancelled) return;
          setPreview(p);
          onPreview(p);
        })
        .catch((e: Error) => {
          if (cancelled) return;
          const p = { ok: false, message: e.message, holidays: [], available: null, pending: null };
          setPreview(p);
          onPreview(p);
        })
        .finally(() => !cancelled && setChecking(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // onPreview is a setter from the parent; leaving it out avoids loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, period.start_date, period.end_date, period.start_half, period.end_half, userId]);

  function setStart(start: string) {
    const end = !period.end_date || period.end_date < start ? start : period.end_date;
    onChange({ ...period, start_date: start, end_date: end, start_half: false, end_half: false });
  }
  function setEnd(end: string) {
    onChange({ ...period, end_date: end, start_half: false, end_half: false });
  }

  const afterThis = preview?.ok && preview.available !== null ? preview.available - (preview.pending ?? 0) - (preview.days ?? 0) : null;
  // Annual leave in another year comes out of that year's days.
  const thisYear = Number(todayIso().slice(0, 4));
  const otherYear = preview?.year && preview.year !== thisYear ? preview.year : null;

  return (
    <div className="period">
      <div className="field-row">
        <label className="field">
          <span>First day</span>
          <input
            type="date"
            required
            value={period.start_date}
            min={minDate}
            max={maxDate}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Last day</span>
          <input
            type="date"
            required
            value={period.end_date}
            min={period.start_date || minDate}
            max={type === "sick" ? addDaysIso(maxDate ?? period.start_date, 14) : undefined}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>

      {period.start_date && period.end_date && period.end_date >= period.start_date ? (
        single ? (
          <div className="field">
            <span>How much of the day</span>
            <Segmented<DayPart>
              label="How much of the day"
              value={dayPart}
              onChange={(v) => onChange({ ...period, start_half: v === "afternoon", end_half: v === "morning" })}
              options={[
                { value: "full", label: "Full day" },
                { value: "morning", label: "Morning" },
                { value: "afternoon", label: "Afternoon" },
              ]}
            />
          </div>
        ) : (
          <div className="checks">
            <label className="check">
              <input
                type="checkbox"
                checked={period.start_half}
                onChange={(e) => onChange({ ...period, start_half: e.target.checked })}
              />
              <span>
                Only the afternoon of {formatDate(period.start_date, { short: true })}
              </span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={period.end_half}
                onChange={(e) => onChange({ ...period, end_half: e.target.checked })}
              />
              <span>Only the morning of {formatDate(period.end_date, { short: true })}</span>
            </label>
          </div>
        )
      ) : null}

      <div className={`preview ${preview && !preview.ok ? "preview-bad" : ""}`} aria-live="polite">
        {!preview ? (
          <span className="muted">Choose the dates to see how many days it is.</span>
        ) : preview.ok ? (
          <>
            <div className="preview-days">
              {formatDays(preview.days!)}
              {checking ? <span className="spinner small" aria-hidden="true" /> : null}
            </div>
            {preview.holidays.length ? (
              <div className="muted small">
                Not counted: {preview.holidays.map((h) => `${h.name} (${formatDate(h.day, { short: true, weekday: false })})`).join(", ")}
              </div>
            ) : null}
            {preview.available !== null ? (
              <div className="small">
                {otherYear && otherYear > thisYear
                  ? `${otherYear} annual leave on 1 January: ${formatNumber(preview.available)} days`
                  : otherYear
                    ? `${otherYear} annual leave left: ${formatNumber(preview.available)} days`
                    : `${TYPE_LABEL[type]} left: ${formatNumber(preview.available)} days`}
                {preview.pending ? `, ${formatNumber(preview.pending)} already pending` : ""}
              </div>
            ) : null}
            {afterThis !== null && afterThis < 0 && type !== "sick" ? (
              <div className="small warn-text">
                {otherYear && otherYear > thisYear
                  ? "This is more than you will have on 1 January. A director can still approve it."
                  : "This is more than you have left. A director can still approve it."}
              </div>
            ) : null}
          </>
        ) : (
          <span>{preview.message}</span>
        )}
      </div>
    </div>
  );
}
