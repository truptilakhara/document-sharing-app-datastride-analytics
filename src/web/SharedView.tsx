/** The anonymous, view-only page behind a temporary link. */
import { useEffect, useRef, useState } from 'react';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PublicLinkDto } from '../shared/types.ts';
import { ApiError, fetchShared } from './api.ts';
import { formatSize, Loading, message } from './ui.tsx';

const CHECK_MS = 5000;
type State =
  | { status: 'loading' }
  | { status: 'open'; info: PublicLinkDto; bytes: ArrayBuffer; deadline: number }
  | { status: 'closed'; title: string; detail: string };

const closedState = (error: unknown): State => {
  const code = error instanceof ApiError ? error.code : '';
  if (code === 'LINK_EXPIRED') return { status: 'closed', title: 'Link expired', detail: 'The time limit for this link is over.' };
  if (code === 'LINK_ENDED') return { status: 'closed', title: 'Link no longer available', detail: 'The owner ended this link or the document was removed.' };
  if (code === 'NOT_FOUND') return { status: 'closed', title: 'Invalid link', detail: 'Check that you copied the whole link.' };
  return { status: 'closed', title: 'Could not open the document', detail: `${message(error)} Reload to try again.` };
};
const isFinal = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 410);

export function SharedView() {
  const [token, setToken] = useState(location.hash.slice(1));
  const [state, setState] = useState<State>({ status: 'loading' });
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    const update = () => setToken(location.hash.slice(1));
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    (async () => {
      try {
        if (!token) throw new ApiError(404, 'NOT_FOUND', 'Invalid link.');
        const info: PublicLinkDto = await (await fetchShared(token)).json();
        const bytes = await (await fetchShared(token, '/content')).arrayBuffer();
        // Use the server's clock, so a wrong clock on this device does not extend access.
        const deadline = performance.now() + Date.parse(info.expiresAt) - Date.parse(info.serverTime);
        if (!cancelled) {
          setRemaining(deadline - performance.now());
          setState({ status: 'open', info, bytes, deadline });
        }
      } catch (error) {
        if (!cancelled) setState(closedState(error));
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (state.status !== 'open') return;
    let stopped = false;
    const expire = () => setState(closedState(new ApiError(410, 'LINK_EXPIRED', 'Link expired.')));
    const tick = () => {
      const left = state.deadline - performance.now();
      if (left <= 0) expire(); else setRemaining(left);
    };
    const check = () => fetchShared(token).catch((error) => {
      if (!stopped && isFinal(error)) setState(closedState(error));
    });
    const clock = setInterval(tick, 500);
    const poll = setInterval(check, CHECK_MS);
    const onVisible = () => { tick(); void check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(clock);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state, token]);

  if (state.status === 'loading') return <main className="centered"><Loading label="Opening shared document…" /></main>;
  if (state.status === 'closed') {
    return <main className="centered"><div className="card narrow"><h1>{state.title}</h1><p>{state.detail}</p></div></main>;
  }
  const seconds = Math.ceil(remaining / 1000);
  const left = seconds >= 3600 ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
    : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <main className="shared">
      <div className="head">
        <div><h1>{state.info.filename}</h1>
          <p className="muted">View only · {formatSize(state.info.size)}</p></div>
        <span className="badge" role="timer">Expires in {left}</span>
      </div>
      <div className="viewer" onContextMenu={(e) => e.preventDefault()}>
        {state.info.type === 'pdf' ? <Pdf bytes={state.bytes} />
          : state.info.type === 'csv' ? <Csv text={new TextDecoder().decode(state.bytes)} />
            : <pre>{new TextDecoder().decode(state.bytes)}</pre>}
      </div>
    </main>
  );
}

/** Draws pages onto canvases, so there is no browser PDF toolbar with a save button. */
function Pdf({ bytes }: { bytes: ArrayBuffer }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState('Rendering…');
  useEffect(() => {
    let cancelled = false;
    let destroy = () => {};
    (async () => {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      destroy = () => void task.destroy();
      const pdf = await task.promise;
      const count = Math.min(pdf.numPages, 100);
      for (let n = 1; n <= count && !cancelled; n += 1) {
        const page = await pdf.getPage(n);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
        await page.render({ canvas, viewport }).promise;
        if (!cancelled) host.current?.appendChild(canvas);
      }
      if (!cancelled) setStatus(pdf.numPages > count ? `Showing the first ${count} pages.` : '');
    })().catch(() => !cancelled && setStatus('This PDF could not be displayed.'));
    const element = host.current;
    return () => { cancelled = true; destroy(); element?.replaceChildren(); };
  }, [bytes]);
  return <><div ref={host} className="pages" />{status && <p className="muted">{status}</p>}</>;
}

function parseCsv(text: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i += 1) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if ((cell || row.length) && rows.length < maxRows) rows.push([...row, cell]);
  return rows;
}

function Csv({ text }: { text: string }) {
  const rows = parseCsv(text, 1001);
  return (
    <div className="scroll">
      <table className="csv"><tbody>
        {rows.slice(0, 1000).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}
      </tbody></table>
      {rows.length > 1000 && <p className="muted">Showing the first 1,000 rows.</p>}
    </div>
  );
}
