import { useState } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote, Loading, Section } from "../components/Bits";
import { DecideDialog } from "../components/Dialogs";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { RequestList } from "../components/RequestList";
import { listRequests, teamOverview } from "../lib/api";
import { useMe } from "../lib/auth";
import { formatDays, formatNumber, periodLabel, todayIso, TYPE_LABEL } from "../lib/format";
import { useLive } from "../lib/live";
import type { LeaveRow, TeamRow } from "../lib/types";
import { useAsync } from "../lib/useAsync";

function available(team: TeamRow[] | undefined, r: LeaveRow) {
  const t = team?.find((x) => x.user_id === r.user_id);
  if (!t) return null;
  if (r.leave_type === "annual") {
    // Annual leave comes out of the days of the year it is in.
    const thisYear = Number(todayIso().slice(0, 4));
    const year = Number(r.start_date.slice(0, 4));
    if (year === thisYear) return { left: t.annual_available, others: Math.max(0, t.annual_pending - r.days), year: null };
    if (year === thisYear + 1) {
      return { left: t.annual_next_available, others: Math.max(0, t.annual_next_pending - r.days), year };
    }
    return null;
  }
  const left = r.leave_type === "family" ? t.family_available : t.sick_available;
  const waiting = r.leave_type === "family" ? t.family_pending : 0;
  // Days asked for in this person's other requests that are still waiting.
  return { left, others: Math.max(0, waiting - r.days), year: null };
}

export function Approvals() {
  const me = useMe();
  const { requestsVersion } = useLive();
  const pending = useAsync(() => listRequests({ status: "pending" }), [requestsVersion]);
  const recent = useAsync(() => listRequests({ limit: 60 }), [requestsVersion]);
  const team = useAsync(() => teamOverview(), [requestsVersion]);
  const [deciding, setDeciding] = useState<{ row: LeaveRow; approve: boolean } | null>(null);

  const decided = (recent.data ?? []).filter((r) => r.status !== "pending").slice(0, 20);

  return (
    <div className="page">
      <PageHeader title="Approvals" />
      {pending.error ? <ErrorNote message={pending.error} onRetry={pending.reload} /> : null}
      <Section title="Waiting for a decision">
        {!pending.data ? (
          <Loading />
        ) : pending.data.length === 0 ? (
          <Empty>
            <Icon name="checkCircle" size={28} />
            <div>All caught up. No requests are waiting.</div>
          </Empty>
        ) : (
          <ul className="cards">
            {pending.data.map((r) => {
              const bal = available(team.data, r);
              const own = r.user_id === me.id;
              return (
                <li key={r.id} className={`card approval approval-${r.leave_type}`}>
                  <Link to={`/requests/${r.id}`} className="approval-body">
                    <div className="approval-name">{r.employee_name}</div>
                    <div className="approval-what">
                      {TYPE_LABEL[r.leave_type]} · <strong>{formatDays(r.days)}</strong>
                    </div>
                    <div className="approval-when">{periodLabel(r)}</div>
                    {r.reason ? <div className="approval-reason">“{r.reason}”</div> : null}
                    {bal ? (
                      <div className={bal.left - r.days < 0 ? "approval-left warn-text" : "approval-left"}>
                        {bal.year
                          ? `Has ${formatNumber(bal.left)} days of ${bal.year} leave on 1 January`
                          : `Has ${formatNumber(bal.left)} days left`}
                        {bal.left - r.days < 0 ? " – not enough" : ""}
                        {bal.others > 0 ? ` · ${formatDays(bal.others)} more waiting in other requests` : ""}
                      </div>
                    ) : null}
                  </Link>
                  {own ? (
                    <p className="muted small">Your own request – the other director decides.</p>
                  ) : (
                    <div className="decide">
                      <button type="button" className="button button-approve" onClick={() => setDeciding({ row: r, approve: true })}>
                        <Icon name="check" /> Approve
                      </button>
                      <button type="button" className="button button-reject" onClick={() => setDeciding({ row: r, approve: false })}>
                        <Icon name="x" /> Reject
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Recent">
        {recent.data ? decided.length ? <RequestList rows={decided} showName /> : <Empty>Nothing yet.</Empty> : <Loading />}
      </Section>

      {deciding ? (
        <DecideDialog
          request={deciding.row}
          approve={deciding.approve}
          onClose={() => setDeciding(null)}
          onDone={() => {
            setDeciding(null);
            pending.reload();
            recent.reload();
            team.reload();
          }}
        />
      ) : null}
    </div>
  );
}
