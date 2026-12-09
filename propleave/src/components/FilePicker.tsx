import { useRef, useState } from "react";
import { ACCEPTED_FILES, checkFile } from "../lib/api";
import { formatBytes } from "../lib/format";
import { Icon } from "./Icon";

/** Choose PDF, Word or photo files (a doctor's note); up to 5. */
export function FilePicker({
  files,
  onChange,
  label = "Attach a file",
  max = 5,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  label?: string;
  max?: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  function add(list: FileList | null) {
    if (!list) return;
    const next = [...files];
    for (const file of Array.from(list)) {
      const checked = checkFile(file);
      if ("error" in checked) {
        setError(checked.error);
        continue;
      }
      if (next.length >= max) {
        setError(`You can attach up to ${max} files.`);
        break;
      }
      next.push(file);
      setError(null);
    }
    onChange(next);
    if (input.current) input.current.value = "";
  }

  return (
    <div className="files">
      {files.length ? (
        <ul className="file-list">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              <Icon name="file" size={18} />
              <span className="file-name">{f.name}</span>
              <span className="muted small">{formatBytes(f.size)}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove ${f.name}`}
                onClick={() => onChange(files.filter((_, j) => j !== i))}
              >
                <Icon name="x" size={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length < max ? (
        <button type="button" className="button button-ghost" onClick={() => input.current?.click()}>
          <Icon name="paperclip" size={18} />
          {files.length ? "Add another file" : label}
        </button>
      ) : null}
      <input
        ref={input}
        type="file"
        accept={ACCEPTED_FILES}
        multiple
        hidden
        onChange={(e) => add(e.target.files)}
      />
      <div className="muted small">PDF, Word document or a photo, up to 10 MB each.</div>
      {error ? <div className="field-error">{error}</div> : null}
    </div>
  );
}
