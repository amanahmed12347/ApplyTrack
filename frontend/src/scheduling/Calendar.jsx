import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { applicationsPath, detailPath, useApplicationQuery } from '../applications/api.js'
import { ApplicationError, Control, dateOnly, Pagination } from '../applications/components.jsx'
import { EditorDialog, ScheduleEditor } from './Editor.jsx'
import { eventKinds, eventPath, localInput, preferencesPath, scheduleTime, useDisplayZone, useScheduleQuery } from './api.js'
import { followUpPath } from '../records/Notes.jsx'

const utc = (date, offset = 0) => {
  const [year, month] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 + offset, 1, 12))
}
const iso = date => date.toISOString().slice(0, 10)
const monthEnd = date => new Date(utc(date, 1).getTime() - 86400000)
const longDate = date => new Intl.DateTimeFormat(undefined,
  { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'))
const monthLabel = date => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(utc(date))
const labels = { interview: 'Interviews', assessment: 'Assessments', follow_up: 'Follow-ups', reminder: 'Reminders' }

function SchedulePicker({ close, choose }) {
  const busy = useRef(false)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const q = new URLSearchParams({ search, page, limit: 8 })
  const query = useApplicationQuery(['calendar-applications', search, page], '?' + q)
  return <EditorDialog title="Choose an application" busy={busy} onClose={close}>
    <form onSubmit={event => {
      event.preventDefault()
      setPage(1)
      setSearch(new FormData(event.currentTarget).get('search').trim())
    }}>
      <Control label="Search applications" name="search" maxLength={100} />
      <button className="button secondary">Search</button>
    </form>
    {query.isPending && <p role="status" className="muted">Loading applications…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted">No matching active applications. <Link className="text-link" to={applicationsPath}>Open applications</Link></p>}
    <ul className="dashboard-list">{query.data?.data.map(job => <li key={job.id}>
      <div><strong>{job.title}</strong><p className="muted">{job.company}</p></div>
      <button className="button secondary" onClick={() => choose(job)}>Select application</button>
    </li>)}</ul>
    <Pagination meta={query.data?.meta} onPage={setPage} />
    <button className="button secondary" onClick={close}>Close</button>
  </EditorDialog>
}

function target(item) {
  if (item.followUpTask) return followUpPath(item.id)
  if (item.type === 'event') return eventPath(item.id)
  if (item.sourceId) return item.sourceType === 'note' ? followUpPath(item.sourceId) : eventPath(item.sourceId)
  return item.application ? detailPath(item.application.id) : '/workspace/upcoming'
}

export function Calendar() {
  const zone = useDisplayZone()
  const today = localInput(new Date(), zone).slice(0, 10)
  const [selected, select] = useState(today)
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState(null)
  const [notice, setNotice] = useState('')
  const from = iso(utc(selected))
  const to = iso(monthEnd(selected))
  const month = useScheduleQuery('/activities/calendar?from=' + from + '&to=' + to + '&limit=1', { refetchInterval: 30000 })
  const day = useScheduleQuery('/activities/calendar?from=' + selected + '&to=' + selected + '&page=' + page, { refetchInterval: 30000 })
  const preferences = useScheduleQuery(preferencesPath)
  const totals = {}
  for (const item of month.data?.meta.days ?? []) (totals[item.date] ??= []).push(item)
  const weekday = utc(selected).getUTCDay()
  const length = monthEnd(selected).getUTCDate()
  function change(value) {
    select(value)
    setPage(1)
    setNotice('')
  }

  return <>
    <div className="page-heading">
      <div><h1>Calendar</h1><p className="muted">Scheduled activities · {zone}</p></div>
      <div className="action-row"><Link className="button secondary" to="/workspace/upcoming">Agenda view</Link>
        <button className="button primary" disabled={!preferences.data} onClick={() => setEditor({ choose: true })}>Schedule activity</button></div>
    </div>
    <ApplicationError error={preferences.error} retry={preferences.refetch} />
    {notice && <p className="notice success" role="status">{notice}</p>}
    <section className="panel calendar-panel" aria-label="Calendar month">
      <div className="page-heading compact-heading">
        <h2>{monthLabel(selected)}</h2>
        <div className="action-row">
          <button className="button secondary" onClick={() => change(iso(utc(selected, -1)))} aria-label="Previous month">←</button>
          <button className="button secondary" onClick={() => change(today)}>Today</button>
          <button className="button secondary" onClick={() => change(iso(utc(selected, 1)))} aria-label="Next month">→</button>
        </div>
      </div>
      {month.isPending && <p role="status" className="muted">Loading calendar…</p>}
      <ApplicationError error={month.error} retry={month.refetch} />
      <div className="calendar-grid" role="group" aria-label={monthLabel(selected)}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <span key={day} className="calendar-weekday">{day}</span>)}
        {Array.from({ length: weekday }, (_, index) => <span key={'empty' + index} aria-hidden="true" />)}
        {Array.from({ length }, (_, index) => {
          const date = from.slice(0, 8) + String(index + 1).padStart(2, '0')
          const items = totals[date] ?? []
          const counts = items.map(item => labels[item.type] + ' ' + item.count)
          return <button className="calendar-day" aria-pressed={date === selected} aria-current={date === today ? 'date' : undefined}
            key={date} aria-label={longDate(date) + (counts.length ? ', ' + counts.join(', ') : '')} onClick={() => change(date)}>
            <span>{index + 1}</span><span className="calendar-dots" aria-hidden="true">
              {items.map(item => <i className={'calendar-' + item.type} key={item.type} />)}
            </span>
          </button>
        })}
      </div>
      <div className="calendar-legend" aria-hidden="true">
        {Object.entries(labels).map(([kind, label]) => <span key={kind}><i className={'calendar-' + kind} />{label}</span>)}
      </div>
    </section>
    <section className="panel detail-panel calendar-day-panel" aria-label="Selected date">
      <h2>{longDate(selected)}</h2>
      {day.isPending && <p className="muted" role="status">Loading activities…</p>}
      <ApplicationError error={day.error} retry={day.refetch} />
      {day.data?.data.length === 0 && <p className="muted">No activities scheduled for this date.</p>}
      <ul className="dashboard-list">{day.data?.data.map(item => <li key={item.id}>
        <div><Link className="text-link" to={target(item)}>{item.label}</Link>
          {item.application && <p><Link className="text-link" to={detailPath(item.application.id)}>
            {item.application.company} · {item.application.title}</Link></p>}</div>
        <div><span className={'status-label calendar-label-' + (item.type === 'event' ? item.kind : item.type)}>{eventKinds[item.kind]}
          {item.type === 'reminder' && !['custom', 'follow_up'].includes(item.kind) ? ' reminder' : item.type === 'reminder' && item.kind === 'follow_up' ? ' reminder' : ''}</span>
          <p className="muted">{scheduleTime(item.at, zone)}</p></div>
      </li>)}</ul>
      <Pagination meta={day.data?.meta} onPage={setPage} />
    </section>
    {editor?.choose && <SchedulePicker close={() => setEditor(null)} choose={job => setEditor({
      mode: 'create', kind: 'interview', applicationId: job.id, initialLocal: selected + 'T09:00',
    })} />}
    {editor && !editor.choose && <ScheduleEditor editor={editor} defaultOffsets={preferences.data?.data.eventOffsetsMinutes}
      close={() => setEditor(null)} done={() => setNotice('Activity scheduled.')} />}
    <p className="muted calendar-note">Open an interview or assessment to reschedule it. Selected date · {dateOnly(selected)}</p>
  </>
}
