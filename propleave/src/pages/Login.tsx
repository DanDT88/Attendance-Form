import { useState, type FormEvent } from "react";
import { loginEmailFor } from "../../supabase/functions/_shared/phone.ts";
import { supabase } from "../lib/supabase";

export function Login() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // People without an email address sign in with their cellphone number.
    const email = loginEmailFor(login);
    if (!email) {
      setError("Enter your email address or your cellphone number, for example 082 123 4567.");
      return;
    }
    const byPhone = !login.includes("@");
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setError(
        /invalid login|invalid credentials/i.test(error.message)
          ? byPhone
            ? "That cellphone number and password do not match."
            : "That email and password do not match."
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
            <span>Email or cellphone number</span>
            <input
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              value={login}
              onChange={(e) => setLogin(e.target.value)}
            />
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
