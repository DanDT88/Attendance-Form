// Live updates: the unread notification count and a signal that leave
// requests changed, both from Supabase Realtime.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { unreadCount } from "./api";
import { useAuth } from "./auth";
import { supabase } from "./supabase";
import { useToast } from "./toast";

interface Live {
  unread: number;
  refreshUnread: () => void;
  /** Goes up whenever a leave request changes; pages reload when it does. */
  requestsVersion: number;
}

const LiveContext = createContext<Live>({ unread: 0, refreshUnread: () => undefined, requestsVersion: 0 });

export function LiveProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const toast = useToast();
  const [unread, setUnread] = useState(0);
  const [requestsVersion, setRequestsVersion] = useState(0);
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const refreshUnread = useCallback(() => {
    unreadCount().then(setUnread).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!profile) return;
    refreshUnread();
    const channel = supabase
      .channel(`live-${profile.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${profile.id}` },
        (payload) => {
          refreshUnread();
          const title = (payload.new as { title?: string }).title;
          if (title) toastRef.current(title, "info");
          setRequestsVersion((v) => v + 1);
        },
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "leave_requests" }, () =>
        setRequestsVersion((v) => v + 1),
      )
      .subscribe();
    const onFocus = () => {
      refreshUnread();
      setRequestsVersion((v) => v + 1);
    };
    const onVisible = () => document.visibilityState === "visible" && onFocus();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void supabase.removeChannel(channel);
    };
  }, [profile, refreshUnread]);

  return <LiveContext.Provider value={{ unread, refreshUnread, requestsVersion }}>{children}</LiveContext.Provider>;
}

export function useLive() {
  return useContext(LiveContext);
}
