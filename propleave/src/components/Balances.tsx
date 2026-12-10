import { formatDate, formatDays, formatNumber, TYPE_LABEL } from "../lib/format";
import type { Balance, LeaveType } from "../lib/types";

const ORDER: LeaveType[] = ["annual", "family", "sick"];
const CARD_LABEL: Record<LeaveType, string> = { annual: "Annual", family: "Family resp.", sick: "Sick" };

/**
 * Annual leave as a sum, e.g. "12 months × 1.25 = 15 − 7 taken or booked =
 * 8 days left". Each year starts again: nothing carries over.
 */
export function AnnualSum({ b }: { b: Balance }) {
  if (b.months_credited === null || b.accrual_per_month === null || !b.period_end) return null;
  const year = Number(b.period_end.slice(0, 4));
  const brought = b.brought_in ?? 0;
  const later = b.booked_later ?? 0;
  const adjusted = b.adjusted ?? 0;
  const terms: string[] = [];
  const add = (n: number, text: string) => {
    if (!terms.length) terms.push(`${n < 0 ? "−" : ""}${formatNumber(Math.abs(n))} ${text}`);
    else terms.push(`${n < 0 ? "−" : "+"} ${formatNumber(Math.abs(n))} ${text}`);
  };
  if (b.months_credited > 0) {
    terms.push(
      `${b.months_credited} ${b.months_credited === 1 ? "month" : "months"} × ${formatNumber(b.accrual_per_month)} = ${formatNumber(b.credited)}`,
    );
  }
  if (brought !== 0) add(brought, `brought in on ${formatDate(b.period_start, { weekday: false })}`);
  if (adjusted !== 0) add(adjusted, "adjusted");
  if (b.taken > 0) add(-b.taken, "taken or booked");
  return (
    <p className="annual-sum">
      <strong>Annual leave in {year}:</strong> {terms.length ? terms.join(" ") : "0"} = {formatDays(b.available)} left.{" "}
      {formatNumber(b.accrual_per_month)} days are added on the 1st of every month. Use them by 31 December: annual
      leave starts again on 1 January.
      {later > 0
        ? ` ${formatDays(later)} booked after ${year} ${later === 1 ? "comes" : "come"} out of next year's leave.`
        : null}
    </p>
  );
}

/** The three balances side by side, as on the top of the home screen. */
export function BalanceCards({ balances, compact }: { balances: Balance[]; compact?: boolean }) {
  const byType = Object.fromEntries(balances.map((b) => [b.leave_type, b])) as Record<LeaveType, Balance>;
  return (
    <>
      <div className={compact ? "balances balances-compact" : "balances"}>
        {ORDER.map((type) => {
          const b = byType[type];
          if (!b) return null;
          return (
            <div key={type} className={`balance balance-${type}`} aria-label={`${TYPE_LABEL[type]}: ${formatNumber(b.available)} days available`}>
              <div className="balance-label">{CARD_LABEL[type]}</div>
              <div className={b.available < 0 ? "balance-value negative" : "balance-value"}>{formatNumber(b.available)}</div>
              <div className="balance-unit">days left</div>
              {b.pending > 0 ? <div className="balance-pending">{formatDays(b.pending)} pending</div> : null}
            </div>
          );
        })}
      </div>
      {byType.annual ? <AnnualSum b={byType.annual} /> : null}
    </>
  );
}

/** Plain-language notes on how each balance works. */
export function BalanceExplainer({ balances }: { balances: Balance[] }) {
  const byType = Object.fromEntries(balances.map((b) => [b.leave_type, b])) as Record<LeaveType, Balance>;
  const annual = byType.annual;
  const sick = byType.sick;
  const family = byType.family;
  return (
    <details className="explainer">
      <summary>How your leave is worked out</summary>
      <ul>
        {annual ? (
          <li>
            <strong>Annual leave</strong>: {formatNumber(annual.accrual_per_month)} days for every month of the year, added
            on the 1st of the month, so {formatNumber((annual.accrual_per_month ?? 0) * 12)} days by December. Days you do
            not use by 31 December are not carried over: on 1 January you start again.
          </li>
        ) : null}
        {family ? (
          <li>
            <strong>Family responsibility leave</strong>: {formatNumber(family.credited)} days for the year to{" "}
            {formatDate(family.period_end!, { weekday: false })}, for when your child is born or ill, or a close family
            member dies.
          </li>
        ) : null}
        {sick ? (
          <li>
            <strong>Sick leave</strong>: {formatNumber(sick.credited)} days for the three years{" "}
            {formatDate(sick.period_start, { weekday: false })} to {formatDate(sick.period_end!, { weekday: false })}.
            For more than two days in a row, attach a doctor's note.
          </li>
        ) : null}
        <li>Weekends and public holidays are not counted. Leave is booked in whole or half days.</li>
      </ul>
    </details>
  );
}
