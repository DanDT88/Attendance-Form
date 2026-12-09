import { useEffect, type ReactNode } from "react";
import { BrowserRouter, MemoryRouter, Navigate, Route, Routes, useNavigate } from "react-router";
import { ErrorNote, Loading } from "./components/Bits";
import { Layout } from "./components/Layout";
import { DemoBar, DemoLogin } from "./demo/DemoLogin";
import { AuthProvider, useAuth } from "./lib/auth";
import { LiveProvider } from "./lib/live";
import { refreshSubscription } from "./lib/push";
import { configured } from "./lib/supabase";
import { ToastProvider } from "./lib/toast";
import type { Role } from "./lib/types";
import { Account } from "./pages/Account";
import { Approvals } from "./pages/Approvals";
import { Employee } from "./pages/Employee";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Notifications } from "./pages/Notifications";
import { RecordSick } from "./pages/RecordSick";
import { RequestDetail } from "./pages/RequestDetail";
import { RequestLeave } from "./pages/RequestLeave";
import { Team } from "./pages/Team";
import { Settings } from "./pages/admin/Settings";
import { UserForm } from "./pages/admin/UserForm";
import { Users } from "./pages/admin/Users";

/** Follows the links in push notifications that the service worker passes on. */
function ServiceWorkerLinks() {
  const navigate = useNavigate();
  useEffect(() => {
    // The demo runs in a sandboxed frame, where even reading navigator.serviceWorker throws.
    if (import.meta.env.VITE_DEMO || !("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "navigate" && typeof e.data.url === "string") navigate(e.data.url);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);
  return null;
}

/** Shows a page only to the right people (the database checks again). */
function Only({ roles, leave, children }: { roles?: Role[]; leave?: boolean; children: ReactNode }) {
  const { profile } = useAuth();
  if (!profile) return null;
  const roleOk = !roles || roles.includes(profile.role);
  const leaveOk = !leave || profile.has_leave;
  // With both, either is enough: directors record sick leave for others even without leave of their own.
  const ok = roles && leave ? roleOk || leaveOk : roleOk && leaveOk;
  if (!ok) return <Navigate to="/" replace />;
  return <>{children}</>;
}

function Signedin() {
  const { profile, profileError, signOut, refreshProfile } = useAuth();

  useEffect(() => {
    if (profile) void refreshSubscription().catch(() => undefined);
  }, [profile]);

  if (!profile) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Prop Leave</h1>
          <ErrorNote message={profileError ?? "Could not load your account."} onRetry={refreshProfile} />
          <button type="button" className="button button-ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </div>
    );
  }
  if (!profile.active) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Prop Leave</h1>
          <ErrorNote message="Your account has been deactivated. Ask the administrator." />
          <button type="button" className="button button-ghost" onClick={signOut}>
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const home = profile.has_leave ? <Home /> : <Navigate to={profile.role === "admin" ? "/admin" : profile.role === "director" ? "/approvals" : "/account"} replace />;

  return (
    <LiveProvider>
      <ServiceWorkerLinks />
      <Layout>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/request" element={<Only leave><RequestLeave /></Only>} />
          <Route path="/sick" element={<Only roles={["director"]} leave><RecordSick /></Only>} />
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="/approvals" element={<Only roles={["director"]}><Approvals /></Only>} />
          <Route path="/team" element={<Only roles={["director"]}><Team /></Only>} />
          <Route path="/team/:id" element={<Only roles={["director"]}><Employee /></Only>} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/account" element={<Account />} />
          <Route path="/admin" element={<Only roles={["admin"]}><Users /></Only>} />
          <Route path="/admin/users/new" element={<Only roles={["admin"]}><UserForm /></Only>} />
          <Route path="/admin/users/:id" element={<Only roles={["admin"]}><UserForm key="edit" /></Only>} />
          <Route path="/admin/settings" element={<Only roles={["admin"]}><Settings /></Only>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </LiveProvider>
  );
}

function Gate() {
  const { loading, session } = useAuth();
  if (loading) return <div className="splash"><Loading /></div>;
  if (!session) {
    return (
      <Routes>
        <Route path="*" element={import.meta.env.VITE_DEMO ? <DemoLogin /> : <Login />} />
      </Routes>
    );
  }
  return <Signedin />;
}

export function App() {
  if (!configured) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Prop Leave</h1>
          <ErrorNote message="This copy of the app was built without its Supabase settings (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY). See the README." />
        </div>
      </div>
    );
  }
  // The demo keeps the page address to itself: it runs inside another page.
  const Router = import.meta.env.VITE_DEMO ? MemoryRouter : BrowserRouter;
  return (
    <Router>
      <ToastProvider>
        <AuthProvider>
          {import.meta.env.VITE_DEMO ? <DemoBar /> : null}
          <Gate />
        </AuthProvider>
      </ToastProvider>
    </Router>
  );
}
