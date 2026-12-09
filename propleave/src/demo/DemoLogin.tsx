// Demo build only: sign in by picking one of the made-up people, and a bar to
// switch to someone else. Reaches the demo client through src/lib/supabase
// (swapped in by vite.demo.config.ts), so the normal build never loads it.

import { useState } from "react";
import { useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { ROLE_LABEL } from "../lib/format";
import { supabase } from "../lib/supabase";
import type { Role } from "../lib/types";

interface DemoAccount {
  email: string;
  phone: string | null;
  full_name: string;
  role: Role;
  job_title: string | null;
}
interface DemoApi {
  accounts: () => DemoAccount[];
  signInAs: (email: string) => Promise<{ error: { message: string } | null }>;
}
const demo = () => (supabase as unknown as { demo: DemoApi }).demo;

const GROUPS: { role: Role; title: string; what: string }[] = [
  { role: "user", title: "Employees", what: "See their leave, ask for leave, record sick leave." },
  { role: "director", title: "Directors", what: "Approve or reject, see everyone's leave." },
  { role: "admin", title: "Administrator", what: "Adds and removes people, sets passwords and settings." },
];

function initials(name: string) {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function DemoLogin() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accounts = demo().accounts();

  async function pick(email: string) {
    setBusy(email);
    setError(null);
    navigate("/", { replace: true });
    const { error } = await demo().signInAs(email);
    if (error) {
      setError(/banned/i.test(error.message) ? "That account has been deactivated by the administrator." : error.message);
      setBusy(null);
    }
  }

  return (
    <div className="login demo-login">
      <div className="login-card">
        <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={64} height={64} />
        <h1>Prop Leave demo</h1>
        <p className="muted">Choose who to be. You can switch at any time from the bar at the top.</p>
        {error ? <div className="field-error" role="alert">{error}</div> : null}
        {GROUPS.map((g) => {
          const people = accounts.filter((a) => a.role === g.role);
          if (!people.length) return null;
          return (
            <section key={g.role} className="demo-group">
              <h2>{g.title}</h2>
              <p className="muted small">{g.what}</p>
              <ul className="list">
                {people.map((a) => (
                  <li key={a.email}>
                    <button type="button" className="row demo-person" disabled={busy !== null} onClick={() => pick(a.email)}>
                      <span className="avatar small" aria-hidden="true">{initials(a.full_name)}</span>
                      <span className="row-main">
                        <span className="row-title">{a.full_name}</span>
                        <span className="row-sub">
                          {a.job_title ?? ROLE_LABEL[a.role]}
                          {a.phone ? " · no email: signs in with a cellphone number, gets SMS" : ""}
                        </span>
                      </span>
                      <span className="row-chevron" aria-hidden="true">{busy === a.email ? "…" : "›"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        <p className="muted small">
          Everything runs in this browser with made-up people. Emails, SMS messages and phone notifications are switched off, and
          reloading the page starts the demo over.
        </p>
      </div>
    </div>
  );
}

export function DemoBar() {
  const { profile, signOut } = useAuth();
  const navigate = useNavigate();
  if (!profile) return null;
  return (
    <div className="demo-bar">
      <span>
        Demo: <strong>{profile.full_name}</strong> · {ROLE_LABEL[profile.role]}
      </span>
      <button
        type="button"
        onClick={async () => {
          await signOut();
          navigate("/", { replace: true });
        }}
      >
        Switch person
      </button>
    </div>
  );
}
