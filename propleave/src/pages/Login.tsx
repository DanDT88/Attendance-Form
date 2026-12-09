import { useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setError(
        /invalid login|invalid credentials/i.test(error.message)
          ? "That email and password do not match."
          : /banned/i.test(error.message)
            ? "Your account has been deactivated. Ask the administrator."
            : /fetch|network/i.test(error.message)
              ? "No connection. Check your internet and try again."
              : error.message,
      );
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={64} height={64} />
        <h1>Prop Leave</h1>
        <p className="muted">Propeller Centre leave</p>
        <form onSubmit={submit} className="form">
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error ? <div className="field-error" role="alert">{error}</div> : null}
          <button type="submit" className="button button-primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="muted small">Forgot your password? Ask the administrator to set a new one.</p>
      </div>
    </div>
  );
}
