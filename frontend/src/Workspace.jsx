import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Navigate, NavLink, Outlet, useLocation, useOutletContext } from 'react-router'
import { errorCode, read, setSession, useSession, write } from './api.js'
import { Brand, Failure, Field, formValues, passwordHint } from './ui.jsx'
import { ExtensionConnection } from './ExtensionConnection.jsx'
import { NotificationBell } from './scheduling/Notifications.jsx'

export function Workspace() {
  const location = useLocation()
  const session = useSession()
  const client = useQueryClient()
  const logout = useMutation({
    mutationFn: () => write('POST', '/auth/logout'),
    onSuccess: () => setSession(client, null),
  })
  if (session.isPending) return <main className="center-state"><p role="status">Checking your session…</p></main>
  if (session.isError) return <main className="center-state">
    <Failure error={session.error} /><button className="button secondary" onClick={() => session.refetch()}>Try again</button>
  </main>
  if (!session.data) return <Navigate to="/login" replace state={{ returnTo: location.pathname }} />
  const { user } = session.data
  return <div className="workspace">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <Brand />
      <nav aria-label="Workspace" className="workspace-nav">
        <NavLink to="/workspace" end><span aria-hidden="true">▦</span> Dashboard</NavLink>
        <NavLink to="/workspace/applications"><span aria-hidden="true">▤</span> Applications</NavLink>
        <NavLink to="/workspace/upcoming"><span aria-hidden="true">▣</span> Upcoming</NavLink>
        <NavLink to="/workspace/calendar"><span aria-hidden="true">▦</span> Calendar</NavLink>
        <NavLink to="/workspace/resumes"><span aria-hidden="true">▧</span> Resumes</NavLink>
        <NavLink to="/workspace/notifications"><span aria-hidden="true">◇</span> Notifications</NavLink>
        <NavLink to="/workspace/security"><span aria-hidden="true">◇</span> Account security</NavLink>
      </nav>
    </aside>
    <div className="workspace-body">
      <header className="workspace-header">
        <div className="account-label"><span className="avatar" aria-hidden="true">{Array.from(user.displayName)[0].toUpperCase()}</span><span>{user.displayName}</span></div>
        <NotificationBell key={user.id} zone={user.settings.timeZone} />
        <button className="button secondary" onClick={() => logout.mutate()} disabled={logout.isPending}>
          {logout.isPending ? 'Signing out…' : 'Sign out'}
        </button>
      </header>
      <main id="main-content" className="workspace-content" tabIndex={-1}>
        <Failure error={logout.error} />
        <Outlet key={user.id} context={session.data} />
      </main>
    </div>
  </div>
}

const dateLabel = value => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const browserLabel = userAgent => {
  if (/Edg/i.test(userAgent)) return 'Microsoft Edge'
  if (/Firefox/i.test(userAgent)) return 'Firefox'
  if (/Chrome/i.test(userAgent)) return 'Chrome'
  if (/Safari/i.test(userAgent)) return 'Safari'
  return 'Browser session'
}

export function Security() {
  const { user } = useOutletContext()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const key = ['sessions', user.id, page]
  const sessions = useQuery({ queryKey: key, queryFn: ({ signal }) => read('/auth/sessions?page=' + page, signal) })
  const change = useMutation({
    mutationFn: ({ values }) => write('POST', '/auth/change-password', values),
    onSuccess: async (result, { form }) => {
      form.reset()
      setPage(1)
      await setSession(client, result.data)
      await client.invalidateQueries({ queryKey: ['sessions'] })
    },
    onError: endIfExpired,
  })
  const revoke = useMutation({
    mutationFn: item => write('DELETE', '/auth/sessions/' + item.id),
    onSuccess: async (_, item) => {
      if (item.current) await setSession(client, null)
      else {
        if (page > 1 && sessions.data?.data.length === 1) setPage(page - 1)
        await client.invalidateQueries({ queryKey: ['sessions', user.id] })
      }
    },
    onError: endIfExpired,
  })
  function endIfExpired(error) {
    if (errorCode(error) === 'SIGN_IN_REQUIRED') return setSession(client, null)
  }
  if (errorCode(sessions.error) === 'SIGN_IN_REQUIRED') {
    return <div><p role="alert">Your session has ended.</p><button className="button primary" onClick={() => setSession(client, null)}>Sign in again</button></div>
  }

  return <>
    <h1>Account security</h1>
    <p className="muted intro">Change your password and manage where you’re signed in.</p>
    <section className="panel security-panel" aria-labelledby="password-title">
      <h2 id="password-title">Change password</h2>
      <p className="muted">Changing your password signs out your other sessions.</p>
      <form onSubmit={event => change.mutate({ form: event.currentTarget, values: formValues(event) })}>
        <Failure error={change.error} />
        {change.isSuccess && <p role="status" className="notice success">Password changed. Other sessions were signed out.</p>}
        <Field label="Current password" name="currentPassword" type="password" autoComplete="current-password" error={change.error} />
        <Field label="New password" name="newPassword" type="password" autoComplete="new-password" hint={passwordHint} error={change.error} />
        <button className="button primary" disabled={change.isPending || revoke.isPending}>{change.isPending ? 'Saving…' : 'Update password'}</button>
      </form>
    </section>
    <ExtensionConnection disabled={change.isPending || revoke.isPending}
      onCreated={() => client.invalidateQueries({ queryKey: ['sessions', user.id] })} />
    <section className="panel security-panel" aria-labelledby="sessions-title">
      <h2 id="sessions-title">Active sessions</h2>
      <p className="muted">Sign out any session you no longer use.</p>
      <Failure error={revoke.error} />
      <Failure error={sessions.error} />
      {sessions.isError && <button className="button secondary" onClick={() => sessions.refetch()}>Reload sessions</button>}
      {sessions.isPending && <p role="status" className="muted">Loading sessions…</p>}
      {sessions.data && <ul className="session-list">
        {sessions.data.data.map(item => <li key={item.id} className="session">
          <div className="session-info">
            <strong>{item.kind === 'extension' ? 'ApplyTrack Chrome extension' : browserLabel(item.userAgent)}</strong>{item.current && <span className="current-tag">This session</span>}
            <small>Signed in {dateLabel(item.createdAt)} · Expires {dateLabel(item.expiresAt)}</small>
          </div>
          <button className="button secondary" disabled={revoke.isPending || change.isPending}
            onClick={() => revoke.mutate(item)}>{revoke.isPending && revoke.variables.id === item.id ? 'Signing out…' : item.current ? 'Sign out this session' : 'Revoke session'}</button>
        </li>)}
      </ul>}
      {sessions.data && (page > 1 || sessions.data.meta.totalPages > 1) && <div className="pagination">
        <button className="button secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page}</span>
        <button className="button secondary" disabled={page >= sessions.data.meta.totalPages} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </section>
  </>
}
