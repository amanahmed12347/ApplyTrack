import { useId } from 'react'
import { Link } from 'react-router'
import { fieldMessage, message } from './api.js'

export function Brand() {
  return <Link className="brand" to="/" aria-label="ApplyTrack home">
    <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>ApplyTrack
  </Link>
}

export function Field({ label, name, type = 'text', autoComplete, hint, error, maxLength }) {
  const id = useId()
  const issue = fieldMessage(error, name)
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <input id={id} name={name} type={type} autoComplete={autoComplete} required maxLength={maxLength}
      aria-invalid={issue ? true : undefined} aria-describedby={issue ? id + '-error' : hint ? id + '-hint' : undefined} />
    {hint && <small id={id + '-hint'}>{hint}</small>}
    {issue && <small className="field-error" id={id + '-error'}>{issue}</small>}
  </div>
}

export function Failure({ error }) {
  return error && <p role="alert" className="notice error">{message(error)}</p>
}

export function formValues(event) {
  event.preventDefault()
  return Object.fromEntries(new FormData(event.currentTarget))
}

export const passwordHint = 'Use at least 12 characters and at most 72 UTF-8 bytes.'
