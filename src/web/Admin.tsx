import { useState } from 'react';
import type { GroupDto, Role, UserDto } from '../shared/types.ts';
import { api } from './api.ts';
import { Empty, ErrorNote, Loading, useAction, useLoad } from './ui.tsx';

export function Admin({ user }: { user: UserDto }) {
  const users = useLoad(() => api<UserDto[]>('GET', '/admin/users'), 'users');
  const groups = useLoad(() => api<GroupDto[]>('GET', '/admin/groups'), 'groups');
  const action = useAction();
  const [name, setName] = useState('');
  const act = (work: () => Promise<unknown>) =>
    void action.run(work).then(() => Promise.all([users.reload(), groups.reload()]));

  return (
    <section>
      <div className="head"><div><h1>Administration</h1>
        <p className="muted">Changes apply on the person's very next action.</p></div></div>
      <ErrorNote>{action.error}</ErrorNote>

      <h2>Users</h2>
      <ErrorNote onRetry={users.reload}>{users.error}</ErrorNote>
      {!users.data && users.loading && <Loading />}
      {users.data && (
        <ul className="rows card">
          {users.data.map((u) => (
            <li key={u.id}>
              <div><b>{u.displayName}</b><small className="block">@{u.username}</small></div>
              <select aria-label={`Role of ${u.displayName}`} value={u.role} disabled={action.busy || u.id === user.id}
                title={u.id === user.id ? 'You cannot change your own role' : undefined}
                onChange={(e) => act(() => api('PATCH', `/admin/users/${u.id}/role`, { role: e.target.value as Role }))}>
                <option value="admin">Admin</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
              </select>
            </li>
          ))}
        </ul>
      )}

      <h2>Groups</h2>
      <form className="inline" onSubmit={(e) => {
        e.preventDefault();
        act(async () => { await api('POST', '/admin/groups', { name }); setName(''); });
      }}>
        <input aria-label="New group name" placeholder="New group name" required maxLength={60}
          value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={action.busy || !name.trim()}>Create group</button>
      </form>
      <ErrorNote onRetry={groups.reload}>{groups.error}</ErrorNote>
      {!groups.data && groups.loading && <Loading />}
      {groups.data?.length === 0 && <Empty title="No groups yet" hint="Create a group to share with several people at once." />}
      {groups.data?.map((g) => (
        <div className="card" key={g.id}>
          <h3>{g.name}</h3>
          <div className="chips">
            {g.members.length === 0 && <span className="muted">No members.</span>}
            {g.members.map((m) => (
              <span className="chip" key={m.id}>{m.displayName}
                <button aria-label={`Remove ${m.displayName} from ${g.name}`} disabled={action.busy}
                  onClick={() => act(() => api('DELETE', `/admin/groups/${g.id}/members/${m.id}`))}>×</button>
              </span>
            ))}
          </div>
          <select aria-label={`Add member to ${g.name}`} value="" disabled={action.busy}
            onChange={(e) => act(() => api('PUT', `/admin/groups/${g.id}/members/${e.target.value}`))}>
            <option value="">Add a member…</option>
            {users.data?.filter((u) => !g.members.some((m) => m.id === u.id)).map((u) =>
              <option key={u.id} value={u.id}>{u.displayName}</option>)}
          </select>
        </div>
      ))}
    </section>
  );
}
