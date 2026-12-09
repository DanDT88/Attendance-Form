import { useEffect, useState, type FormEvent } from "react";
import { InfoNote, Section } from "../components/Bits";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { useAuth, useMe } from "../lib/auth";
import { contactLabel, ROLE_LABEL } from "../lib/format";
import { disablePush, enablePush, isIos, pushState, type PushState } from "../lib/push";
import { supabase } from "../lib/supabase";
import { useToast } from "../lib/toast";

const PUSH_TEXT: Record<PushState, string> = {
  on: "This device gets a notification when something happens to your leave.",
  off: "Get a notification on this device when a request comes in or is decided.",
  denied: "Notifications are blocked for Prop Leave in this browser's settings. Allow them there, then come back.",
  unsupported: "This browser cannot show notifications. You will still get your messages.",
  "not-configured": "Notifications have not been set up for this app yet. You will still get your messages.",
  "ios-install": "",
  demo: "In the live app, this turns on notifications on this phone or laptop. They are switched off in the demo; emails and SMS messages are too.",
};

export function Account() {
  const me = useMe();
  const { signOut } = useAuth();
  const toast = useToast();
  const [push, setPush] = useState<PushState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  useEffect(() => {
    pushState().then(setPush).catch(() => setPush("unsupported"));
  }, []);

  async function togglePush() {
    setPushBusy(true);
    try {
      const next = push === "on" ? await disablePush() : await enablePush();
      setPush(next);
      if (next === "on") toast("Notifications are on for this device.");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setPushBusy(false);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    setPwError(null);
    if (password.length < 8) return setPwError("Use at least 8 characters.");
    if (password !== password2) return setPwError("The two passwords are different.");
    setPwBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setPwBusy(false);
    if (error) return setPwError(error.message);
    setPassword("");
    setPassword2("");
    toast("Your password has been changed.");
  }

  return (
    <div className="page">
      <PageHeader title="Account" />
      <div className="card profile-card">
        <div className="avatar" aria-hidden="true">
          {me.full_name
            .split(/\s+/)
            .map((w) => w[0])
            .slice(0, 2)
            .join("")
            .toUpperCase()}
        </div>
        <div>
          <div className="profile-name">{me.full_name}</div>
          <div className="muted">{contactLabel(me)}</div>
          <div className="muted small">
            {ROLE_LABEL[me.role]}
            {me.job_title ? ` · ${me.job_title}` : ""}
          </div>
        </div>
      </div>

      <Section title="Notifications on this device">
        {push === "ios-install" ? (
          <InfoNote>
            On an iPhone, first add Prop Leave to your Home Screen: tap <strong>Share</strong>, then{" "}
            <strong>Add to Home Screen</strong>. Open it from there and come back to this page to turn notifications on.
          </InfoNote>
        ) : push ? (
          <div className="card push-card">
            <p>{PUSH_TEXT[push]}</p>
            {push === "on" || push === "off" ? (
              <button type="button" className={push === "on" ? "button button-ghost" : "button button-primary"} disabled={pushBusy} onClick={togglePush}>
                <Icon name="bell" />
                {pushBusy ? "One moment…" : push === "on" ? "Turn off on this device" : "Turn on notifications"}
              </button>
            ) : null}
          </div>
        ) : null}
        {!isIos() ? (
          <p className="muted small">
            Tip: install Prop Leave like an app. In Chrome, open the menu and choose <strong>Install app</strong> or{" "}
            <strong>Add to Home screen</strong>.
          </p>
        ) : null}
      </Section>

      <Section title="Change password">
        <form className="form card" onSubmit={changePassword}>
          <label className="field">
            <span>New password</span>
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="field">
            <span>Type it again</span>
            <input type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
          </label>
          {pwError ? <div className="field-error">{pwError}</div> : null}
          <button type="submit" className="button button-secondary" disabled={pwBusy || !password}>
            {pwBusy ? "Saving…" : "Change password"}
          </button>
        </form>
      </Section>

      <button type="button" className="button button-ghost" onClick={signOut}>
        <Icon name="logout" /> Sign out
      </button>
    </div>
  );
}
