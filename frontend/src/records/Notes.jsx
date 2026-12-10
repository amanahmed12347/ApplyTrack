import { useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { detailPath } from '../applications/api.js'
import { ApplicationError, ConfirmDialog, Control, Options, Pagination } from '../applications/components.jsx'
import { errorCode } from '../api.js'
import { EditorDialog, ZoneField } from '../scheduling/Editor.jsx'
import { localInput, scheduleTime, useDisplayZone, useScheduleQuery, useScheduleWrite } from '../scheduling/api.js'

const noteTypes = { general: 'General', interview_questions: 'Interview questions', email_reference: 'Email reference' }
const states = { pending: 'Pending', completed: 'Completed', cancelled: 'Cancelled' }
export const followUpPath = id => '/workspace/follow-ups/' + id

function NoteEditor({ applicationId, item, action, followUp, close, done }) {
  const zone = useDisplayZone()
  const busy = useRef(false)
  const form = useRef(null)
  const acknowledgements = useRef({})
  const request = useRef(null)
  const [occurrences, setOccurrences] = useState(null)
  const mutation = useScheduleWrite(() => {
    close()
    done(action === 'complete' ? 'Follow-up completed.' : action === 'cancel' ? 'Follow-up cancelled.' : followUp ? 'Follow-up saved.' : 'Note saved.')
  })
  busy.current = mutation.isPending
  const issue = errorCode(mutation.error)
  const finishing = ['complete', 'cancel'].includes(action)
  const zoneValue = item?.timeZone ?? zone
  const schedule = followUp && !finishing && (!item || item.followUpState === 'pending')
  const info = mutation.error?.response?.data?.error?.details
  const offsets = issue === 'AMBIGUOUS_TIME' ? { earlier: info.earlier, later: info.later } : occurrences
  const heading = finishing ? action === 'complete' ? 'Complete follow-up' : 'Cancel follow-up'
    : followUp ? item ? 'Edit or reschedule follow-up' : 'Add follow-up' : item ? 'Edit note' : 'Add note'

  function submit() {
    const values = new FormData(form.current)
    const get = name => values.get(name)?.trim()
    let data
    if (finishing) data = action === 'complete' ? { outcome: get('outcome') || null } : { reason: get('reason') || null }
    else if (!followUp) data = { kind: get('kind'), body: get('body') }
    else {
      data = { label: get('label'), body: get('body') }
      if (!item) data.kind = 'follow_up'
      if (schedule) {
        data.timeZone = get('timeZone')
        data.reminderOffset = get('reminderOffset') ? Number(get('reminderOffset')) : null
        const due = get('dueLocal')
        if (item?.dueAt && data.timeZone === item.timeZone && !get('dueOccurrence') &&
          due === localInput(item.dueAt, item.timeZone).replace(/(:\d\d):00$/, '$1')) data.dueAt = item.dueAt
        else {
          data.dueLocal = due
          if (get('dueOccurrence')) data.dueOccurrence = get('dueOccurrence')
        }
        Object.assign(data, acknowledgements.current)
      }
    }
    const serialized = JSON.stringify(data)
    if (request.current?.serialized !== serialized) request.current = { serialized, key: crypto.randomUUID() }
    mutation.mutate({
      path: item ? '/notes/' + item.id + (finishing ? '/' + action : '') : '/applications/' + applicationId + '/notes',
      method: !item || finishing ? 'POST' : 'PATCH', data,
      version: item?.version, key: item ? undefined : request.current.key,
    })
  }

  function confirm(name, value) {
    acknowledgements.current[name] = value
    if (form.current.reportValidity()) submit()
  }

  return <EditorDialog title={heading} onClose={close} busy={busy}>
    <form ref={form} onSubmit={event => { event.preventDefault(); submit() }}>
      <ApplicationError error={mutation.error} />
      {issue === 'STALE_VERSION' && <p className="muted">Your draft is still here. Reopen the latest version after reviewing your changes.</p>}
      {finishing ? <>
        {action === 'complete'
          ? <Control label="Outcome" name="outcome" maxLength={2000}>{props => <textarea {...props} rows={2} />}</Control>
          : <Control label="Reason" name="reason" maxLength={1000} />}
        <p className="muted">Any pending reminder for this follow-up will be cancelled.</p>
      </> : <>
        {followUp ? <Control label="Follow-up title" name="label" required maxLength={200} defaultValue={item?.label ?? ''} />
          : <Control label="Note category" name="kind" defaultValue={item?.kind ?? 'general'}>
            {props => <select {...props}><Options labels={noteTypes} /></select>}
          </Control>}
        <Control label={followUp ? 'Instructions or notes' : 'Note content'} name="body" maxLength={10000}
          defaultValue={item?.body ?? ''} required={!followUp} error={mutation.error}>
          {props => <textarea {...props} rows={4} />}
        </Control>
        {schedule && <div className="form-grid">
          <Control label="Due date and time" name="dueLocal" type="datetime-local" required step="1"
            defaultValue={localInput(item?.dueAt, zoneValue)} error={mutation.error} />
          {offsets && <Control label="Due time occurrence" name="dueOccurrence" defaultValue="" required onChange={() => setOccurrences(offsets)}>
            {props => <select {...props}><Options labels={{ earlier: 'Earlier (' + offsets.earlier + ')', later: 'Later (' + offsets.later + ')' }}
              empty="Choose an occurrence" /></select>}
          </Control>}
          <ZoneField defaultValue={zoneValue} error={mutation.error} />
          <Control label="Reminder minutes before due" name="reminderOffset" type="number" min="0" max="43200" step="1"
            defaultValue={item?.reminderOffset ?? ''} hint="Use 0 to remind at the due time. Leave blank for no reminder." />
        </div>}
      </>}
      <div className="action-row">
        <button type="button" className="button secondary" disabled={mutation.isPending} onClick={close}>Close</button>
        {issue === 'CHOOSE_OVERDUE_REMINDERS' ? <>
          <button type="button" className="button secondary" disabled={mutation.isPending} onClick={() => confirm('overdueReminderChoice', 'skip')}>Skip reminder</button>
          <button type="button" className="button primary" disabled={mutation.isPending} onClick={() => confirm('overdueReminderChoice', 'send_now')}>Send reminder now</button>
        </> : issue === 'CONFIRM_TERMINAL_SCHEDULE' ?
          <button type="button" className="button primary" disabled={mutation.isPending}
            onClick={() => confirm('confirmTerminalSchedule', true)}>Schedule for this application</button>
          : <button className="button primary" disabled={mutation.isPending || issue === 'STALE_VERSION'}>
            {mutation.isPending ? 'Saving…' : action === 'complete' ? 'Complete follow-up' : action === 'cancel'
              ? 'Cancel follow-up' : followUp ? 'Save follow-up' : 'Save note'}</button>}
      </div>
    </form>
  </EditorDialog>
}

function FollowUpCard({ note, edit, full = false }) {
  const zone = useDisplayZone()
  const overdue = note.followUpState === 'pending' && new Date(note.dueAt) < new Date()
  return <article className="scheduled-event">
    <div className="page-heading compact-heading">
      <h3>{full ? note.label : <Link className="text-link" to={followUpPath(note.id)}>{note.label}</Link>}</h3>
      <span className={'status-label ' + (overdue ? 'event-failed' : 'event-' + note.followUpState)}>
        {overdue ? 'Overdue' : states[note.followUpState]}
      </span>
    </div>
    <p className="muted">{scheduleTime(note.dueAt, zone)}{note.timeZone !== zone && ' · Scheduled in ' + note.timeZone}</p>
    {note.body && <p className="schedule-text">{note.body}</p>}
    {note.outcome && <div className="schedule-text"><strong>Outcome</strong><p>{note.outcome}</p></div>}
    <div className="action-row">
      <button className="button secondary" onClick={() => edit(note, 'edit')}>{note.followUpState === 'pending' ? 'Edit or reschedule' : 'Edit follow-up'}</button>
      {note.followUpState === 'pending' && <>
        <button className="button secondary" onClick={() => edit(note, 'complete')}>Complete follow-up</button>
        <button className="button secondary" onClick={() => edit(note, 'cancel')}>Cancel follow-up</button>
      </>}
    </div>
  </article>
}

export function ApplicationNotes({ job, followUp = false }) {
  const [page, setPage] = useState(1)
  const [state, setState] = useState('pending')
  const [editor, setEditor] = useState(null)
  const [remove, setRemove] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/applications/' + job.id + '/notes?page=' + page +
    (followUp ? '&kind=follow_up&state=' + state : '&excludeFollowUps=true'))
  const mutation = useScheduleWrite(() => {
    setRemove(null)
    setNotice('Note deleted.')
    if (page > 1 && query.data?.data.length <= 1) setPage(page - 1)
  })
  const open = (item, action = 'edit') => {
    setNotice('')
    setEditor({ item, action })
  }
  return <section className="panel detail-panel record-section" aria-label={followUp ? 'Follow-ups' : 'Notes'}>
    <div className="page-heading compact-heading">
      <h2>{followUp ? 'Follow-ups' : 'Notes'}</h2>
      {(!followUp || !job.archivedAt) && <button className="button secondary" onClick={() => open(null)}>{followUp ? 'Add follow-up' : 'Add note'}</button>}
    </div>
    {followUp && <div className="view-toggle" aria-label="Follow-up state">
      {Object.entries(states).map(([key, label]) => <button key={key} aria-pressed={state === key} onClick={() => {
        setState(key)
        setPage(1)
      }}>{label}</button>)}
    </div>}
    {notice && <p className="notice success record-feedback" role="status">{notice}</p>}
    {query.isPending && <p role="status" className="muted">{followUp ? 'Loading follow-ups…' : 'Loading notes…'}</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted schedule-note">{followUp ? 'No ' + state + ' follow-ups.' : 'No notes yet.'}</p>}
    {query.data?.data.map(note => followUp ? <FollowUpCard key={note.id} note={note} edit={open} /> :
      <article className="scheduled-event" key={note.id}>
        <div className="compact-heading">
          <h3>{noteTypes[note.kind]}</h3>
          <p className="muted schedule-note">Added {new Date(note.createdAt).toLocaleString()}
            {note.updatedAt !== note.createdAt && ' · Updated ' + new Date(note.updatedAt).toLocaleString()}</p>
        </div>
        <p className="schedule-text">{note.body}</p>
        <div className="action-row">
          <button className="button secondary" onClick={() => open(note)}>Edit note</button>
          <button className="button secondary" onClick={() => { mutation.reset(); setRemove(note) }}>Delete note</button>
        </div>
      </article>)}
    <Pagination meta={query.data?.meta} onPage={setPage} />
    {editor && <NoteEditor {...editor} applicationId={job.id} followUp={followUp} close={() => setEditor(null)} done={setNotice} />}
    {remove && <ConfirmDialog title="Delete note?" action="Delete note" pending={mutation.isPending} error={mutation.error}
      onCancel={() => setRemove(null)} onConfirm={() => mutation.mutate({
        method: 'DELETE', path: '/notes/' + remove.id, version: remove.version,
      })}>The note text will no longer appear on this application.</ConfirmDialog>}
  </section>
}

export function FollowUpDetails() {
  const { id } = useParams()
  const [editor, setEditor] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/notes/' + id)
  if (query.isPending) return <p role="status" className="muted">Loading follow-up…</p>
  if (!query.data) return <ApplicationError error={query.error} retry={query.refetch} />
  const note = query.data.data
  if (note.kind !== 'follow_up') return <p role="alert">This follow-up is unavailable.</p>
  return <>
    <Link className="text-link back-link" to={detailPath(note.applicationId)}>← Application details</Link>
    <div className="page-heading"><h1>Follow-up details</h1></div>
    {notice && <p className="notice success" role="status">{notice}</p>}
    <section className="panel detail-panel">
      <FollowUpCard note={note} full edit={(item, action) => setEditor({ item, action })} />
    </section>
    {editor && <NoteEditor {...editor} followUp close={() => setEditor(null)} done={setNotice} />}
  </>
}
