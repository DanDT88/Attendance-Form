import { useState } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote, Loading, Section } from "../components/Bits";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { listRequests, teamOverview } from "../lib/api";
import { addDaysIso, formatDate, formatNumber, periodLabel, todayIso, TYPE_SHORT } from "../lib/format";
import { useLive } from "../lib/live";
import { useAsync } from "../lib/useAsync";

export function Team() {
  const { requestsVersion } = useLive();
  const team = useAsync(() => teamOverview(), [requestsVersion]);
  const approved = useAsync(() => listRequests({ status: "approved", limit: 300 }), [requestsVersion]);
  const [filter, setFilter] = useState("");
  const today = todayIso();
  const soon = addDaysIso(today, 14);

  const rows = (team.data ?? []).filter((t) =>
    `${t.full_name} ${t.job_title ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const away = (approved.data ?? []).filter((r) => r.start_date <= today && r.end_date >= today);
  const coming = (approved.data ?? [])
    .filter((r) => r.start_date > today && r.start_date <= soon)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));

  return (
    <div className="page">
      <PageHeader title="Team" />
      {team.error ? <ErrorNote message={team.error} onRetry={team.reload} /> : null}

      <Section title="Off today">
        {approved.data ? (
          away.length ? (
            <ul className="chips">
              {away.map((r) => (
                <li key={r.id}>
                  <Link to={`/requests/${r.id}`} className={`chip chip-${r.leave_type}`}>
                    {r.employee_name} · {TYPE_SHORT[r.leave_type]}
                    {r.start_date === r.end_date && (r.start_half || r.end_half) ? (r.start_half ? " (pm)" : " (am)") : ""}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Everyone is in today.</p>
          )
        ) : (
          <Loading />
        )}
        {coming.length ? (
          <>
            <h3 className="subhead">Next two weeks</h3>
            <ul className="mini-list">
              {coming.map((r) => (
                <li key={r.id}>
                  <Link to={`/requests/${r.id}`}>
                    <strong>{r.employee_name}</strong> · {TYPE_SHORT[r.leave_type]} · {periodLabel(r)}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Section>

      <Section title="Balances">
        <label className="search">
          <Icon name="search" size={18} />
          <input type="search" placeholder="Find someone" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        {!team.data ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>No one found.</Empty>
        ) : (
          <ul className="list">
            {rows.map((t) => (
              <li key={t.user_id}>
                <Link to={`/team/${t.user_id}`} className="row person">
                  <div className="row-main">
                    <div className="row-title">
                      {t.full_name}
                      {t.pending_requests ? <span className="pill">{t.pending_requests} pending</span> : null}
                    </div>
                    <div className="row-sub">
                      {t.job_title ?? (t.role === "director" ? "Director" : "")}
                      {t.next_leave_start ? ` · off from ${formatDate(t.next_leave_start, { short: true })}` : ""}
                    </div>
                  </div>
                  <div className="mini-balances" aria-label="Annual, family responsibility and sick days left">
                    <span className="mb mb-annual" title="Annual">{formatNumber(t.annual_available)}</span>
                    <span className="mb mb-family" title="Family responsibility">{formatNumber(t.family_available)}</span>
                    <span className="mb mb-sick" title="Sick">{formatNumber(t.sick_available)}</span>
                  </div>
                  <Icon name="chevronRight" size={18} className="row-chevron" />
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="legend muted small">
          <span className="mb mb-annual">A</span> Annual <span className="mb mb-family">F</span> Family responsibility{" "}
          <span className="mb mb-sick">S</span> Sick — days left
        </div>
      </Section>
    </div>
  );
}
