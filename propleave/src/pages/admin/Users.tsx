import { useState } from "react";
import { Link } from "react-router";
import { Empty, ErrorNote, Loading, Segmented } from "../../components/Bits";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/Layout";
import { listProfiles } from "../../lib/api";
import { contactLabel, ROLE_LABEL } from "../../lib/format";
import { useAsync } from "../../lib/useAsync";

export function Users() {
  const { data, error, reload } = useAsync(() => listProfiles(), []);
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState<"active" | "inactive">("active");

  const rows = (data ?? [])
    .filter((p) => (show === "active" ? p.active : !p.active))
    .filter((p) =>
      `${p.full_name} ${contactLabel(p)} ${p.phone ?? ""} ${p.job_title ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()),
    );
  const inactiveCount = (data ?? []).filter((p) => !p.active).length;

  return (
    <div className="page">
      <PageHeader title="People">
        <Link to="/admin/settings" className="icon-button" aria-label="Settings">
          <Icon name="settings" size={22} />
        </Link>
      </PageHeader>
      <Link to="/admin/users/new" className="button button-primary button-big">
        <Icon name="plus" /> Add a person
      </Link>
      {error ? <ErrorNote message={error} onRetry={reload} /> : null}
      <label className="search">
        <Icon name="search" size={18} />
        <input type="search" placeholder="Find someone" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      {inactiveCount ? (
        <Segmented
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: "active", label: "Active" },
            { value: "inactive", label: `Deactivated (${inactiveCount})` },
          ]}
        />
      ) : null}
      {!data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>No one here yet.</Empty>
      ) : (
        <ul className="list">
          {rows.map((p) => (
            <li key={p.id}>
              <Link to={`/admin/users/${p.id}`} className="row person">
                <div className="row-main">
                  <div className="row-title">
                    {p.full_name}
                    {p.role !== "user" ? <span className={`pill pill-${p.role}`}>{ROLE_LABEL[p.role]}</span> : null}
                  </div>
                  <div className="row-sub">
                    {contactLabel(p)}
                    {p.job_title ? ` · ${p.job_title}` : ""}
                  </div>
                </div>
                <Icon name="chevronRight" size={18} className="row-chevron" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small center">{(data ?? []).filter((p) => p.active).length} active people</p>
    </div>
  );
}
