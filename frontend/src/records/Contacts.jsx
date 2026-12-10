import { useRef, useState } from 'react'
import { useApplicationWrite } from '../applications/api.js'
import { ApplicationError, ConfirmDialog, Control, Options } from '../applications/components.jsx'
import { EditorDialog } from '../scheduling/Editor.jsx'

const roles = { recruiter: 'Recruiter', hr: 'HR', other: 'Other' }

export function Contacts({ job }) {
  const contacts = job.contacts ?? []
  const [selected, setSelected] = useState(null)
  const [remove, setRemove] = useState(null)
  const [notice, setNotice] = useState('')
  const busy = useRef(false)
  const mutation = useApplicationWrite(() => {
    setNotice(remove ? 'Contact removed.' : 'Contact saved.')
    setSelected(null)
    setRemove(null)
  })
  busy.current = mutation.isPending
  const send = (data, version) => mutation.mutate({
    method: 'PATCH', path: '/' + job.id, version, data: { contacts: data },
  })
  function edit(index) {
    mutation.reset()
    setNotice('')
    setSelected({ index, version: job.version, list: contacts })
  }
  const item = selected?.list[selected.index]

  return <section className="panel detail-panel record-section" aria-labelledby="contact-title">
    <div className="page-heading compact-heading">
      <h2 id="contact-title">Recruiter contacts</h2>
      <button className="button secondary" disabled={contacts.length >= 10} onClick={() => edit(contacts.length)}>Add contact</button>
    </div>
    {notice && <p className="notice success" role="status">{notice}</p>}
    {contacts.length === 0 && <p className="muted">No contacts recorded.</p>}
    {contacts.length === 10 && <p className="muted">This application has reached its 10-contact limit.</p>}
    <ul className="agenda-list">
      {contacts.map((contact, index) => <li className="agenda-row" key={index}>
        <div>
          <strong>{contact.name}</strong><p className="muted">{roles[contact.role]}</p>
          {contact.email && <p>{contact.email}</p>}
          {contact.phone && <p>{contact.phone}</p>}
          {contact.notes && <p className="schedule-text">{contact.notes}</p>}
        </div>
        <div className="action-row">
          <button className="button secondary" onClick={() => edit(index)}>Edit contact</button>
          <button className="button secondary" onClick={() => {
            mutation.reset()
            setNotice('')
            setRemove({ index, version: job.version, list: contacts })
          }}>Remove contact</button>
        </div>
      </li>)}
    </ul>
    {selected && <EditorDialog title={item ? 'Edit contact' : 'Add contact'} busy={busy} onClose={() => setSelected(null)}>
      <form onSubmit={event => {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        const next = Object.fromEntries([...values].map(([name, value]) => [name, value.trim()]))
        const list = [...selected.list]
        list[selected.index] = next
        send(list, selected.version)
      }}>
        <ApplicationError error={mutation.error} />
        <div className="form-grid">
          <Control label="Contact name" name="name" required maxLength={100} defaultValue={item?.name ?? ''} />
          <Control label="Role" name="role" defaultValue={item?.role ?? 'recruiter'}>
            {props => <select {...props}><Options labels={roles} /></select>}
          </Control>
          <Control label="Contact email" name="email" type="email" maxLength={254} defaultValue={item?.email ?? ''} />
          <Control label="Phone number" name="phone" type="tel" maxLength={50} defaultValue={item?.phone ?? ''} />
          <Control label="Reference notes" name="notes" maxLength={1000} defaultValue={item?.notes ?? ''}>
            {props => <textarea {...props} rows={3} />}
          </Control>
        </div>
        <div className="action-row"><button type="button" className="button secondary" disabled={mutation.isPending}
          onClick={() => setSelected(null)}>Close</button>
          <button className="button primary" disabled={mutation.isPending}>Save contact</button></div>
      </form>
    </EditorDialog>}
    {remove && <ConfirmDialog title="Remove this contact?" action="Remove contact" pending={mutation.isPending} error={mutation.error}
      onCancel={() => setRemove(null)} onConfirm={() => send(remove.list.filter((_, index) => index !== remove.index), remove.version)}>
      The contact details will be removed from this application.
    </ConfirmDialog>}
  </section>
}
