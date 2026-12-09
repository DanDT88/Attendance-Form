import type { ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { useMe } from "../lib/auth";
import { useLive } from "../lib/live";
import { Icon, type IconName } from "./Icon";

function Tab({ to, icon, label, badge }: { to: string; icon: IconName; label: string; badge?: number }) {
  return (
    <NavLink to={to} end={to === "/"} className={({ isActive }) => "tab" + (isActive ? " tab-active" : "")}>
      <span className="tab-icon">
        <Icon name={icon} size={22} />
        {badge ? <span className="badge-dot">{badge > 9 ? "9+" : badge}</span> : null}
      </span>
      <span>{label}</span>
    </NavLink>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const me = useMe();
  const { unread } = useLive();
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={28} height={28} />
          <span>Prop Leave</span>
        </Link>
        <Link to="/notifications" className="icon-button bell" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
          <Icon name="bell" size={22} />
          {unread ? <span className="badge-dot">{unread > 9 ? "9+" : unread}</span> : null}
        </Link>
      </header>
      <main className="content">{children}</main>
      <nav className="tabbar" aria-label="Main">
        {me.has_leave && <Tab to="/" icon="home" label="My leave" />}
        {me.role === "director" && <Tab to="/approvals" icon="checkCircle" label="Approvals" />}
        {me.role === "director" && <Tab to="/team" icon="users" label="Team" />}
        {me.role === "admin" && <Tab to="/admin" icon="shield" label="Admin" />}
        <Tab to="/account" icon="user" label="Account" />
      </nav>
    </div>
  );
}

/** Page title with an optional back button and actions on the right. */
export function PageHeader({ title, back, children }: { title: string; back?: boolean | string; children?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="page-header">
      {back ? (
        <button
          type="button"
          className="icon-button"
          aria-label="Back"
          onClick={() => (typeof back === "string" ? navigate(back) : window.history.length > 1 ? navigate(-1) : navigate("/"))}
        >
          <Icon name="chevronLeft" size={24} />
        </button>
      ) : null}
      <h1>{title}</h1>
      {children ? <div className="page-actions">{children}</div> : null}
    </div>
  );
}
