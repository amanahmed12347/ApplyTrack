import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { employmentTypes, statuses, sorts, workModes } from '../../../shared/applications.js'
import { errorCode } from '../api.js'
import { applicationsPath, detailPath, useApplicationQuery, useApplicationWrite } from './api.js'
import { ApplicationError, ConfirmDialog, Control, dateOnly, Options, Pagination, StatusLabel } from './components.jsx'

function Filters({ params, onChange }) {
  const current = name => params.get(name) ?? ''
  return <form className="panel filter-panel" role="search" onSubmit={event => {
    event.preventDefault()
    const filters = new URLSearchParams()
    for (const [name, value] of new FormData(event.currentTarget)) if (value.trim()) filters.append(name, value.trim())
    onChange(filters)
  }}>
    <Control label="Search company or job title" name="search" type="search" maxLength={100} defaultValue={current('search')} />
    <div className="filter-grid">
      <fieldset className="status-filter">
        <legend>Status</legend>
        <details>
          <summary>{params.getAll('status').map(status => statuses[status]).filter(Boolean).join(', ') || 'All statuses'}</summary>
          <div className="status-filter-options">
            {Object.entries(statuses).map(([value, label]) => <label key={value}>
              <input type="checkbox" name="status" value={value} defaultChecked={params.getAll('status').includes(value)} /> {label}
            </label>)}
          </div>
        </details>
      </fieldset>
      <Control label="Employment type" name="employmentType" defaultValue={current('employmentType')}>
        {props => <select {...props}><Options labels={employmentTypes} empty="All types" /></select>}
      </Control>
      <Control label="Work mode" name="workMode" defaultValue={current('workMode')}>
        {props => <select {...props}><Options labels={workModes} empty="All modes" /></select>}
      </Control>
      <Control label="Sort by" name="sort" defaultValue={current('sort') || 'newest'}>
        {props => <select {...props}><Options labels={sorts} /></select>}
      </Control>
      <Control label="Applied from" name="appliedFrom" type="date" defaultValue={current('appliedFrom')} />
      <Control label="Applied to" name="appliedTo" type="date" defaultValue={current('appliedTo')} />
    </div>
    <div className="action-row">
      <button className="button primary">Apply filters</button>
      <button type="button" className="button secondary" onClick={() => onChange(new URLSearchParams())}>Clear filters</button>
    </div>
  </form>
}

