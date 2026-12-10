import { useState } from 'react'
import { Link } from 'react-router'
import { statuses } from '../../../shared/applications.js'
import { applicationsPath, detailPath } from '../applications/api.js'
import { ApplicationError, Control, StatusLabel, dateOnly } from '../applications/components.jsx'
import { eventKinds, eventPath, scheduleTime, useDisplayZone, useScheduleQuery } from '../scheduling/api.js'
import { followUpPath } from '../records/Notes.jsx'

function PanelResult({ query, label, children }) {
  if (query.isPending) return <div role="status" className="dashboard-loading" aria-label={'Loading ' + label}>
    <span /><span /><span />
  </div>
  if (query.error) return <ApplicationError error={query.error} retry={query.refetch} />
  return children(query.data.data)
}

function Rate({ title, rate, meaning }) {
  return <div className="rate-metric">
    <h3>{title}</h3><strong>{rate.percent == null ? 'Not enough data' : new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(rate.percent) + '%'}</strong>
    <p className="muted">{rate.numerator} of {rate.denominator} submitted applications {meaning}</p>
  </div>
}

const monthLabel = month => new Intl.DateTimeFormat(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  .format(new Date(month + '-01T12:00:00Z'))

function MonthlyChart({ data }) {
  const highest = Math.max(1, ...data.series.map(row => row.count))
  return <>
    <p className="muted">{data.total} {data.total === 1 ? 'submission' : 'submissions'} with known dates · {data.unknownDateCount} undated</p>
    <figure className="monthly-chart" aria-label="Monthly applications submitted">
      <div className="monthly-bars" aria-hidden="true">
        {data.series.map(row => <div className="month-bar" key={row.month}>
          <span>{row.count}</span><div style={{ height: Math.max(2, row.count / highest * 100) + 'px' }} />
          <span>{monthLabel(row.month)}</span>
        </div>)}
      </div>
      <details className="chart-table">
        <summary>View chart data</summary>
        <table><thead><tr><th scope="col">Month</th><th scope="col">Submissions</th></tr></thead>
          <tbody>{data.series.map(row => <tr key={row.month}><th scope="row">{monthLabel(row.month)}</th><td>{row.count}</td></tr>)}</tbody>
        </table>
      </details>
      <figcaption className="muted">{dateOnly(data.appliedFrom)} – {dateOnly(data.appliedTo)}</figcaption>
    </figure>
  </>
}

const activityLabels = {
  created: 'Application added', submitted: 'Submission recorded', details_updated: 'Application updated',
  status_changed: 'Status changed', submission_corrected: 'Submission corrected', hiring_facts_updated: 'Hiring facts updated',
  interview_scheduled: 'Interview scheduled', assessment_scheduled: 'Assessment scheduled',
  interview_rescheduled: 'Interview rescheduled', assessment_rescheduled: 'Assessment rescheduled',
  interview_completed: 'Interview completed', assessment_completed: 'Assessment completed',
  event_no_show: 'No-show recorded', event_cancelled: 'Activity cancelled', outcome_recorded: 'Outcome recorded',
  archived: 'Application archived', restored: 'Application restored', event_updated: 'Activity updated', event_schedule_updated: 'Schedule updated',
  note_added: 'Note added', note_updated: 'Note updated', note_deleted: 'Note deleted',
  contacts_updated: 'Contacts updated', follow_up_scheduled: 'Follow-up scheduled', follow_up_updated: 'Follow-up updated',
  follow_up_rescheduled: 'Follow-up rescheduled', follow_up_completed: 'Follow-up completed', follow_up_cancelled: 'Follow-up cancelled',
  resume_associated: 'Resume attached', resume_changed: 'Resume changed', resume_detached: 'Resume detached',
  posting_instance_created: 'Repost recorded',
}
const parentLabel = parent => parent.company + ' · ' + parent.title

function Recent({ data, zone }) {
  return <>
    <section className="panel detail-panel"><h2>Recent applications</h2>
      {data.applications.length === 0 ? <p className="muted">No applications yet.</p>
        : <ul className="dashboard-list">{data.applications.map(job => <li key={job.id}>
          <div><Link className="text-link" to={detailPath(job.id)}>{job.title}</Link><p className="muted">{job.company}</p></div>
          <StatusLabel status={job.status} />
        </li>)}</ul>}
    </section>
    <section className="panel detail-panel"><h2>Recent activity</h2>
      {data.activities.length === 0 ? <p className="muted">Application activity will appear here.</p>
        : <ul className="dashboard-list">{data.activities.map(event => <li key={event.id}>
          <div><strong>{activityLabels[event.type] ?? 'Application activity'}</strong>
            <p><Link to={detailPath(event.application.id)} className="text-link">{parentLabel(event.application)}</Link></p></div>
          <time className="muted" dateTime={event.recordedAt}>{scheduleTime(event.recordedAt, zone)}</time>
        </li>)}</ul>}
    </section>
  </>
}

function Commitments({ data, zone }) {
  return <>
    <section className="panel detail-panel">
      <div className="page-heading compact-heading"><h2>Upcoming interviews and assessments</h2><Link className="text-link" to="/workspace/upcoming">View agenda</Link></div>
      <p className="muted">{data.interviews} upcoming {data.interviews === 1 ? 'interview' : 'interviews'} · {data.assessments} {data.assessments === 1 ? 'assessment' : 'assessments'}</p>
      {data.events.length > 0 && <ul className="dashboard-list">{data.events.map(event => <li key={event.id}>
        <div><Link className="text-link" to={eventPath(event.id)}>{event.label}</Link>
          <p className="muted">{eventKinds[event.kind]} · {parentLabel(event.application)}</p></div>
        <time className="muted" dateTime={event.startsAt}>{scheduleTime(event.startsAt, zone)}</time>
      </li>)}</ul>}
    </section>
    <section className="panel detail-panel">
      <h2>Follow-ups</h2><p className="muted">{data.pendingFollowUps} pending · {data.overdueFollowUps} overdue</p>
      {data.followUps.length > 0 && <ul className="dashboard-list">{data.followUps.map(note => <li key={note.id}>
        <div><Link className="text-link" to={followUpPath(note.id)}>{note.label}</Link><p className="muted">{parentLabel(note.application)}</p></div>
        <time className="muted" dateTime={note.dueAt}>{scheduleTime(note.dueAt, zone)}</time>
      </li>)}</ul>}
    </section>
  </>
}

export function Dashboard() {
  const zone = useDisplayZone()
  const [dates, setDates] = useState('')
  const summary = useScheduleQuery('/dashboard/summary?' + dates)
  const monthly = useScheduleQuery('/dashboard/monthly?' + dates)
  const recent = useScheduleQuery('/dashboard/recent')
  const commitments = useScheduleQuery('/dashboard/commitments', { refetchInterval: 30000 })
  const filtered = Boolean(dates)
  function filter(event) {
    event.preventDefault()
    const values = [...new FormData(event.currentTarget)].filter(([, value]) => value)
    setDates(new URLSearchParams(values).toString())
  }
  function listUrl(status) {
    const params = new URLSearchParams(dates)
    if (status) params.set('status', status)
    return applicationsPath + (params.size ? '?' + params.toString() : '')
  }

  return <div className="dashboard">
    <div className="page-heading">
      <div><h1>Your workspace</h1><p className="muted">Job search dashboard</p></div>
      <div className="action-row"><Link className="button secondary" to={applicationsPath}>View applications</Link>
        <Link className="button primary" to={applicationsPath + '/new'}>Add application</Link></div>
    </div>
    <form key={!dates ? 'all' : 'dated'} className="dashboard-filter" onSubmit={filter}>
      <Control label="Applied from" type="date" name="appliedFrom" defaultValue={new URLSearchParams(dates).get('appliedFrom') ?? ''} />
      <Control label="Applied to" type="date" name="appliedTo" defaultValue={new URLSearchParams(dates).get('appliedTo') ?? ''} />
      <div className="action-row"><button className="button secondary">Apply date range</button>
        {filtered && <button type="button" className="button secondary" onClick={() => setDates('')}>Clear dates</button>}</div>
    </form>

    <section aria-label="Application metrics">
      <PanelResult query={summary} label="application metrics">{data => <>
        <div className="dashboard-totals">
          <div><Link className="text-link" to={listUrl()}>Total applications</Link><strong>{data.total}</strong></div>
          <div><span>Submissions recorded</span><strong>{data.submitted}</strong></div>
          <p className="muted">{filtered ? 'Selected submission dates' : 'All time'} · Active applications
            {data.unknownDateCount > 0 && ' · ' + data.unknownDateCount + ' submissions with unknown dates' + (filtered ? ' outside this selection' : '')}</p>
        </div>
        <div className="dashboard-status-grid">
          {Object.entries(statuses).map(([key, label]) => <Link className={'metric-tile status-' + key} key={key} to={listUrl(key)}>
            <span>{label}</span><strong>{data.statuses[key]}</strong>
          </Link>)}
        </div>
        <div className="dashboard-columns">
          <section className="panel detail-panel"><h2>Hiring progress</h2>
            <div className="dashboard-rates">
              <Rate title="Response rate" rate={data.responseRate} meaning="have a recorded employer response" />
              <Rate title="Interview conversion" rate={data.interviewConversionRate} meaning="reached the interview stage" />
            </div>
          </section>
          <section className="panel detail-panel"><h2>Status distribution</h2>
            <ul className="distribution">{Object.entries(statuses).map(([key, label]) => <li key={key}>
              <Link className="text-link" to={listUrl(key)}>{label}</Link>
              <span className={'distribution-track status-' + key} aria-hidden="true">
                <i style={{ width: (data.total ? data.statuses[key] / data.total * 100 : 0) + '%' }} />
              </span><span>{data.statuses[key]}</span>
            </li>)}</ul>
          </section>
        </div>
      </>}</PanelResult>
    </section>
    <section className="panel detail-panel"><h2>Monthly submissions</h2>
      <PanelResult query={monthly} label="monthly submissions">{data => <MonthlyChart data={data} />}</PanelResult>
    </section>
    <div className="dashboard-columns">
      <PanelResult query={commitments} label="upcoming commitments">{data => <Commitments data={data} zone={zone} />}</PanelResult>
    </div>
    <div className="dashboard-columns">
      <PanelResult query={recent} label="recent activity">{data => <Recent data={data} zone={zone} />}</PanelResult>
    </div>
  </div>
}
