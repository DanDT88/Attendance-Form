import type { Session } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getProfile } from "./api";
import { removeThisDevice } from "./push";
import { supabase } from "./supabase";
import type { Profile } from "./types";

interface AuthState {
  /** Still finding out whether someone is signed in. */
  loading: boolean;
  session: Session | null;
  profile: Profile | null;
  /** Signed in, but the profile could not be loaded (not set up, or offline). */
  profileError: string | null;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      setProfileError(null);
      return;
    }
    try {
      const p = await getProfile(s.user.id);
      setProfile(p);
      setProfileError(p ? null : "Your login works, but your account has not been set up. Ask the administrator.");
    } catch (error) {
      setProfileError((error as Error).message);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    supabase.auth.getSession().then(async ({ data }) => {
      if (cancelled) return;
      setSession(data.session);
      await loadProfile(data.session);
      if (!cancelled) setLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      // Token refreshes keep the same person; only reload on sign in and out.
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
        // Runs outside the auth callback, as Supabase recommends.
        setTimeout(() => void loadProfile(s), 0);
      }
    });
    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const value: AuthState = {
    loading,
    session,
    profile,
    profileError,
    refreshProfile: () => loadProfile(session),
    signOut: async () => {
      await removeThisDevice().catch(() => undefined);
      await supabase.auth.signOut();
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth outside AuthProvider");
  return value;
}

/** The signed-in person's profile; only use under <RequireProfile>. */
export function useMe(): Profile {
  const { profile } = useAuth();
  if (!profile) throw new Error("useMe without a profile");
  return profile;
}
