import { Link } from "react-router";
import { formatDays, periodLabel, TYPE_LABEL } from "../lib/format";
import type { LeaveRow } from "../lib/types";
import { StatusBadge } from "./Bits";
import { Icon } from "./Icon";

export function RequestList({ rows, showName }: { rows: LeaveRow[]; showName?: boolean }) {
  return (
    <ul className="list">
      {rows.map((r) => (
        <li key={r.id}>
          <Link to={`/requests/${r.id}`} className={`row row-${r.leave_type}`}>
            <div className="row-main">
              <div className="row-title">
                {showName ? r.employee_name : TYPE_LABEL[r.leave_type]}
                <span className="row-days"> · {formatDays(r.days)}</span>
              </div>
              <div className="row-sub">
                {showName ? `${TYPE_LABEL[r.leave_type]} · ` : ""}
                {periodLabel(r)}
                {r.attachment_count ? (
                  <span className="row-clip" title="Has files">
                    <Icon name="paperclip" size={14} />
                    {r.attachment_count}
                  </span>
                ) : null}
              </div>
            </div>
            <StatusBadge status={r.status} type={r.leave_type} />
            <Icon name="chevronRight" size={18} className="row-chevron" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
