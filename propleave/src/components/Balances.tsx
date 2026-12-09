import { formatDate, formatDays, formatNumber, TYPE_LABEL } from "../lib/format";
import type { Balance, LeaveType } from "../lib/types";

const ORDER: LeaveType[] = ["annual", "family", "sick"];
const CARD_LABEL: Record<LeaveType, string> = { annual: "Annual", family: "Family resp.", sick: "Sick" };

/** The three balances side by side, as on the top of the home screen. */
export function BalanceCards({ balances, compact }: { balances: Balance[]; compact?: boolean }) {
  const byType = Object.fromEntries(balances.map((b) => [b.leave_type, b])) as Record<LeaveType, Balance>;
  return (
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
            <strong>Annual leave</strong> builds up by {formatNumber(annual.accrual_per_month)} days every month.
            Days you do not use carry over. {formatNumber(annual.taken)} days taken since{" "}
            {formatDate(annual.period_start, { weekday: false })}.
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
