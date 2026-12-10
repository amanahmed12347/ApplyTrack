import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { detailPath } from '../applications/api.js'
import { ApplicationError, Pagination } from '../applications/components.jsx'
import { ScheduleEditor } from './Editor.jsx'
import { eventKinds, eventPath, eventStates, preferencesPath, scheduleTime, useDisplayZone, useScheduleQuery } from './api.js'

function EventCard({ event, archived, edit, full = false }) {
  const zone = useDisplayZone()
  return <article className="scheduled-event">
    <div className="page-heading compact-heading">
      <div><p className="muted">{eventKinds[event.kind]}{event.round && ' · Round ' + event.round}</p>
        <h3>{full ? event.label : <Link className="text-link" to={eventPath(event.id)}>{event.label}</Link>}</h3></div>
      <span className={'status-label event-' + event.status}>{eventStates[event.status]}</span>
    </div>
    <p>{scheduleTime(event.startsAt, zone)}{event.endsAt && ' – ' + scheduleTime(event.endsAt, zone)}</p>
    {event.timeZone !== zone && <p className="muted schedule-note">Scheduled in {event.timeZone}</p>}
    <div className="schedule-facts">
      {event.channel && <span>{({ video: 'Video', phone: 'Phone', in_person: 'In person', other: 'Other' })[event.channel]}</span>}
      {event.location && <span>{event.location}</span>}
      {event.meetingUrl && <a className="text-link" href={event.meetingUrl} target="_blank" rel="noopener noreferrer">Open meeting link ↗</a>}
    </div>
    {event.instructions && <p className="schedule-text"><strong>Instructions</strong>{event.instructions}</p>}
    {event.notes && <p className="schedule-text"><strong>Notes</strong>{event.notes}</p>}
    {event.outcome && <p className="schedule-text"><strong>Outcome</strong>{event.outcome}</p>}
    {event.status === 'scheduled' && !archived && <div className="action-row">
      <button className="button secondary" onClick={() => edit('reschedule', event)}>Reschedule</button>
      <button className="button secondary" onClick={() => edit('complete', event)}>Complete or no-show</button>
      <button className="button secondary" onClick={() => edit('cancel', event)}>Cancel activity</button>
    </div>}
    <div className="action-row">
      <button className="button secondary" onClick={() => edit('edit', event)}>Edit activity</button>
      <button className="button secondary" onClick={() => edit('outcome', event)}>Record outcome</button>
    </div>
  </article>
}

function Notice({ message }) {
  return message && <p className="notice success" role="status">{message}</p>
}

export function ApplicationEvents({ job }) {
  const [page, setPage] = useState(1)
  const [editor, setEditor] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/applications/' + job.id + '/interviews?page=' + page)
  const prefs = useScheduleQuery(preferencesPath)
  const archived = Boolean(job.archivedAt)
  const edit = (mode, event) => { setEditor({ mode, event }); setNotice('') }
  const open = (mode, kind) => { setEditor({ mode, kind, applicationId: job.id }); setNotice('') }
  return <section className="panel detail-panel event-section" aria-labelledby="interviews-title">
    <div className="page-heading compact-heading">
      <div><h2 id="interviews-title">Interviews and assessments</h2>
        {archived && <p className="muted">Restore this application to schedule new activities.</p>}</div>
    </div>
    {!archived && <div className="action-row">
      <button className="button primary" disabled={!prefs.data} onClick={() => open('create', 'interview')}>Schedule interview</button>
      <button className="button secondary" disabled={!prefs.data} onClick={() => open('create', 'assessment')}>Schedule assessment</button>
      <button className="button secondary" onClick={() => open('reminder', 'custom')}>Add application reminder</button>
      <button className="button secondary" onClick={() => open('reminder', 'follow_up')}>Add follow-up reminder</button>
    </div>}
    {!archived && <ApplicationError error={prefs.error} retry={prefs.refetch} />}
    <Notice message={notice} />
    {query.isPending && <p role="status" className="muted">Loading activities…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted schedule-note">No interviews or assessments yet.</p>}
    {query.data?.data.map(event => <EventCard key={event.id} event={event} archived={archived} edit={edit} />)}
    <Pagination meta={query.data?.meta} onPage={setPage} />
    {editor && <ScheduleEditor editor={editor} defaultOffsets={prefs.data?.data.eventOffsetsMinutes}
      close={() => setEditor(null)} done={() => setNotice('Activity or reminder saved.')} />}
  </section>
}

export function EventDetails() {
  const { id } = useParams()
  const [editor, setEditor] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/interviews/' + id)
  if (query.isPending) return <p role="status" className="muted">Loading activity…</p>
  if (!query.data) return <ApplicationError error={query.error} retry={query.refetch} />
  const event = query.data.data
  return <>
    <Link className="text-link back-link" to={detailPath(event.applicationId)}>← {event.application.company} · {event.application.title}</Link>
    <div className="page-heading"><h1>Activity details</h1></div>
    <Notice message={notice} />
    <section className="panel detail-panel">
      <EventCard event={event} archived={event.application.archived} full edit={(mode, selected) => {
        setNotice('')
        setEditor({ mode, event: selected })
      }} />
    </section>
    {editor && <ScheduleEditor editor={editor} close={() => setEditor(null)} done={() => setNotice('Activity saved.')} />}
  </>
}
