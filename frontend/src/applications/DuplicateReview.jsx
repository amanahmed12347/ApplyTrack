import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { detailPath, useApplicationWrite } from './api.js'
import { ApplicationError, Control, StatusLabel } from './components.jsx'
import { EditorDialog } from '../scheduling/Editor.jsx'

export function DuplicateReview({ matches, editing, close, separate, repost, pending, error, refresh }) {
  const busy = useRef(false)
  const [target, setTarget] = useState(null)
  const archive = useApplicationWrite(() => refresh())
  busy.current = pending || archive.isPending
  const confirmed = matches.confirmed.length > 0

  function candidates(items, strong) {
    return <ul className="duplicate-candidates">{items.map(item => <li key={item.id}>
      <div className="page-heading compact-heading">
        <div><strong>{item.title}</strong><p className="muted">{item.company}{item.location && ' · ' + item.location}</p></div>
        <StatusLabel status={item.status} />
      </div>
      <p className="muted">{item.reasons.join(' · ')}{item.archived && ' · Archived'}</p>
      <div className="action-row">
        <Link className="text-link" to={detailPath(item.id)} onClick={close}>
          {strong ? 'Open existing application' : 'Review existing application'}
        </Link>
        {item.archived && <button className="button secondary" disabled={busy.current} onClick={() => archive.mutate({
          method: 'PATCH', path: '/' + item.id + '/archive', version: item.version, data: { archived: false },
        })}>Restore existing application</button>}
        {strong && !editing && <button className="button secondary" disabled={busy.current}
          onClick={() => setTarget(item.id)}>Create new posting instance</button>}
      </div>
    </li>)}</ul>
  }

  return <EditorDialog title="Review duplicate matches" busy={busy} onClose={close}>
    <ApplicationError error={error} />
    <ApplicationError error={archive.error} />
    {confirmed && <>
      <p className="notice error" role="alert">This posting is already saved.</p>
      {candidates(matches.confirmed, true)}
    </>}
    {matches.possible.length > 0 && <>
      <p className="muted">These applications have similar details. Review them before saving.</p>
      {candidates(matches.possible, false)}
    </>}
    {target && <form onSubmit={event => {
      event.preventDefault()
      repost(target, new FormData(event.currentTarget).get('reason').trim())
    }}>
      <Control label="Why is this a new posting?" name="reason" required maxLength={1000} />
      <button className="button primary" disabled={busy.current}>Save as deliberate repost</button>
    </form>}
    <div className="action-row">
      <button className="button secondary" disabled={busy.current} onClick={close}>Return to draft</button>
      {!confirmed && <button className="button primary" disabled={busy.current} onClick={separate}>Save as separate</button>}
    </div>
  </EditorDialog>
}
