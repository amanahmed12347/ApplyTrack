import { useState } from 'react'
import { Link } from 'react-router'
import { detailPath } from '../applications/api.js'
import { ApplicationError, Pagination } from '../applications/components.jsx'
import { ScheduleEditor } from './Editor.jsx'
import { followUpPath } from '../records/Notes.jsx'
import { eventKinds, eventPath, eventStates, localInput, scheduleTime, useDisplayZone, useScheduleQuery } from './api.js'

function Kind({ item }) {
  return <span className={'status-label event-' + item.status}>{eventKinds[item.kind]} · {eventStates[item.status]}</span>
}

const event = kind => ['interview', 'assessment'].includes(kind)

function AgendaRow({ item, zone }) {
  return <li className="agenda-row">
    <div>
      {item.followUpTask || event(item.kind)
        ? <Link className="text-link" to={item.followUpTask ? followUpPath(item.id) : eventPath(item.id)}>{item.label}</Link>
        : <strong>{item.label}</strong>}
      {item.application && <p><Link className="text-link" to={detailPath(item.application.id)}>
        {item.application.company} · {item.application.title}
      </Link></p>}
    </div>
    <div><Kind item={item} /><p className="muted">{scheduleTime(item.at, zone)}</p></div>
  </li>
}

function ReminderManagement({ edit }) {
  const [page, setPage] = useState(1)
  const zone = useDisplayZone()
  const query = useScheduleQuery('/reminders?page=' + page)
  return <section className="panel detail-panel" aria-labelledby="manage-reminders">
    <h2 id="manage-reminders">Reminders</h2>
    {query.isPending && <p role="status" className="muted">Loading reminders…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted">No reminders yet.</p>}
    <ul className="agenda-list">
      {query.data?.data.map(row => <li key={row.id} className="agenda-row">
        <div><strong>{row.label}</strong><p className="muted">{scheduleTime(row.dueAt, zone)}</p>
          {row.application && <Link className="text-link" to={detailPath(row.application.id)}>{row.application.company}</Link>}</div>
        <div><Kind item={{ ...row, status: row.state }} />
          <div className="action-row">
            {row.sourceId ? <Link className="text-link" to={row.sourceType === 'note' ? followUpPath(row.sourceId) : eventPath(row.sourceId)}>
              {row.sourceType === 'note' ? 'Open follow-up' : 'Open activity'}
            </Link> : <>
              {!row.application?.archived && <button className="button secondary" onClick={() => edit('editReminder', row)}>Edit reminder</button>}
              {['pending', 'processing', 'failed'].includes(row.state) && <button className="button secondary"
                onClick={() => edit('cancelReminder', row)}>Cancel reminder</button>}
            </>}
          </div>
        </div>
      </li>)}
    </ul>
    <Pagination meta={query.data?.meta} onPage={setPage} />
  </section>
}

export function Upcoming() {
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/activities/upcoming?page=' + page, { refetchInterval: 30000 })
  const zone = useDisplayZone()
  const now = new Date()
  const today = localInput(now, zone).slice(0, 10)
  const groups = { Today: [], Upcoming: [], Overdue: [] }
  for (const item of query.data?.data ?? []) {
    const day = localInput(item.at, zone).slice(0, 10)
    const group = new Date(item.at) < now ? 'Overdue' : day === today ? 'Today' : 'Upcoming'
    groups[group].push(item)
  }
  function open(value) {
    setNotice('')
    setEditor(value)
  }

  return <>
    <div className="page-heading"><div><h1>Upcoming</h1><p className="muted">Your recruitment agenda · {zone}</p></div>
      <div className="action-row"><Link className="button secondary" to="/workspace/calendar">Calendar view</Link>
        <button className="button primary" onClick={() => open({ mode: 'reminder', kind: 'custom' })}>Add reminder</button></div></div>
    {notice && <p role="status" className="notice success">{notice}</p>}
    {query.isPending && <p role="status" className="muted">Loading agenda…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    <div className="agenda-sections">
      {Object.entries(groups).map(([group, items]) => <section className="panel detail-panel" key={group} aria-label={group}>
        <h2>{group}</h2>
        {items.length === 0 ? <p className="muted">No activities {group === 'Today' ? 'today' : group === 'Upcoming' ? 'coming up' : 'overdue'} on this page.</p>
          : <ul className="agenda-list">{items.map(item => <AgendaRow key={item.id} item={item} zone={zone} />)}</ul>}
      </section>)}
    </div>
    <Pagination meta={query.data?.meta} onPage={setPage} />
    <div className="agenda-sections"><ReminderManagement edit={(mode, reminder) => open({ mode, reminder })} /></div>
    {editor && <ScheduleEditor editor={editor} close={() => setEditor(null)} done={() => setNotice('Reminder saved.')} />}
  </>
}
