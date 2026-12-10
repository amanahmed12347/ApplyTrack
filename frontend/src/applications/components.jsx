import { useEffect, useId, useRef } from 'react'
import { Link } from 'react-router'
import { statuses } from '../../../shared/applications.js'
import { errorCode, fieldMessage } from '../api.js'
import { Failure } from '../ui.jsx'
import { detailPath } from './api.js'

export function StatusLabel({ status }) {
  return <span className={'status-label status-' + status}>{statuses[status]}</span>
}

export function dateOnly(value) {
  if (!value) return 'Unknown'
  return new Date(value + 'T12:00:00Z').toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
}

export function instant(value) {
  return new Date(value).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
}

export function Options({ labels, empty }) {
  return <>
    {empty && <option value="">{empty}</option>}
    {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
  </>
}

export function Control({ label, name, error, hint, children, ...props }) {
  const id = useId()
  const issue = fieldMessage(error, name)
  const attributes = {
    id, name, ...props, 'aria-invalid': issue ? true : undefined,
    'aria-describedby': issue ? id + '-error' : hint ? id + '-hint' : undefined,
  }
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    {children ? children(attributes) : <input {...attributes} />}
    {hint && <small id={id + '-hint'}>{hint}</small>}
    {issue && <small className="field-error" id={id + '-error'}>{issue}</small>}
  </div>
}

export function ApplicationError({ error, retry }) {
  const id = error?.response?.data?.error?.details?.applicationId
  return error && <>
    <Failure error={error} />
    {errorCode(error) === 'DUPLICATE_APPLICATION' && id &&
      <Link className="text-link" to={detailPath(id)}>Open existing application</Link>}
    {retry && <button type="button" className="button secondary" onClick={retry}>Try again</button>}
  </>
}

export function Pagination({ meta, onPage }) {
  if (!meta || (meta.page === 1 && meta.totalPages <= 1)) return null
  return <nav className="pagination" aria-label="Pagination">
    <button type="button" className="button secondary" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)}>Previous</button>
    <span>Page {meta.page} of {Math.max(1, meta.totalPages)}</span>
    <button type="button" className="button secondary" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)}>Next</button>
  </nav>
}

export function ConfirmDialog({ title, children, action, onCancel, onConfirm, pending, error }) {
  const dialog = useRef(null)
  const heading = useId()
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="confirm-dialog" aria-labelledby={heading} onCancel={event => {
    event.preventDefault()
    if (!pending) onCancel()
  }}>
    <h2 id={heading}>{title}</h2>
    <p className="muted">{children}</p>
    <ApplicationError error={error} />
    <div className="action-row">
      <button type="button" className="button secondary" autoFocus disabled={pending} onClick={onCancel}>Cancel</button>
      <button type="button" className="button danger" disabled={pending} onClick={onConfirm}>{pending ? 'Working…' : action}</button>
    </div>
  </dialog>
}
