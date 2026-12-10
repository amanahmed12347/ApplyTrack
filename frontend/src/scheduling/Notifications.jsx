import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { detailPath } from '../applications/api.js'
import { ApplicationError, ConfirmDialog, Control, Pagination } from '../applications/components.jsx'
import { ZoneField } from './Editor.jsx'
import { followUpPath } from '../records/Notes.jsx'
import {
  eventKinds, eventPath, inboxPath, parseOffsets, preferencesPath, scheduleTime,
  useDisplayZone, useScheduleQuery, useScheduleWrite,
} from './api.js'

const notificationPoll = { refetchInterval: 30000, refetchIntervalInBackground: false }
function Target({ item, close }) {
  if (item.followUpId) return <Link className="text-link" onClick={close} to={followUpPath(item.followUpId)}>Open follow-up</Link>
  if (item.eventId) return <Link className="text-link" onClick={close} to={eventPath(item.eventId)}>Open activity</Link>
  if (item.application) return <Link className="text-link" onClick={close} to={detailPath(item.application.id)}>Open application</Link>
  return <Link className="text-link" onClick={close} to="/workspace/upcoming">Open agenda</Link>
}

export function NotificationBell({ zone }) {
  const query = useScheduleQuery('/notifications?limit=5', notificationPoll)
  const bell = useRef(null)
  const count = query.data?.meta.unreadCount ?? 0
  const close = () => { if (bell.current) bell.current.open = false }
  return <details className="notification-bell" ref={bell}>
    <summary aria-label={'Notifications, ' + count + ' unread'}>
      <span aria-hidden="true" className="bell-icon" />
      {count > 0 && <span className="bell-count">{count}</span>}
    </summary>
    <div className="bell-panel">
      <h2>Notifications</h2>
      {query.isPending && <p role="status" className="muted">Loading notifications…</p>}
      <ApplicationError error={query.error} retry={query.refetch} />
      {query.data?.data.length === 0 && <p className="muted">No notifications yet.</p>}
      <ul className="notification-preview">
        {query.data?.data.map(item => <li key={item.id}>
          <strong>{item.title}</strong>
          <p className="muted">{scheduleTime(item.scheduledFor, zone)}{item.obsoleteAt && ' · Previous schedule'}</p>
          <Target item={item} close={close} />
        </li>)}
      </ul>
      <Link className="button secondary" to={inboxPath} onClick={close}>View all notifications</Link>
    </div>
  </details>
}

