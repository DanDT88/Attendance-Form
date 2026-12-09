import { useState } from "react";
import { Link, useParams } from "react-router";
import { BalanceCards } from "../components/Balances";
import { ErrorNote, Loading, Modal, Section, StatusBadge } from "../components/Bits";
import { CancelDialog, DecideDialog } from "../components/Dialogs";
import { FilePicker } from "../components/FilePicker";
import { Icon } from "../components/Icon";
import { PageHeader } from "../components/Layout";
import { addAttachments, getRequest, openFile } from "../lib/api";
import { useMe } from "../lib/auth";
import { formatBytes, formatDate, formatDateTime, formatDays, messagesBy, TYPE_LABEL } from "../lib/format";
import { useLive } from "../lib/live";
import { useToast } from "../lib/toast";
import { useAsync } from "../lib/useAsync";

export function RequestDetail() {
  const { id = "" } = useParams();
  const me = useMe();
  const toast = useToast();
  const { requestsVersion } = useLive();
  const { data: r, error, reload } = useAsync(() => getRequest(id), [id, requestsVersion]);
  const [dialog, setDialog] = useState<"approve" | "reject" | "cancel" | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<{ url: string; name: string; image: boolean } | null>(null);

  if (error) return <div className="page"><PageHeader title="Leave" back /><ErrorNote message={error} onRetry={reload} /></div>;
  if (!r) return <div className="page"><PageHeader title="Leave" back /><Loading /></div>;

  const mine = r.user_id === me.id;
  const p = r.permissions;

  async function open(path: string, name: string, mime: string) {
    if (import.meta.env.VITE_DEMO) {
      // The demo runs inside another page, where new windows are blocked: show it here.
      try {
        setPreview({ url: await openFile(path), name, image: mime.startsWith("image/") });
      } catch (e) {
        toast((e as Error).message, "error");
      }
      return;
    }
    // Open the window first: browsers block pop-ups opened after an await.
    const win = window.open("", "_blank");
    try {
      const url = await openFile(path);
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch (e) {
      win?.close();
      toast((e as Error).message, "error");
    }
  }

  async function upload() {
    setUploading(true);
    try {
      await addAttachments(r!, files);
      setFiles([]);
      toast(me.role === "director" && !mine ? "File added." : "File added and sent to the directors.");
      reload();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="page">
      <PageHeader title={TYPE_LABEL[r.leave_type]} back />

      <div className={`card detail detail-${r.leave_type}`}>
        <div className="detail-top">
          {!mine ? <div className="detail-name">{r.employee_name}</div> : null}
          <StatusBadge status={r.status} type={r.leave_type} />
        </div>
        <div className="detail-days">{formatDays(r.days)}</div>
        <dl className="facts">
          <dt>From</dt>
          <dd>
            {formatDate(r.start_date)}
            {r.start_half ? " (afternoon only)" : ""}
          </dd>
          <dt>To</dt>
          <dd>
            {formatDate(r.end_date)}
            {r.end_half ? " (morning only)" : ""}
          </dd>
          {r.reason ? (
            <>
              <dt>{r.leave_type === "sick" ? "Note" : "Reason"}</dt>
              <dd className="pre">{r.reason}</dd>
            </>
          ) : null}
          <dt>{r.leave_type === "sick" ? "Recorded" : "Requested"}</dt>
          <dd>
            {formatDateTime(r.created_at)}
            {r.created_by_name ? ` by ${r.created_by_name}` : ""}
          </dd>
          {r.decided_at && r.decided_by_name ? (
            <>
              <dt>{r.status === "rejected" ? "Rejected" : "Approved"}</dt>
              <dd>
                {formatDateTime(r.decided_at)} by {r.decided_by_name}
              </dd>
            </>
          ) : null}
          {r.decision_note ? (
            <>
              <dt>{r.status === "rejected" ? "Reason" : "Message"}</dt>
              <dd className="pre">{r.decision_note}</dd>
            </>
          ) : null}
          {r.cancelled_at ? (
            <>
              <dt>Cancelled</dt>
              <dd>
                {formatDateTime(r.cancelled_at)}
                {r.cancelled_by_name ? ` by ${r.cancelled_by_name}` : ""}
              </dd>
            </>
          ) : null}
          {r.cancel_note ? (
            <>
              <dt>Why</dt>
              <dd className="pre">{r.cancel_note}</dd>
            </>
          ) : null}
        </dl>

        {p.can_decide ? (
          <div className="decide">
            <button type="button" className="button button-approve" onClick={() => setDialog("approve")}>
              <Icon name="check" /> Approve
            </button>
            <button type="button" className="button button-reject" onClick={() => setDialog("reject")}>
              <Icon name="x" /> Reject
            </button>
          </div>
        ) : r.status === "pending" && mine && me.role === "director" ? (
          <p className="muted small">Another director has to approve your own leave.</p>
        ) : r.status === "pending" && mine ? (
          <p className="muted small">Waiting for a director. You will get an {messagesBy(me)} and a notification.</p>
        ) : null}
      </div>

      <Section title="Files">
        {r.attachments.length ? (
          <ul className="file-list">
            {r.attachments.map((a) => (
              <li key={a.id}>
                <Icon name="file" size={18} />
                <button type="button" className="link-button file-name" onClick={() => open(a.path, a.file_name, a.mime_type)}>
                  {a.file_name}
                </button>
                <span className="muted small">{formatBytes(a.size_bytes)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">{r.leave_type === "sick" ? "No doctor's note yet." : "No files."}</p>
        )}
        {p.can_attach ? (
          <div className="attach-more">
            <FilePicker files={files} onChange={setFiles} label={r.leave_type === "sick" ? "Add a doctor's note" : "Add a file"} />
            {files.length ? (
              <button type="button" className="button button-primary" disabled={uploading} onClick={upload}>
                {uploading ? "Uploading…" : `Upload ${files.length === 1 ? "file" : `${files.length} files`}`}
              </button>
            ) : null}
          </div>
        ) : null}
      </Section>

      {!mine && r.balances?.length ? (
        <Section
          title={`${r.employee_name.split(" ")[0]}'s balances`}
          action={me.role === "director" ? <Link to={`/team/${r.user_id}`} className="link-button">All leave</Link> : undefined}
        >
          <BalanceCards balances={r.balances} compact />
        </Section>
      ) : null}

      {p.can_cancel ? (
        <button type="button" className="button button-ghost danger-text" onClick={() => setDialog("cancel")}>
          {r.status === "pending" ? "Withdraw this request" : "Cancel this leave"}
        </button>
      ) : null}

      {dialog === "approve" || dialog === "reject" ? (
        <DecideDialog
          request={r}
          approve={dialog === "approve"}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reload();
          }}
        />
      ) : null}
      {dialog === "cancel" ? (
        <CancelDialog
          requestId={r.id}
          needsNote={p.cancel_needs_note}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reload();
          }}
        />
      ) : null}
      {preview ? (
        <Modal title={preview.name} onClose={() => setPreview(null)}>
          {preview.image ? (
            <img className="file-preview" src={preview.url} alt={preview.name} />
          ) : (
            <p className="muted">In the live app this opens the file. The demo can only show pictures.</p>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
