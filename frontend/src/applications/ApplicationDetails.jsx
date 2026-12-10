import { useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { employmentTypes, salaryPeriods, statuses, workModes } from '../../../shared/applications.js'
import { errorCode } from '../api.js'
import { applicationsPath, detailPath, useApplicationQuery, useApplicationWrite } from './api.js'
import { ApplicationError, ConfirmDialog, Control, dateOnly, instant, Options, Pagination, StatusLabel } from './components.jsx'
import { ApplicationEvents } from '../scheduling/Events.jsx'
import { eventStates, scheduleTime } from '../scheduling/api.js'
import { ApplicationNotes } from '../records/Notes.jsx'
import { Contacts } from '../records/Contacts.jsx'
import { SubmittedResume } from '../records/Resumes.jsx'

const eventLabels = {
  created: 'Application created', submitted: 'Submission recorded', details_updated: 'Application details updated',
  status_changed: 'Status changed', submission_corrected: 'Submission information corrected',
  archived: 'Application archived', restored: 'Application restored',
  interview_scheduled: 'Interview scheduled', assessment_scheduled: 'Assessment scheduled',
  interview_rescheduled: 'Interview rescheduled', assessment_rescheduled: 'Assessment rescheduled',
  event_updated: 'Activity details updated', event_schedule_updated: 'Schedule updated',
  interview_completed: 'Interview completed', assessment_completed: 'Assessment completed',
  event_cancelled: 'Activity cancelled', event_no_show: 'No-show recorded', outcome_recorded: 'Outcome recorded',
  note_added: 'Note added', note_updated: 'Note updated', note_deleted: 'Note deleted', contacts_updated: 'Contacts updated',
  follow_up_scheduled: 'Follow-up scheduled', follow_up_rescheduled: 'Follow-up rescheduled',
  follow_up_completed: 'Follow-up completed', follow_up_cancelled: 'Follow-up cancelled', follow_up_updated: 'Follow-up updated',
  resume_associated: 'Resume associated', resume_changed: 'Resume association changed', resume_detached: 'Resume detached',
  hiring_facts_updated: 'Hiring facts updated', posting_instance_created: 'Deliberate repost recorded',
}
const fieldLabels = {
  company: 'Company', title: 'Job title', status: 'Status', location: 'Location', employmentType: 'Employment type',
  workMode: 'Work mode', salary: 'Salary', source: 'Source', postingUrl: 'Posting URL',
  description: 'Description (excerpt)', appliedOn: 'Application date', submitted: 'Submission recorded', archived: 'Archived',
  eventLabel: 'Activity', eventStatus: 'Activity status', schedule: 'Schedule', outcome: 'Outcome',
  reminderOffsets: 'Reminder offsets', reminderTimes: 'Fixed reminder times',
  submittedResume: 'Resume version', followUpSchedule: 'Due time', followUpState: 'Follow-up state', noteKind: 'Note category',
  responseRecorded: 'Employer response recorded', firstResponseOn: 'First response date', interviewReachedOverride: 'Interview stage correction',
}

function pay(salary) {
  if (!salary) return 'Unknown'
  const amount = value => new Intl.NumberFormat(undefined, { style: 'currency', currency: salary.currency }).format(value)
  const range = salary.min == null ? 'Up to ' + amount(salary.max) : salary.max == null
    ? 'From ' + amount(salary.min) : amount(salary.min) + ' – ' + amount(salary.max)
  return range + ' · ' + salaryPeriods[salary.period]
}

function eventValue(field, value) {
  if (value == null) return 'Unknown'
  if (field === 'status') return statuses[value]
  if (field === 'employmentType') return employmentTypes[value]
  if (field === 'workMode') return workModes[value]
  if (field === 'salary') return pay(value)
  if (field === 'appliedOn') return dateOnly(value)
  if (field === 'firstResponseOn') return dateOnly(value)
  if (field === 'eventStatus') return eventStates[value]
  if (field === 'schedule') return [value.startsAt, value.endsAt].filter(Boolean).map(date => scheduleTime(date, value.timeZone)).join(' – ')
  if (field === 'followUpSchedule') return scheduleTime(value.dueAt, value.timeZone) +
    (value.reminderOffset == null ? ' · No reminder' : ' · Reminder ' + value.reminderOffset + ' min before')
  if (field === 'submittedResume') return value.name + ' · ' + value.versionLabel
  if (field === 'noteKind') return ({ general: 'General', interview_questions: 'Interview questions', email_reference: 'Email reference', follow_up: 'Follow-up' })[value]
  if (field === 'reminderOffsets') return value.length ? value.join(', ') + ' minutes' : 'None'
  if (field === 'reminderTimes') return value.length ? value.map(instant).join(', ') : 'None'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return value
}

function Timeline({ id }) {
  const [page, setPage] = useState(1)
  const query = useApplicationQuery(['activities', id, page], '/' + id + '/activities?page=' + page)
  return <section className="panel detail-panel" aria-labelledby="timeline-title">
    <h2 id="timeline-title">Activity timeline</h2>
    {query.isPending && <p role="status" className="muted">Loading activity…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted">No activity recorded yet.</p>}
    {query.data && <ol className="timeline">
      {query.data.data.map(event => {
        const changes = Object.entries(event.changes ?? {}).filter(([, change]) => change.before !== change.after)
        return <li key={event.id}>
        <h3>{eventLabels[event.type] ?? event.type}</h3>
        <p className="muted">{event.effectiveOn ? dateOnly(event.effectiveOn) + ' · Recorded ' + instant(event.recordedAt) : instant(event.occurredAt)}</p>
        {changes.length > 0 && <ul className="timeline-changes">
          {changes.map(([field, change]) => <li key={field}>
            <strong>{fieldLabels[field] ?? field}</strong>
            <span>{eventValue(field, change.before)} <span aria-label="changed to">→</span> {eventValue(field, change.after)}</span>
          </li>)}
        </ul>}
        {event.reason && <p className="activity-reason">{event.reason}</p>}
      </li>
      })}
    </ol>}
    <Pagination meta={query.data?.meta} onPage={setPage} />
  </section>
}

function CurrentApplication({ job, refetch }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [action, setAction] = useState(null)
  const [notice, setNotice] = useState('')
  const [changing, setChanging] = useState(false)
  const [statusDraft, setStatusDraft] = useState(job.status)
  const [statusVersion, setStatusVersion] = useState(job.version)
  const search = typeof location.state?.list === 'string' && location.state.list.startsWith('?') ? location.state.list : ''
  const back = applicationsPath + search
  const path = '/' + job.id
  const mutation = useApplicationWrite((result, { method, data }) => {
    if (method === 'DELETE') {
      navigate(back, { replace: true, state: { notice: 'Application removed from your list. Permanent cleanup is queued.' } })
      return
    }
    setNotice(data.archived === undefined ? 'Status saved.' : data.archived ? 'Application archived.' : 'Application restored.')
    setChanging(false)
    setAction(null)
  })

  function submitStatus(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const data = { status: fields.status }
    if (fields.reason.trim()) data.reason = fields.reason.trim()
    if (fields.effectiveOn) data.effectiveOn = fields.effectiveOn
    if (fields.appliedOn) data.appliedOn = fields.appliedOn
    if (fields.terminalReminderChoice) data.terminalReminderChoice = fields.terminalReminderChoice
    mutation.mutate({ method: 'PATCH', path: path + '/status', version: statusVersion, data })
  }

  function confirm() {
    if (action.kind === 'delete') mutation.mutate({ method: 'DELETE', path, version: action.version })
    else mutation.mutate({ method: 'PATCH', path: path + '/archive', version: action.version, data: { archived: !job.archivedAt } })
  }

  return <>
    <Link className="text-link back-link" to={back}>← Applications</Link>
    <div className="page-heading">
      <div>
        <p className="muted company-heading">{job.company}</p><h1>{job.title}</h1>
        <div className="detail-badges"><StatusLabel status={job.status} />{job.archivedAt && <span className="status-label">Archived</span>}</div>
      </div>
      <div className="action-row">
        <Link className="button secondary" to={detailPath(job.id) + '/edit'} state={location.state}>Edit application</Link>
        <button className="button secondary" onClick={() => {
          mutation.reset()
          setAction({ kind: 'archive', version: job.version })
        }}>{job.archivedAt ? 'Restore' : 'Archive'}</button>
        <button className="button secondary" onClick={() => {
          mutation.reset()
          setAction({ kind: 'delete', version: job.version })
        }}>Delete</button>
      </div>
    </div>
    {(notice || location.state?.notice) && <p role="status" className="notice success">{notice || location.state.notice}</p>}
    <div className="detail-layout">
      <section className="panel detail-panel" aria-labelledby="details-title">
        <h2 id="details-title">Job details</h2>
        <dl className="job-facts">
          <div><dt>Location</dt><dd>{job.location || 'Unknown'}</dd></div>
          <div><dt>Employment type</dt><dd>{employmentTypes[job.employmentType] || 'Unknown'}</dd></div>
          <div><dt>Work mode</dt><dd>{workModes[job.workMode] || 'Unknown'}</dd></div>
          <div><dt>Salary</dt><dd>{pay(job.salary)}</dd></div>
          <div><dt>Source</dt><dd>{job.source || 'Unknown'}</dd></div>
          <div><dt>Date saved</dt><dd>{instant(job.createdAt)}</dd></div>
          <div><dt>Actual application date</dt><dd>{dateOnly(job.appliedOn)}</dd></div>
          <div><dt>Submission</dt><dd>{job.submittedAt ? 'Recorded' : 'Not recorded'}</dd></div>
          <div><dt>Employer response</dt><dd>{job.responseRecorded ? job.firstResponseOn ? dateOnly(job.firstResponseOn) : 'Recorded · date unknown' : 'Not recorded'}</dd></div>
          <div><dt>Job posting</dt><dd>{job.postingUrl ? <a className="text-link" href={job.postingUrl} target="_blank" rel="noopener noreferrer">Open job posting ↗</a> : 'Unknown'}</dd></div>
        </dl>
        <h3>Job description</h3>
        <p className="job-description">{job.description || 'No description provided.'}</p>
      </section>
      <section className="panel detail-panel" aria-labelledby="status-title">
        <h2 id="status-title">Hiring status</h2>
        {!changing ? <>
          <p className="muted">Current status · {statuses[job.status]}</p>
          <button className="button primary" onClick={() => {
            mutation.reset()
            setStatusDraft(job.status)
            setStatusVersion(job.version)
            setChanging(true)
          }}>Change status</button>
        </> : <form onSubmit={submitStatus}>
          <ApplicationError error={action ? null : mutation.error} />
          {!action && errorCode(mutation.error) === 'STALE_VERSION' && <button type="button" className="button secondary" onClick={async () => {
            const result = await refetch()
            if (result.isSuccess) {
              setStatusVersion(result.data.data.version)
              mutation.reset()
            }
          }}>Reload current status and keep draft</button>}
          <Control label="New status" name="status" value={statusDraft} onChange={event => setStatusDraft(event.target.value)}>
            {props => <select {...props}><Options labels={statuses} /></select>}
          </Control>
          <Control label="Effective date" name="effectiveOn" type="date" error={mutation.error} hint="Optional. Leave blank to record the change now." />
          {!job.appliedOn && statusDraft !== 'saved' && <Control label="Actual application date" name="appliedOn" type="date" error={mutation.error}
            hint="Leave blank if you don’t know the date." />}
          <Control label="Reason" name="reason" maxLength={1000} error={mutation.error}>
            {props => <textarea {...props} rows={2} />}
          </Control>
          {['offer', 'rejected', 'withdrawn'].includes(statusDraft) && statusDraft !== job.status && <>
            <Control label="Pending reminders" name="terminalReminderChoice" defaultValue="cancel">
              {props => <select {...props}><Options labels={{ cancel: 'Cancel pending reminders', keep: 'Keep reminders' }} /></select>}
            </Control>
            <p className="muted">Scheduled activities stay active. Review or cancel them in <a className="text-link" href="#interviews-title">Interviews and assessments</a>.</p>
          </>}
          <div className="action-row">
            <button className="button primary" disabled={mutation.isPending || errorCode(mutation.error) === 'STALE_VERSION'}>Save status</button>
            <button type="button" className="button secondary" disabled={mutation.isPending} onClick={() => setChanging(false)}>Cancel</button>
          </div>
        </form>}
      </section>
    </div>
    <ApplicationEvents job={job} />
    <SubmittedResume job={job} />
    <Contacts job={job} />
    <ApplicationNotes job={job} />
    <ApplicationNotes job={job} followUp />
    <Timeline id={job.id} />
    {action && <ConfirmDialog
      title={action.kind === 'delete' ? 'Permanently delete application?' : job.archivedAt ? 'Restore application?' : 'Archive application?'}
      action={action.kind === 'delete' ? 'Delete permanently' : job.archivedAt ? 'Restore' : 'Archive'}
      pending={mutation.isPending} onCancel={() => setAction(null)} onConfirm={confirm} error={mutation.error}>
      {action.kind === 'delete' ? 'The application is removed immediately and its history is queued for permanent deletion.'
        : job.archivedAt ? 'This application will appear in the active view. Cancelled reminders stay cancelled.'
          : 'Pending reminders will be cancelled. You can restore the application from the archived view.'}
      {errorCode(mutation.error) === 'STALE_VERSION' && ' Close this dialog and reload the page to get the latest version.'}
    </ConfirmDialog>}
  </>
}

export function ApplicationDetails() {
  const { id } = useParams()
  const query = useApplicationQuery(['detail', id], '/' + id)
  if (query.isPending) return <p role="status" className="muted">Loading application…</p>
  if (query.error && (!query.data || query.error.response?.status === 404)) {
    return <><Link className="text-link back-link" to={applicationsPath}>← Applications</Link>
      <ApplicationError error={query.error} retry={query.refetch} /></>
  }
  return <CurrentApplication key={id} job={query.data.data} refetch={query.refetch} />
}