export function Notifications() {
  const [unread, setUnread] = useState(false)
  const [page, setPage] = useState(1)
  const [remove, setRemove] = useState(null)
  const query = useScheduleQuery('/notifications?unread=' + unread + '&page=' + page, notificationPoll)
  const zone = useDisplayZone()
  const mutation = useScheduleWrite(() => {
    setRemove(null)
    if (page > 1 && query.data?.data.length <= 1) setPage(page - 1)
  })
  const count = query.data?.meta.unreadCount ?? 0
  return <>
    <div className="page-heading"><div><h1>Notifications</h1><p className="muted">{count} unread · In-app reminders</p></div>
      <Link className="button secondary" to={inboxPath + '/preferences'}>Preferences</Link></div>
    <div className="action-row inbox-controls">
      <div className="view-toggle" aria-label="Notification view">
        <button type="button" aria-pressed={!unread} onClick={() => { setUnread(false); setPage(1) }}>All</button>
        <button type="button" aria-pressed={unread} onClick={() => { setUnread(true); setPage(1) }}>Unread</button>
      </div>
      <button className="button secondary" disabled={!count || mutation.isPending} onClick={() => mutation.mutate({
        path: '/notifications/read-all', method: 'POST', data: { throughSequence: query.data.meta.throughSequence },
      })}>Mark all as read</button>
    </div>
    <ApplicationError error={remove ? null : mutation.error} />
    {query.isPending && <p role="status" className="muted">Loading notifications…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <div className="panel empty-state">
      <h2>{unread ? 'You’re caught up' : 'No notifications yet'}</h2>
      <p className="muted">Due reminders appear in this inbox while the reminder worker is running.</p>
    </div>}
    {query.data?.data.length > 0 && <ul className="panel app-list notification-list">
      {query.data.data.map(item => <li className="agenda-row" key={item.id}>
        <div>
          <h2>{item.title}</h2>
          <p className="muted">{eventKinds[item.kind]}{item.application && ' · ' + item.application.company + ' · ' + item.application.title}</p>
          <p className="muted">Reminder time · {scheduleTime(item.scheduledFor, zone)}</p>
          <div className="schedule-facts">
            <span className="status-label">{item.readAt ? 'Read' : 'Unread'}</span>
            {item.obsoleteAt && <span className="status-label">Previous schedule</span>}
            {item.late && <span className="status-label">Delivered late</span>}
          </div>
        </div>
        <div className="action-row">
          <Target item={item} />
          <button className="button secondary" disabled={mutation.isPending} onClick={() => mutation.mutate({
            method: 'PATCH', path: '/notifications/' + item.id + '/read', version: item.version, data: { read: !item.readAt },
          })}>{item.readAt ? 'Mark unread' : 'Mark read'}</button>
          <button className="button secondary" disabled={mutation.isPending} onClick={() => {
            mutation.reset()
            setRemove(item)
          }}>Delete</button>
        </div>
      </li>)}
    </ul>}
    <Pagination meta={query.data?.meta} onPage={setPage} />
    {remove && <ConfirmDialog title="Delete notification?" action="Delete notification" pending={mutation.isPending}
      error={mutation.error} onCancel={() => setRemove(null)} onConfirm={() => mutation.mutate({
        method: 'DELETE', path: '/notifications/' + remove.id, version: remove.version,
      })}>The associated activity and reminder history stay in your account.</ConfirmDialog>}
  </>
}

function PreferenceForm({ initial }) {
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState(initial.version)
  const mutation = useScheduleWrite(result => {
    setNotice('Notification preferences saved.')
    setVersion(result.data.version)
  })
  return <form className="panel detail-panel preference-form" onSubmit={event => {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    setNotice('')
    mutation.mutate({
      method: 'PATCH', path: preferencesPath, version, data: {
        inApp: values.has('inApp'), eventOffsetsMinutes: parseOffsets(values.get('eventOffsetsMinutes')),
        timeZone: values.get('timeZone').trim(),
      },
    })
  }}>
    <ApplicationError error={mutation.error} />
    {notice && <p className="notice success" role="status">{notice}</p>}
    <label className="checkbox-label"><input type="checkbox" name="inApp" defaultChecked={initial.inApp} />Enable in-app notifications</label>
    <p className="muted">Turning notifications off cancels pending reminders. Turning them back on applies to new schedules.</p>
    <Control label="Default reminder offsets in minutes" name="eventOffsetsMinutes" defaultValue={initial.eventOffsetsMinutes.join(', ')}
      hint="Use up to five values separated by commas. Leave blank for no default reminders." error={mutation.error} />
    <ZoneField defaultValue={initial.timeZone} error={mutation.error} />
    <div><button className="button primary" disabled={mutation.isPending}>{mutation.isPending ? 'Saving…' : 'Save preferences'}</button></div>
  </form>
}

export function NotificationPreferences() {
  const query = useScheduleQuery(preferencesPath)
  return <>
    <Link className="text-link back-link" to={inboxPath}>← Notifications</Link>
    <div className="page-heading"><div><h1>Notification preferences</h1>
      <p className="muted">Choose when reminders are created and how times appear in your workspace.</p></div></div>
    {query.isPending && <p role="status" className="muted">Loading preferences…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data && <PreferenceForm initial={query.data.data} />}
  </>
}
