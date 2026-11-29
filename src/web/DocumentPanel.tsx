import { useEffect, useState } from 'react';
import type {
  CreatedLinkDto, DirectoryDto, DocumentDetailDto, GrantDto, GrantLevel, LinkDto, UserDto,
} from '../shared/types.ts';
import { api, download } from './api.ts';
import { ConfirmButton, ErrorNote, formatDate, formatSize, Loading, UploadButton, useAction, useLoad } from './ui.tsx';

export function DocumentPanel({ id, user, onClose, onChange }: {
  id: string; user: UserDto; onClose: () => void; onChange: () => void;
}) {
  const { data: doc, error, reload } = useLoad(
    () => api<DocumentDetailDto>('GET', `/documents/${encodeURIComponent(id)}`), `${id}|${user.role}`);
  const action = useAction();
  const refresh = async () => { await reload(); onChange(); };
  const act = (work: () => Promise<unknown>) => void action.run(work).then(refresh);

  useEffect(() => {
    const close = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="panel" role="dialog" aria-modal="true" aria-label="Document details">
        <div className="head">
          <h2>{doc?.filename ?? 'Document'}</h2>
          <button onClick={onClose}>Close</button>
        </div>
        <ErrorNote onRetry={reload}>{error}</ErrorNote>
        <ErrorNote>{action.error}</ErrorNote>
        {!doc && !error && <Loading />}
        {/* A failed reload (for example, access just removed) must not leave old details on screen. */}
        {doc && !error && (doc.trashed && doc.tombstone ? (
          <p className="note">This document is in the trash. Deleted by <b>{doc.deletedByName}</b> on {formatDate(doc.deletedAt)}.
            Its contents are only available to the owner and admins.</p>
        ) : (
          <>
            <dl>
              <dt>Owner</dt><dd>{doc.ownerName}</dd>
              <dt>Type</dt><dd>{doc.type.toUpperCase()}</dd>
              <dt>Size</dt><dd>{formatSize(doc.size)}</dd>
              <dt>Created</dt><dd>{formatDate(doc.createdAt)}</dd>
              <dt>Updated</dt><dd>{formatDate(doc.updatedAt)}</dd>
              {doc.trashed && <><dt>Deleted</dt><dd>{formatDate(doc.deletedAt)} by {doc.deletedByName}</dd>
                <dt>Removed on</dt><dd>{formatDate(doc.purgeAt)}</dd></>}
            </dl>
            <div className="actions">
              {doc.permissions.includes('restore') && <button className="primary" disabled={action.busy}
                onClick={() => act(() => api('POST', `/documents/${id}/restore`))}>Restore</button>}
              {doc.permissions.includes('delete') && <ConfirmButton label="Move to trash" confirm="Confirm delete"
                disabled={action.busy} onConfirm={() => void action.run(() => api('DELETE', `/documents/${id}`))
                  .then((ok) => ok ? onClose() : refresh())} />}
              {doc.permissions.includes('purge') && <ConfirmButton label="Delete forever" confirm="Cannot be undone. Confirm"
                disabled={action.busy} onConfirm={() => void action.run(() => api('DELETE', `/documents/${id}/permanent`))
                  .then((ok) => ok ? onClose() : refresh())} />}
            </div>

            <h3>Versions</h3>
            {doc.permissions.includes('upload_version') && (
              <UploadButton label="Upload new version" accept={`.${doc.type}`} onUpload={async (form) => {
                await api('POST', `/documents/${id}/versions`, form);
                await refresh();
              }} />
            )}
            <ul className="rows">
              {doc.versions.map((v, index) => (
                <li key={v.n}>
                  <div>
                    <b>Version {v.n}</b> {index === 0 && <span className="badge green">Current</span>}
                    <small className="block">{v.uploadedByName} · {formatDate(v.uploadedAt)} · {formatSize(v.size)} · {v.originalName}</small>
                  </div>
                  <button disabled={action.busy}
                    onClick={() => void action.run(() => download(`/documents/${id}/versions/${v.n}/content`))}>Download</button>
                </li>
              ))}
            </ul>

            {doc.permissions.includes('share') && doc.grants && (
              <Sharing id={id} user={user} ownerName={doc.ownerName} grants={doc.grants} onChange={refresh} />
            )}
            {doc.permissions.includes('manage_links') && <Links id={id} />}
          </>
        ))}
      </aside>
    </div>
  );
}

function Sharing({ id, user, ownerName, grants, onChange }: {
  id: string; user: UserDto; ownerName: string; grants: GrantDto[]; onChange: () => Promise<void>;
}) {
  const directory = useLoad(() => api<DirectoryDto>('GET', '/directory'), id);
  const action = useAction();
  const [principal, setPrincipal] = useState('');
  const [level, setLevel] = useState<GrantLevel>('view');
  const [type, principalId] = principal.split(':');
  const target = directory.data?.users.find((u) => u.id === principalId);
  // Mirrors the server rule so the choice is not offered; the server enforces it regardless.
  const editAllowed = user.role === 'admin' && target?.role !== 'viewer';
  const chosen = editAllowed ? level : 'view';

  return (
    <>
      <h3>Sharing</h3>
      <ErrorNote onRetry={directory.reload}>{directory.error}</ErrorNote>
      <form className="inline" onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          await api('PUT', `/documents/${id}/grants`, { principalType: type, principalId, level: chosen });
          setPrincipal('');
          await onChange();
        });
      }}>
        <select aria-label="Share with" value={principal} onChange={(e) => setPrincipal(e.target.value)} required>
          <option value="">Choose a person or group…</option>
          <optgroup label="People">
            {directory.data?.users.filter((u) => u.displayName !== ownerName).map((u) =>
              <option key={u.id} value={`user:${u.id}`}>{u.displayName} ({u.role})</option>)}
          </optgroup>
          <optgroup label="Groups">
            {directory.data?.groups.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}
          </optgroup>
        </select>
        <select aria-label="Access level" value={chosen} onChange={(e) => setLevel(e.target.value as GrantLevel)}>
          <option value="view">Can view</option>
          <option value="edit" disabled={!editAllowed}>Can edit</option>
        </select>
        <button className="primary" disabled={action.busy || !principal}>Share</button>
      </form>
      {!editAllowed && <small className="muted">{target?.role === 'viewer'
        ? 'Viewers can only be given view access.' : user.role !== 'admin' ? 'Editors can share with view access only.' : ''}</small>}
      <ErrorNote>{action.error}</ErrorNote>
      {grants.length === 0 ? <p className="muted">Not shared with anyone yet.</p> : (
        <ul className="rows">
          {grants.map((g) => (
            <li key={`${g.principalType}:${g.principalId}`}>
              <div><b>{g.name}</b> {g.principalType === 'group' && <span className="badge">Group</span>}
                <small className="block">Can {g.level}</small></div>
              <button disabled={action.busy} onClick={() => void action.run(async () => {
                await api('DELETE', `/documents/${id}/grants/${g.principalType}/${g.principalId}`);
                await onChange();
              })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const DURATIONS = [[1, '1 minute'], [15, '15 minutes'], [60, '1 hour'], [1440, '24 hours'], [10080, '7 days']] as const;

function Links({ id }: { id: string }) {
  const links = useLoad(() => api<LinkDto[]>('GET', `/documents/${id}/links`), id);
  const action = useAction();
  const [minutes, setMinutes] = useState(15);
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  return (
    <>
      <h3>Temporary view-only links</h3>
      <p className="muted">Anyone with the link can view the current version without an account until it expires.
        Viewing cannot fully prevent copying: a recipient can still save or photograph what they see.</p>
      <form className="inline" onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          const link = await api<CreatedLinkDto>('POST', `/documents/${id}/links`, { minutes });
          setCreated({ id: link.id, url: `${location.origin}${link.path}` });
          setCopied(false);
          await links.reload();
        });
      }}>
        <select aria-label="Link lifetime" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
          {DURATIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button className="primary" disabled={action.busy}>Create link</button>
      </form>
      {created && (
        <div className="note success">
          <span>Copy this link now. For safety it cannot be shown again.</span>
          <input readOnly aria-label="New link" value={created.url} onFocus={(e) => e.target.select()} />
          <button onClick={() => navigator.clipboard.writeText(created.url).then(() => setCopied(true),
            () => action.setError('Copy failed. Select the link and copy it manually.'))}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      )}
      <ErrorNote>{action.error}</ErrorNote>
      <ErrorNote onRetry={links.reload}>{links.error}</ErrorNote>
      {!links.data && links.loading && <Loading />}
      {links.data?.length === 0 && <p className="muted">No active links.</p>}
      {links.data && links.data.length > 0 && (
        <ul className="rows">
          {links.data.map((l) => (
            <li key={l.id}>
              <div><b>Expires {formatDate(l.expiresAt)}</b> {l.suspended && <span className="badge red">Suspended</span>}
                <small className="block">Version {l.versionN} · created by {l.createdByName} on {formatDate(l.createdAt)}</small></div>
              <button className="danger" disabled={action.busy} onClick={() => void action.run(async () => {
                await api('DELETE', `/documents/${id}/links/${l.id}`);
                if (created?.id === l.id) setCreated(null);
                await links.reload();
              })}>End now</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
