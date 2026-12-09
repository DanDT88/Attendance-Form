import { useState } from "react";
import { Link, useParams } from "react-router";
import { BalanceCards } from "../components/Balances";
import { Empty, ErrorNote, Loading, Section } from "../components/Bits";
import { AdjustDialog } from "../components/Dialogs";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { RequestList } from "../components/RequestList";
import { getBalances, getProfile, listAdjustments, listRequests } from "../lib/api";
import { useMe } from "../lib/auth";
import { contactLabel, formatDate, formatNumber, TYPE_LABEL } from "../lib/format";
import { useLive } from "../lib/live";
import { useAsync } from "../lib/useAsync";

export function Employee() {
  const { id = "" } = useParams();
  const me = useMe();
  const { requestsVersion } = useLive();
  const profile = useAsync(() => getProfile(id), [id]);
  const balances = useAsync(() => getBalances(id), [id, requestsVersion]);
  const requests = useAsync(() => listRequests({ userId: id }), [id, requestsVersion]);
  const adjustments = useAsync(() => listAdjustments(id), [id, requestsVersion]);
  const [adjusting, setAdjusting] = useState(false);

  const p = profile.data;
  if (profile.error) return <div className="page"><PageHeader title="Employee" back /><ErrorNote message={profile.error} /></div>;
  if (!p) return <div className="page"><PageHeader title="Employee" back /><Loading /></div>;

  return (
    <div className="page">
      <PageHeader title={p.full_name} back="/team" />
      <p className="muted">
        {p.job_title ? `${p.job_title} · ` : ""}
        Started {formatDate(p.start_date, { weekday: false })} ·{" "}
        <a href={p.email ? `mailto:${p.email}` : `tel:${p.phone}`}>{contactLabel(p)}</a>
      </p>
      {balances.data ? <BalanceCards balances={balances.data} /> : <Loading />}

      <div className="actions">
        <Link to={`/sick?for=${p.id}`} className="button button-secondary">
          <Icon name="thermometer" /> Record sick leave
        </Link>
        {p.id !== me.id ? (
          <button type="button" className="button button-ghost" onClick={() => setAdjusting(true)}>
            <Icon name="sliders" /> Adjust balance
          </button>
        ) : null}
      </div>

      <Section title="Leave">
        {requests.data ? requests.data.length ? <RequestList rows={requests.data} /> : <Empty>No leave yet.</Empty> : <Loading />}
      </Section>

      {adjustments.data?.length ? (
        <Section title="Adjustments">
          <ul className="mini-list">
            {adjustments.data.map((a) => (
              <li key={a.id}>
                <strong className={a.days < 0 ? "danger-text" : ""}>
                  {a.days > 0 ? "+" : ""}
                  {formatNumber(a.days)}
                </strong>{" "}
                {TYPE_LABEL[a.leave_type].toLowerCase()} · {a.reason}
                <div className="muted small">
                  {formatDate(a.effective_date, { short: true })}
                  {a.created_by_name ? ` · ${a.created_by_name}` : ""}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {adjusting ? (
        <AdjustDialog
          userId={p.id}
          name={p.full_name.split(" ")[0]}
          onClose={() => setAdjusting(false)}
          onDone={() => {
            setAdjusting(false);
            balances.reload();
            adjustments.reload();
          }}
        />
      ) : null}
    </div>
  );
}
