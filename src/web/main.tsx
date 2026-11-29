import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { UserDto } from '../shared/types.ts';
import { Admin } from './Admin.tsx';
import { api, ApiError, authEvents } from './api.ts';
import { Documents, type Query } from './Documents.tsx';
import { SharedView } from './SharedView.tsx';
import { ErrorNote, Loading, message, useAction } from './ui.tsx';
import './styles.css';

function Login({ onSignedIn }: { onSignedIn: (user: UserDto) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <main className="centered">
      <form className="card narrow" onSubmit={(e) => {
        e.preventDefault();
        setVisible(false); // never leave the password on screen while signing in
        void run(async () => onSignedIn(await api<UserDto>('POST', '/auth/login', { username, password })));
      }}>
        <h1>Secure Document Workspace</h1>
        <p className="muted">Sign in with a demo account (see the README).</p>
        <label>Username<input autoFocus autoComplete="username" required value={username}
          onChange={(e) => setUsername(e.target.value)} /></label>
        <div className="field">
          <label htmlFor="password">Password</label>
          <div className="password">
            <input id="password" type={visible ? 'text' : 'password'} autoComplete="current-password" required
              autoCapitalize="off" spellCheck={false} value={password}
              onChange={(e) => setPassword(e.target.value)} />
            <button type="button" aria-controls="password" aria-label={visible ? 'Hide password' : 'Show password'}
              onClick={() => setVisible((v) => !v)}>{visible ? 'Hide' : 'Show'}</button>
          </div>
        </div>
        <ErrorNote>{error}</ErrorNote>
        <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}

const readLocation = () => {
  const params = new URLSearchParams(location.search);
  return {
    path: location.pathname,
    query: {
      q: params.get('q') ?? '', type: ['pdf', 'csv', 'txt'].find((t) => t === params.get('type')) ?? '',
      page: Math.max(1, Math.trunc(Number(params.get('page'))) || 1), doc: params.get('doc') ?? '',
    } as Query,
  };
};

function Workspace() {
  // undefined = still checking, null = signed out
  const [user, setUser] = useState<UserDto | null | undefined>(undefined);
  const [failure, setFailure] = useState('');
  const [route, setRoute] = useState(readLocation);

  const refreshUser = useCallback(async () => {
    try {
      const next = await api<UserDto>('GET', '/auth/me');
      setFailure('');
      setUser((old) => (old && old.id === next.id && old.role === next.role ? old : next));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setUser(null);
      else setFailure(message(error));
    }
  }, []);

  useEffect(() => {
    void refreshUser();
    const signedOut = () => setUser(null);
    const onPop = () => setRoute(readLocation());
    authEvents.addEventListener('signed-out', signedOut);
    authEvents.addEventListener('forbidden', refreshUser);
    window.addEventListener('focus', refreshUser);
    window.addEventListener('popstate', onPop);
    return () => {
      authEvents.removeEventListener('signed-out', signedOut);
      authEvents.removeEventListener('forbidden', refreshUser);
      window.removeEventListener('focus', refreshUser);
      window.removeEventListener('popstate', onPop);
    };
  }, [refreshUser]);

  const setQuery = useCallback((next: Partial<Query>) => {
    const merged = { ...readLocation().query, ...next };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) {
      if (value && !(key === 'page' && value === 1)) params.set(key, String(value));
    }
    history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
    setRoute(readLocation());
  }, []);

  const go = (path: string) => {
    history.pushState(null, '', path);
    setRoute(readLocation());
    void refreshUser();
  };

  if (failure && !user) return <main className="centered"><ErrorNote onRetry={refreshUser}>{failure}</ErrorNote></main>;
  if (user === undefined) return <main className="centered"><Loading /></main>;
  if (user === null) return <Login onSignedIn={setUser} />;

  const tabs = [['/', 'Documents'], ['/trash', 'Trash'], ...(user.role === 'admin' ? [['/admin', 'Admin']] : [])] as const;
  const path = tabs.some(([p]) => p === route.path) ? route.path : '/';
  return (
    <>
      <header>
        <strong>Workspace</strong>
        <nav>{tabs.map(([p, label]) => (
          <button key={p} className={p === path ? 'tab active' : 'tab'} onClick={() => go(p!)}>{label}</button>
        ))}</nav>
        <span className="who">{user.displayName} <span className="badge">{user.role}</span></span>
        <button onClick={() => api('POST', '/auth/logout').then(() => { history.pushState(null, '', '/'); setRoute(readLocation()); setUser(null); },
          (e) => setFailure(message(e)))}>Sign out</button>
      </header>
      <main>
        <ErrorNote onRetry={refreshUser}>{failure}</ErrorNote>
        {path === '/admin' ? <Admin user={user} />
          : <Documents key={`${user.id}${path}`} user={user} view={path === '/trash' ? 'trash' : 'documents'}
            query={route.query} setQuery={setQuery} />}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{location.pathname === '/s' ? <SharedView /> : <Workspace />}</StrictMode>,
);
