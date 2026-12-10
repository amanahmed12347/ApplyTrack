import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { detailPath } from '../applications/api.js'
import { ApplicationError, ConfirmDialog, Control, Pagination } from '../applications/components.jsx'
import { useScheduleQuery, useScheduleWrite } from '../scheduling/api.js'
import { EditorDialog } from '../scheduling/Editor.jsx'

export const libraryPath = '/workspace/resumes'
export const resumeFile = id => '/api/v1/resumes/' + id + '/file'
const states = {
  uploading: 'Receiving upload', quarantined: 'Awaiting security scan', ready: 'Available',
  failed: 'Unavailable',
}
const processing = ['uploading', 'quarantined']

function ResumeEditor({ row, close, done }) {
  const busy = useRef(false)
  const [progress, setProgress] = useState(null)
  const mutation = useScheduleWrite(() => {
    close()
    done(row ? 'Resume renamed.' : 'PDF received. Download becomes available after a clean scan.')
  })
  busy.current = mutation.isPending
  return <EditorDialog title={row ? 'Rename resume' : 'Upload resume'} onClose={close} busy={busy}>
    <form onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      setProgress(null)
      mutation.mutate(row ? {
        method: 'PATCH', path: '/resumes/' + row.id, version: row.version, data: { name: data.get('name').trim() },
      } : {
        method: 'POST', path: '/resumes', data,
        onUploadProgress: event => setProgress(event.total ? Math.round(100 * event.loaded / event.total) : null),
      })
    }}>
      <ApplicationError error={mutation.error} />
      <Control label="Resume name" name="name" required maxLength={100} defaultValue={row?.name ?? ''} />
      {!row && <>
        <Control label="Version label" name="versionLabel" required maxLength={100} placeholder="e.g. V1 or December 2026" />
        <Control label="PDF file" name="file" type="file" accept="application/pdf,.pdf" required
          hint="PDF only, up to 5 MiB. Each upload creates a new version." />
        {mutation.isPending && <div className="upload-progress" role="status">
          <span>{progress === 100 ? 'Checking PDF structure…' : 'Uploading…'}</span>
          <progress aria-label="Upload progress" max={100} value={progress ?? undefined} />
        </div>}
      </>}
      <div className="action-row">
        <button type="button" className="button secondary" disabled={mutation.isPending} onClick={close}>Close</button>
        <button className="button primary" disabled={mutation.isPending}>
          {mutation.isPending ? 'Working…' : row ? 'Save name' : 'Upload PDF'}
        </button>
      </div>
    </form>
  </EditorDialog>
}

