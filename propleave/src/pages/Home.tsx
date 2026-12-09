import { Link } from "react-router";
import { BalanceCards, BalanceExplainer } from "../components/Balances";
import { Empty, ErrorNote, Loading, Section } from "../components/Bits";
import { Icon } from "../components/Icon";
import { RequestList } from "../components/RequestList";
import { getBalances, listRequests } from "../lib/api";
import { useMe } from "../lib/auth";
import { firstName, todayIso } from "../lib/format";
import { useLive } from "../lib/live";
import { useAsync } from "../lib/useAsync";
import { useState } from "react";

export function Home() {
  const me = useMe();
  const { requestsVersion } = useLive();
  const balances = useAsync(() => getBalances(), [requestsVersion]);
  const requests = useAsync(() => listRequests({ userId: me.id }), [me.id, requestsVersion]);
  const [showAll, setShowAll] = useState(false);

  const today = todayIso();
  const rows = requests.data ?? [];
  const current = rows.filter((r) => r.status === "pending" || (r.status === "approved" && r.end_date >= today));
  const past = rows.filter((r) => !current.includes(r));

  return (
    <div className="page">
      <p className="greeting">Hi {firstName(me.full_name)}</p>
      {balances.error ? <ErrorNote message={balances.error} onRetry={balances.reload} /> : null}
      {balances.data ? <BalanceCards balances={balances.data} /> : !balances.error ? <Loading /> : null}

      <div className="actions">
        <Link to="/request" className="button button-primary button-big">
          <Icon name="plus" />
          Request leave
        </Link>
        <Link to="/sick" className="button button-secondary button-big">
          <Icon name="thermometer" />
          Record sick leave
        </Link>
      </div>

      {requests.error ? <ErrorNote message={requests.error} onRetry={requests.reload} /> : null}
      {requests.data ? (
        <>
          <Section title="Upcoming and pending">
            {current.length ? <RequestList rows={current} /> : <Empty>Nothing booked yet.</Empty>}
          </Section>
          {past.length ? (
            <Section title="History">
              <RequestList rows={showAll ? past : past.slice(0, 8)} />
              {past.length > 8 && !showAll ? (
                <button type="button" className="link-button" onClick={() => setShowAll(true)}>
                  Show all {past.length}
                </button>
              ) : null}
            </Section>
          ) : null}
        </>
      ) : !requests.error ? (
        <Loading />
      ) : null}

      {balances.data ? <BalanceExplainer balances={balances.data} /> : null}
    </div>
  );
}