export function Applications() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState('')
  const archived = params.get('archived') === 'true'
  const filterKey = new URLSearchParams(params)
  filterKey.delete('page')
  const filtered = ['search', 'status', 'employmentType', 'workMode', 'appliedFrom', 'appliedTo'].some(name => params.has(name))
  const query = useApplicationQuery(['list', params.toString()], '?' + params.toString())
  const mutation = useApplicationWrite((result, { method, data }) => {
    setConfirm(null)
    setNotice(method === 'DELETE' ? 'Application removed from your list. Permanent cleanup is queued.'
      : data.archived ? 'Application archived.' : 'Application restored.')
  })
  useEffect(() => {
    const meta = query.data?.meta
    if (meta && meta.page > Math.max(1, meta.totalPages)) {
      const next = new URLSearchParams(params)
      next.set('page', String(Math.max(1, meta.totalPages)))
      setParams(next, { replace: true })
    }
  }, [query.data, params, setParams])

  function changeFilters(next) {
    if (archived) next.set('archived', 'true')
    setParams(next)
  }

  function changeView(nextArchived) {
    const next = new URLSearchParams(params)
    if (nextArchived) next.set('archived', 'true')
    else next.delete('archived')
    next.delete('page')
    setNotice('')
    setParams(next)
  }

  function select(job, action) {
    mutation.reset()
    setNotice('')
    setConfirm({ job, action })
  }

  function perform() {
    const { job, action } = confirm
    const path = '/' + job.id
    mutation.mutate(action === 'delete' ? { method: 'DELETE', path, version: job.version }
      : { method: 'PATCH', path: path + '/archive', version: job.version, data: { archived: action === 'archive' } })
  }

  return <>
    <div className="page-heading">
      <div><h1>Applications</h1><p className="muted">Manage your saved jobs and track your progress.</p></div>
      <div className="action-row">
        <Link className="button secondary" to={applicationsPath + '/board'}>Board view</Link>
        <Link className="button primary" to={applicationsPath + '/new'}>Add application</Link>
      </div>
    </div>
    <div className="view-toggle" aria-label="Application view">
      <button type="button" aria-pressed={!archived} onClick={() => changeView(false)}>Active</button>
      <button type="button" aria-pressed={archived} onClick={() => changeView(true)}>Archived</button>
    </div>
    <Filters key={filterKey.toString()} params={params} onChange={changeFilters} />
    {(notice || location.state?.notice) && <p className="notice success" role="status">{notice || location.state.notice}</p>}
    {query.isPending && <p className="muted" role="status">Loading applications…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {query.data && <>
      {query.data.data.length === 0 ? <div className="panel empty-state">
        <h2>{filtered ? 'No matching applications' : archived ? 'No archived applications' : 'No applications yet'}</h2>
        <p className="muted">{filtered ? 'Try clearing your filters to see more results.' : archived
          ? 'Applications you archive will appear here.' : 'Save a job to start tracking it here.'}</p>
        {filtered ? <button className="button secondary" onClick={() => changeFilters(new URLSearchParams())}>Show all</button>
          : !archived && <Link className="button secondary" to={applicationsPath + '/new'}>Save your first job</Link>}
      </div> : <section className="results" aria-label="Application results">
        <p className="muted results-count">{query.data.meta.total} {query.data.meta.total === 1 ? 'application' : 'applications'}</p>
        <ul className="panel app-list">
          {query.data.data.map(job => <li className="app-row" key={job.id}>
            <div className="app-row-title">
              <Link className="text-link" to={detailPath(job.id)} state={{ list: location.search }}>{job.title}</Link>
              <p>{job.company}{job.location && ' · ' + job.location}</p>
            </div>
            <div className="app-row-status">
              <StatusLabel status={job.status} />
              <small className="muted">Application date · {dateOnly(job.appliedOn)}</small>
            </div>
            <div className="action-row row-actions">
              <Link className="button secondary" to={detailPath(job.id) + '/edit'} state={{ list: location.search }}>Edit</Link>
              <button className="button secondary" onClick={() => select(job, archived ? 'restore' : 'archive')}>{archived ? 'Restore' : 'Archive'}</button>
              <button className="button secondary" onClick={() => select(job, 'delete')}>Delete</button>
            </div>
          </li>)}
        </ul>
      </section>}
      <Pagination meta={query.data.meta} onPage={page => {
        const next = new URLSearchParams(params)
        next.set('page', String(page))
        setParams(next)
      }} />
    </>}
    {confirm && <ConfirmDialog
      title={confirm.action === 'delete' ? 'Permanently delete application?' : confirm.action === 'archive' ? 'Archive application?' : 'Restore application?'}
      action={confirm.action === 'delete' ? 'Delete permanently' : confirm.action === 'archive' ? 'Archive' : 'Restore'}
      pending={mutation.isPending} onCancel={() => setConfirm(null)} onConfirm={perform} error={mutation.error}>
      {confirm.action === 'delete'
        ? 'The application is removed immediately and its history is queued for permanent deletion.'
        : confirm.action === 'archive' ? 'Pending reminders will be cancelled. You can restore the application from the archived view.' : 'This application will appear in the active view. Cancelled reminders stay cancelled.'}
      {errorCode(mutation.error) === 'STALE_VERSION' && ' Close this dialog and refresh the list to get the latest version.'}
    </ConfirmDialog>}
  </>
}