export function Resumes() {
  const [archived, setArchived] = useState(false)
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState('')
  const query = useScheduleQuery('/resumes?archived=' + archived + '&page=' + page, {
    refetchInterval: query => query.state.data?.data.some(row => processing.includes(row.state)) ? 3000 : false,
  })
  const mutation = useScheduleWrite((result, input) => {
    setConfirm(null)
    setNotice(input.method === 'DELETE' ? 'Resume removed from the library. Permanent cleanup is queued.'
      : input.data.archived ? 'Resume archived.' : 'Resume restored.')
    if (page > 1 && query.data?.data.length <= 1) setPage(page - 1)
  })
  const linked = mutation.error?.response?.data?.error?.details?.applications
  function request(row, action) {
    mutation.reset()
    setNotice('')
    setConfirm({ row, action })
  }
  const title = confirm?.action === 'delete' ? 'Permanently delete resume?' : archived ? 'Restore resume?' : 'Archive resume?'
  return <>
    <div className="page-heading">
      <div><h1>Resumes</h1><p className="muted">Keep private, reusable PDF versions for your applications.</p></div>
      <button className="button primary" onClick={() => { setNotice(''); setEdit({}) }}>Upload resume</button>
    </div>
    <div className="view-toggle" aria-label="Resume view">
      {[false, true].map(value => <button key={String(value)} aria-pressed={archived === value} onClick={() => {
        setArchived(value)
        setPage(1)
        mutation.reset()
        setNotice('')
      }}>{value ? 'Archived' : 'Active'}</button>)}
    </div>
    {notice && <p className="notice success record-feedback" role="status">{notice}</p>}
    {query.isPending && <p className="muted" role="status">Loading resumes…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
    {!confirm && <ApplicationError error={mutation.error} />}
    {query.data?.data.length === 0 && <div className="panel empty-state">
      <h2>{archived ? 'No archived resumes' : 'No resumes yet'}</h2>
      <p className="muted">{archived ? 'Archived versions appear here.' : 'Upload a PDF to start your private library.'}</p>
    </div>}
    {query.data?.data.length > 0 && <ul className="panel app-list record-list">
      {query.data.data.map(row => <li key={row.id} className="agenda-row">
        <div>
          <h2>{row.name}</h2>
          <p className="muted">{row.versionLabel} · {row.originalFilename}</p>
          <p className="muted">{(row.sizeBytes / 1024).toFixed(1)} KiB · Uploaded {new Date(row.createdAt).toLocaleDateString()}</p>
          <div className="schedule-facts">
            <span className="status-label">{states[row.state]}</span>
            <span className="muted">{row.applicationCount} linked {row.applicationCount === 1 ? 'application' : 'applications'}</span>
          </div>
          {row.scanStatus === 'SCAN_UNAVAILABLE' && <p className="muted">Scanner unavailable. This file stays quarantined.</p>}
          {row.state === 'failed' && <p className="muted">{row.scanStatus === 'SCAN_REJECTED'
            ? 'The security scanner rejected this file.' : 'The file is missing or the upload could not be verified.'}</p>}
        </div>
        <div className="action-row">
          {row.state === 'ready' && <a className="button secondary" href={resumeFile(row.id)} download>Download</a>}
          <button className="button secondary" disabled={row.state === 'uploading'} onClick={() => setEdit({ row })}>Rename</button>
          <button className="button secondary" disabled={row.state === 'uploading'} onClick={() => request(row, 'archive')}>{archived ? 'Restore' : 'Archive'}</button>
          <button className="button secondary" disabled={row.state === 'uploading'} onClick={() => request(row, 'delete')}>Delete</button>
        </div>
      </li>)}
    </ul>}
    <Pagination meta={query.data?.meta} onPage={setPage} />
    {edit && <ResumeEditor row={edit.row} close={() => setEdit(null)} done={setNotice} />}
    {confirm && <ConfirmDialog title={title} action={confirm.action === 'delete' ? 'Delete permanently' : archived ? 'Restore' : 'Archive'}
      pending={mutation.isPending} error={mutation.error} onCancel={() => setConfirm(null)} onConfirm={() => mutation.mutate({
        method: confirm.action === 'delete' ? 'DELETE' : 'PATCH', path: '/resumes/' + confirm.row.id,
        version: confirm.row.version, data: confirm.action === 'archive' ? { archived: !archived } : undefined,
      })}>
      {linked?.length ? <>Linked applications: {linked.map(job => <Link key={job.id} className="text-link linked-resume" to={detailPath(job.id)}>
        {job.company} · {job.title}
      </Link>)}</> : confirm.action === 'delete' ? 'Eligible files are queued for permanent deletion.'
        : archived ? 'This version will return to the active library.' : 'Existing applications keep access to this version.'}
    </ConfirmDialog>}
  </>
}

export function ResumeSelector({ job, error }) {
  const query = useScheduleQuery('/resumes?eligible=true')
  const initial = job?.resumeId ?? ''
  const [selected, select] = useState(initial)
  const rows = query.data?.data ?? []
  return <>
    <Control label="Submitted resume version" name="resumeId" value={selected} onChange={event => select(event.target.value)} error={error}
      hint="Choose a ready version or leave this blank.">
      {props => <select {...props}>
        <option value="">No resume attached</option>
        {initial && !rows.some(row => row.id === initial) && <option value={initial}>
          {job.submittedResume.name} · {job.submittedResume.versionLabel} (current)
        </option>}
        {rows.map(row => <option key={row.id} value={row.id}>{row.name} · {row.versionLabel}</option>)}
      </select>}
    </Control>
    {query.isPending && <p className="muted" role="status">Loading resume versions…</p>}
    <ApplicationError error={query.error} retry={query.refetch} />
  </>
}

export function SubmittedResume({ job }) {
  const query = useScheduleQuery('/resumes/' + job.resumeId, { enabled: Boolean(job.resumeId) })
  return <section className="panel detail-panel record-section" aria-label="Submitted resume">
    <h2>Submitted resume</h2>
    {job.submittedResume ? <>
      <p>{job.submittedResume.name} · {job.submittedResume.versionLabel}</p>
      <div className="action-row">
        {query.data?.data.state === 'ready' && <a className="button secondary" href={resumeFile(job.resumeId)} download>Download submitted PDF</a>}
        <Link className="text-link" to={detailPath(job.id) + '/edit'}>Change or detach resume</Link>
      </div>
      <ApplicationError error={query.error} retry={query.refetch} />
    </> : <p className="muted">No resume is attached to this application.</p>}
  </section>
}
