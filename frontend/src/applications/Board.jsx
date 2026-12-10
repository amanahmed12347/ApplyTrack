import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { statuses } from '../../../shared/applications.js'
import { errorCode } from '../api.js'
import { applicationsPath, detailPath, useApplicationQuery, useApplicationWrite } from './api.js'
import { ApplicationError, Control, dateOnly, Options, Pagination } from './components.jsx'
import { EditorDialog } from '../scheduling/Editor.jsx'
import { eventKinds, scheduleTime, useDisplayZone } from '../scheduling/api.js'

function Move({ selected, close, done }) {
  const busy = useRef(false)
  const [status, setStatus] = useState(selected.job.status)
  const mutation = useApplicationWrite(() => { close(); done() })
  busy.current = mutation.isPending
  const terminal = ['offer', 'rejected', 'withdrawn'].includes(status)
  const stale = errorCode(mutation.error) === 'STALE_VERSION'
  return <EditorDialog title="Move application" busy={busy} onClose={close}>
    <p className="muted">{selected.job.company} · {selected.job.title}</p>
    <form onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      mutation.mutate({
        method: 'PATCH', path: '/' + selected.job.id + '/status', version: selected.job.version,
        data: { status, ...(terminal && { terminalReminderChoice: form.get('terminalReminderChoice') }) },
      })
    }}>
      <ApplicationError error={mutation.error} />
      {stale && <p className="muted">Close this dialog and reload the column to review the current status.</p>}
      <Control label="New status" name="status" value={status} onChange={event => setStatus(event.target.value)}>
        {props => <select {...props}><Options labels={statuses} /></select>}
      </Control>
      {terminal && <>
        <Control label="Pending reminders" name="terminalReminderChoice" defaultValue="cancel">
          {props => <select {...props}><Options labels={{ cancel: 'Cancel pending reminders', keep: 'Keep reminders' }} /></select>}
        </Control>
        <p className="muted">Scheduled activities remain active. Review them in the application.</p>
      </>}
      <div className="action-row">
        <button type="button" className="button secondary" disabled={busy.current} onClick={close}>Close</button>
        <button className="button primary" disabled={busy.current || stale || status === selected.job.status}>Save status</button>
      </div>
    </form>
  </EditorDialog>
}

function Column({ status, selected }) {
  const [page, setPage] = useState(1)
  const zone = useDisplayZone()
  const query = useApplicationQuery(['board', status, page], '?status=' + status + '&limit=8&includeNextActivity=true&page=' + page)
  const label = statuses[status]
  return <section className="board-column" aria-label={label + ' column'}>
    <h2><span className={'status-label status-' + status}>{label}</span>{query.data && <span>{query.data.meta.total}</span>}</h2>
    {query.isPending && <div className="dashboard-loading" role="status" aria-label={'Loading ' + label}><span /><span /></div>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data?.data.length === 0 && <p className="muted">{page === 1 ? 'No applications in this column.' : 'No applications on this page.'}</p>}
    <ul className="board-cards">{query.data?.data.map(job => <li key={job.id}>
      <p className="muted">{job.company}</p>
      <Link className="text-link" to={detailPath(job.id)}>{job.title}</Link>
      {job.location && <p className="muted">{job.location}</p>}
      <p className="muted">Application date · {dateOnly(job.appliedOn)}</p>
      {job.nextActivity && <p className="board-next">{eventKinds[job.nextActivity.kind]} · {scheduleTime(job.nextActivity.at, zone)}</p>}
      <button className="button secondary" onClick={() => selected(job, query.refetch)}>Change status</button>
    </li>)}</ul>
    <Pagination meta={query.data?.meta} onPage={setPage} />
  </section>
}

export function Board() {
  const [selected, select] = useState(null)
  const [notice, setNotice] = useState('')
  return <>
    <div className="page-heading"><div><h1>Application board</h1><p className="muted">Active applications by hiring status.</p></div>
      <div className="action-row"><Link className="button secondary" to={applicationsPath}>List view</Link>
        <Link className="button primary" to={applicationsPath + '/new'}>Add application</Link></div></div>
    {notice && <p className="notice success" role="status">{notice}</p>}
    <div className="board-scroll" role="region" aria-label="Application status columns" tabIndex={0}>
      {Object.keys(statuses).map(status => <Column key={status} status={status} selected={(job, reload) => {
        select({ job, reload })
        setNotice('')
      }} />)}
    </div>
    {selected && <Move selected={selected} close={() => { selected.reload(); select(null) }} done={() => setNotice('Application status updated.')} />}
  </>
}
