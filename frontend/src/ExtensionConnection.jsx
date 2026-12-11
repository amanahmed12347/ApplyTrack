import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { write } from './api.js'
import { Failure, Field, formValues } from './ui.jsx'

export function ExtensionConnection({ onCreated, disabled }) {
  const [credential, setCredential] = useState(null)
  const [visible, setVisible] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const issue = useMutation({
    mutationFn: async ({ values }) => (await write('POST', '/auth/extension-sessions', values)).data,
    onSuccess: async ({ token, expiresAt }, { form }) => {
      form.reset()
      setVisible(false)
      setCopyMessage('')
      setCredential({ token, expiresAt })
      await onCreated()
    },
  })
  async function copyToken() {
    try {
      await navigator.clipboard.writeText(credential.token)
      setCopyMessage('Pairing token copied.')
    } catch {
      setCopyMessage('Could not copy the token. Show the token and copy it manually.')
    }
  }
  return <section className="panel security-panel" aria-labelledby="extension-title">
    <h2 id="extension-title">Chrome extension</h2>
    <p className="muted">Review a job posting in Chrome and save it to ApplyTrack. The extension can save applications,
      check for duplicates and read application summaries.</p>
    <ol className="muted">
      <li>Open chrome://extensions, turn on Developer mode and load the project’s extension folder.</li>
      <li>Authorize a connection, then paste the token into the ApplyTrack extension.</li>
      <li>Open a job posting and click ApplyTrack in the Chrome toolbar.</li>
    </ol>
    <p className="muted">Access expires after 24 hours. Pair again after restarting Chrome. You can revoke access in Active sessions.</p>
    <form onSubmit={event => {
      const values = formValues(event)
      issue.mutate({ values, form: event.currentTarget })
    }}>
      <Failure error={issue.error} />
      <Field label="Confirm password for extension" name="currentPassword" type="password"
        autoComplete="current-password" error={issue.error} />
      <button className="button primary" disabled={disabled || issue.isPending}>
        {issue.isPending ? 'Authorizing…' : 'Authorize Chrome extension'}
      </button>
    </form>
    {credential && <div className="field">
      <label htmlFor="extension-token">Pairing token</label>
      <input id="extension-token" type={visible ? 'text' : 'password'} readOnly value={credential.token}
        autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} />
      <small>Copy this token into the extension. Expires {new Date(credential.expiresAt).toLocaleString()}.</small>
      <button type="button" className="button secondary" onClick={copyToken}>Copy token</button>
      <button type="button" className="button secondary" aria-controls="extension-token"
        onClick={() => setVisible(current => !current)}>{visible ? 'Hide token' : 'Show token'}</button>
      <span role="status" className="muted">{copyMessage}</span>
    </div>}
  </section>
}
