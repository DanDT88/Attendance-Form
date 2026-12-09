import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Empty, ErrorNote, Loading } from "../components/Bits";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { listNotifications, markRead } from "../lib/api";
import { timeAgo } from "../lib/format";
import { useLive } from "../lib/live";
import { useAsync } from "../lib/useAsync";

export function Notifications() {
  const navigate = useNavigate();
  const { unread, refreshUnread } = useLive();
  const { data, error, reload } = useAsync(() => listNotifications(), [unread]);
  // Opening the list counts as reading it: the badge clears, but the ones that
  // were new keep their dot until the person leaves the page.
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const marking = useRef(false);

  useEffect(() => {
    if (!data || marking.current) return;
    const unreadIds = data.filter((n) => !n.read_at).map((n) => n.id);
    if (unreadIds.length === 0) return;
    marking.current = true;
    setFresh((prev) => new Set([...prev, ...unreadIds]));
    markRead(unreadIds)
      .catch(() => undefined)
      .finally(() => {
        marking.current = false;
        refreshUnread();
      });
  }, [data, refreshUnread]);

  return (
    <div className="page">
      <PageHeader title="Notifications" back />
      {error ? <ErrorNote message={error} onRetry={reload} /> : null}
      {!data ? (
        <Loading />
      ) : data.length === 0 ? (
        <Empty>
          <Icon name="bell" size={28} />
          <div>No notifications yet.</div>
        </Empty>
      ) : (
        <ul className="list">
          {data.map((n) => {
            const isNew = fresh.has(n.id) || !n.read_at;
            const body = (
              <>
                <span className="unread-dot" aria-label={isNew ? "New" : undefined} />
                <div className="row-main">
                  <div className="row-title">{n.title}</div>
                  <div className="row-sub pre">{n.body}</div>
                  <div className="muted small">{timeAgo(n.created_at)}</div>
                </div>
              </>
            );
            const cls = isNew ? "row note-row unread" : "row note-row";
            return (
              <li key={n.id}>
                {n.link ? (
                  <button type="button" className={cls} onClick={() => navigate(n.link!)}>
                    {body}
                  </button>
                ) : (
                  <div className={cls}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
