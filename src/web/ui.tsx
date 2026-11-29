import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX_FILE_BYTES } from '../shared/types.ts';

export const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(2)} MB`;

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const message = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');

/** Loads data, ignoring out-of-date responses. Old data stays visible while reloading. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const latest = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    const id = ++latest.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const data = await loadRef.current();
      if (id === latest.current) setState({ data, loading: false });
    } catch (error) {
      if (id === latest.current) setState({ error: message(error), loading: false });
    }
  }, []);
  useEffect(() => { void reload(); }, [key, reload]);
  return { ...state, reload };
}

/** Runs one action at a time and exposes its busy and error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export const ErrorNote = ({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) =>
  children ? (
    <div className="note error" role="alert">
      <span>{children}</span>
      {onRetry && <button onClick={onRetry}>Retry</button>}
    </div>
  ) : null;

export const Loading = ({ label = 'Loading…' }) => <p className="state" role="status"><span className="spinner" />{label}</p>;

export const Empty = ({ title, hint }: { title: string; hint?: string }) => (
  <div className="state empty"><strong>{title}</strong>{hint && <span>{hint}</span>}</div>
);

/** A destructive button that needs a second click. */
export function ConfirmButton({ label, confirm, disabled, onConfirm }: {
  label: string; confirm: string; disabled?: boolean; onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button className="danger" disabled={disabled}
      onClick={() => (armed ? (setArmed(false), onConfirm()) : setArmed(true))}>
      {armed ? confirm : label}
    </button>
  );
}

export function fileProblem(file: File): string {
  if (!/\.(pdf|csv|txt)$/i.test(file.name)) return 'Only PDF, CSV and TXT files are allowed.';
  if (file.size === 0) return 'The file is empty.';
  if (file.size > MAX_FILE_BYTES) return 'The file is larger than the 5 MB limit.';
  return '';
}

export function UploadButton({ label, accept = '.pdf,.csv,.txt', onUpload }: {
  label: string; accept?: string; onUpload: (form: FormData) => Promise<unknown>;
}) {
  const { busy, error, setError, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const choose = (file: File | undefined) => {
    if (!file) return;
    const problem = fileProblem(file);
    if (problem) return setError(`${file.name}: ${problem}`);
    const form = new FormData();
    form.append('file', file);
    void run(() => onUpload(form));
  };
  return (
    <div className="upload">
      <button className="primary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Uploading…' : label}
      </button>
      <input ref={input} type="file" hidden accept={accept}
        onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
      <small>PDF, CSV or TXT, up to 5 MB</small>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
