import { useEffect, useState } from 'react';
import type { DocumentDto, DocumentListDto, UserDto } from '../shared/types.ts';
import { api, download } from './api.ts';
import { DocumentPanel } from './DocumentPanel.tsx';
import { ConfirmButton, Empty, ErrorNote, formatDate, formatSize, Loading, UploadButton, useAction, useLoad } from './ui.tsx';

export type Query = { q: string; type: string; page: number; doc: string };
type Props = { user: UserDto; view: 'documents' | 'trash'; query: Query; setQuery: (next: Partial<Query>) => void };

export function Documents({ user, view, query, setQuery }: Props) {
  const [search, setSearch] = useState(query.q);
  useEffect(() => setSearch(query.q), [query.q]);
  useEffect(() => {
    if (search === query.q) return;
    const timer = setTimeout(() => setQuery({ q: search, page: 1 }), 250);
    return () => clearTimeout(timer);
  }, [search, query.q, setQuery]);

  const params = new URLSearchParams({ view, q: query.q, page: String(query.page) });
  if (query.type) params.set('type', query.type);
  const { data, error, loading, reload } = useLoad(
    () => api<DocumentListDto>('GET', `/documents?${params}`), `${params}|${user.role}`);
  const action = useAction();
  const act = (work: () => Promise<unknown>) => void action.run(async () => { await work(); }).then(reload);
  const filtered = Boolean(query.q || query.type);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const actions = (d: DocumentDto) => {
    if (d.trashed && d.tombstone) return <small>No actions available</small>;
    const can = (a: (typeof d.permissions)[number]) => d.permissions.includes(a);
    return (
      <div className="actions">
        <button onClick={() => setQuery({ doc: d.id })}>Details</button>
        {can('view') && <button disabled={action.busy} onClick={() => act(() => download(`/documents/${d.id}/content`))}>Download</button>}
        {can('share') && <button onClick={() => setQuery({ doc: d.id })}>Share</button>}
        {can('restore') && <button disabled={action.busy} onClick={() => act(() => api('POST', `/documents/${d.id}/restore`))}>Restore</button>}
        {can('delete') && <ConfirmButton label="Delete" confirm="Move to trash?" disabled={action.busy}
          onConfirm={() => act(() => api('DELETE', `/documents/${d.id}`))} />}
        {can('purge') && <ConfirmButton label="Delete forever" confirm="Cannot be undone. Confirm" disabled={action.busy}
          onConfirm={() => act(() => api('DELETE', `/documents/${d.id}/permanent`))} />}
      </div>
    );
  };

  return (
    <section>
      <div className="head">
        <div>
          <h1>{view === 'trash' ? 'Trash' : 'Documents'}</h1>
          <p className="muted">{view === 'trash'
            ? 'Deleted documents you manage. They are removed permanently after 7 days.'
            : 'Everything you own or that has been shared with you.'}</p>
        </div>
        {view === 'documents' && user.role !== 'viewer' && (
          <UploadButton label="Upload document" onUpload={async (form) => {
            await api('POST', '/documents', form);
            await reload();
          }} />
        )}
      </div>

      <div className="filters">
        <input type="search" placeholder="Search by filename" aria-label="Search by filename"
          maxLength={200} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="File type" value={query.type} onChange={(e) => setQuery({ type: e.target.value, page: 1 })}>
          <option value="">All types</option>
          <option value="pdf">PDF</option>
          <option value="csv">CSV</option>
          <option value="txt">TXT</option>
        </select>
      </div>

      <ErrorNote onRetry={reload}>{error}</ErrorNote>
      <ErrorNote>{action.error}</ErrorNote>
      {!data && loading && <Loading label="Loading documents…" />}
      {data && data.items.length === 0 && (filtered
        ? <Empty title="No matches" hint="Try a different name or file type." />
        : view === 'trash' ? <Empty title="Trash is empty" />
          : <Empty title="No documents yet" hint={user.role === 'viewer'
            ? 'Documents shared with you will appear here.' : 'Upload your first document to get started.'} />)}

      {data && data.items.length > 0 && (
        <>
          <table className={loading ? 'stale' : ''}>
            <thead><tr><th>Name</th><th>Owner</th><th>Type</th><th>Size</th><th>Updated</th><th>Actions</th></tr></thead>
            <tbody>
              {data.items.map((d) => d.trashed && d.tombstone ? (
                <tr key={d.id} className="trashed">
                  <td data-label="Name"><s>{d.filename}</s> <span className="badge red">In trash</span></td>
                  <td colSpan={4} data-label="Status">Deleted by {d.deletedByName} on {formatDate(d.deletedAt)}</td>
                  <td data-label="Actions">{actions(d)}</td>
                </tr>
              ) : (
                <tr key={d.id}>
                  <td data-label="Name">
                    <button className="link" onClick={() => setQuery({ doc: d.id })}>{d.filename}</button>
                    {d.versionCount > 1 && <span className="badge">v{d.versionCount}</span>}
                    {d.trashed && <small className="block">Deleted by {d.deletedByName} on {formatDate(d.deletedAt)}.
                      Removed on {formatDate(d.purgeAt)}.</small>}
                  </td>
                  <td data-label="Owner">{d.ownerName}</td>
                  <td data-label="Type">{d.type.toUpperCase()}</td>
                  <td data-label="Size">{formatSize(d.size)}</td>
                  <td data-label="Updated">{formatDate(d.updatedAt)}<small className="block">Created {formatDate(d.createdAt)}</small></td>
                  <td data-label="Actions">{actions(d)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="pager">
            <span className="muted">{data.total} document{data.total === 1 ? '' : 's'}</span>
            {pages > 1 && <>
              <button disabled={query.page <= 1} onClick={() => setQuery({ page: query.page - 1 })}>Previous</button>
              <span>Page {query.page} of {pages}</span>
              <button disabled={query.page >= pages} onClick={() => setQuery({ page: query.page + 1 })}>Next</button>
            </>}
          </div>
        </>
      )}

      {query.doc && <DocumentPanel key={query.doc} id={query.doc} user={user}
        onChange={reload} onClose={() => { setQuery({ doc: '' }); void reload(); }} />}
    </section>
  );
}
