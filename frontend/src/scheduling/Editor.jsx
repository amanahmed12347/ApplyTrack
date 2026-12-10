import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { errorCode, read } from '../api.js'
import { Control, Options, ApplicationError } from '../applications/components.jsx'
import { eventKinds, eventStates, localInput, parseOffsets, scheduleTime, useDisplayZone, useScheduleWrite } from './api.js'

const channels = { video: 'Video', phone: 'Phone', in_person: 'In person', other: 'Other' }
const flags = {
  CONFIRM_PAST: ['confirmPast', 'Save past activity'],
  CONFIRM_OVERLAP: ['confirmOverlap', 'Allow this overlap'],
  CONFIRM_TERMINAL_SCHEDULE: ['confirmTerminalSchedule', 'Schedule for this application'],
}
const zones = Intl.supportedValuesOf('timeZone')
const minutesIfZeroSeconds = value => value?.length === 19 ? value.replace(/:00$/, '') : value
const sameLocalTime = (field, date, zone) => minutesIfZeroSeconds(field) === minutesIfZeroSeconds(localInput(date, zone))

export function ZoneField({ defaultValue, error }) {
  const id = useId()
  return <>
    <Control label="Time zone" name="timeZone" required list={id} defaultValue={defaultValue} error={error} />
    <datalist id={id}>{['UTC', ...zones].map(zone => <option key={zone} value={zone} />)}</datalist>
  </>
}

export function EditorDialog({ title, children, onClose, busy }) {
  const element = useRef(null)
  const label = useId()
  useEffect(() => {
    const dialog = element.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="confirm-dialog schedule-dialog" ref={element} aria-labelledby={label} onCancel={event => {
    event.preventDefault()
    if (!busy.current) onClose()
  }}>
    <h2 id={label}>{title}</h2>
    {children}
  </dialog>
}

export function ScheduleEditor({ editor, close, done, defaultOffsets = [1440, 60] }) {
  const { mode, event, reminder, applicationId } = editor
  const zone = useDisplayZone()
  const form = useRef(null)
  const busy = useRef(false)
  const key = useRef(null)
  const acknowledgements = useRef({})
  const [localWarning, setLocalWarning] = useState('')
  const [offsetChoices, setOffsetChoices] = useState({})
  const [version, setVersion] = useState(event?.version ?? reminder?.version)
  const [latest, setLatest] = useState(null)
  const [loadingLatest, setLoadingLatest] = useState(false)
  const mutation = useScheduleWrite(result => {
    busy.current = false
    close()
    done?.(result)
  })
  busy.current = mutation.isPending
  const error = mutation.error
  const code = errorCode(error)
  const details = error?.response?.data?.error?.details
  const isReminder = mode === 'reminder' || mode === 'editReminder'
  const dateEditor = ['create', 'reschedule', 'reminder', 'editReminder'].includes(mode)
  const original = event ?? reminder
  const timeZone = original?.timeZone ?? zone
  const defaultValues = event?.reminderOffsets ?? defaultOffsets
  const heading = ({
    create: 'Schedule ' + eventKinds[editor.kind]?.toLowerCase(),
    reschedule: 'Reschedule activity', edit: 'Edit activity', outcome: 'Record outcome',
    complete: 'Complete activity', cancel: 'Cancel activity',
    reminder: editor.kind === 'follow_up' ? 'Add follow-up reminder' : 'Add reminder',
    editReminder: 'Edit reminder', cancelReminder: 'Cancel reminder',
  })[mode]

  function payload() {
    const values = new FormData(form.current)
    const get = name => values.get(name)?.trim() || null
    const entry = name => get(name) ?? undefined
    const eventData = {
      label: get('label'), round: get('round') ? Number(get('round')) : null,
      channel: get('channel'), meetingUrl: get('meetingUrl'), location: get('location'),
      instructions: get('instructions'), notes: get('notes'),
    }
    const schedule = {
      startsLocal: entry('startsLocal'), endsLocal: get('endsLocal'), timeZone: get('timeZone'),
      startsOccurrence: entry('startsOccurrence'), endsOccurrence: entry('endsOccurrence'),
      reminderOffsets: parseOffsets(get('offsets') ?? ''),
      ...(values.has('clearTimes') && { reminderTimes: [] }),
    }
    // Preserve the UTC instant when editing an unchanged ambiguous local time.
    if (event && schedule.timeZone === event.timeZone) {
      for (const [name, date] of [['starts', event.startsAt], ['ends', event.endsAt]]) {
        if (date && sameLocalTime(schedule[name + 'Local'], date, event.timeZone) && !schedule[name + 'Occurrence']) {
          schedule[name + 'At'] = date
          delete schedule[name + 'Local']
        }
      }
    }
    if (mode === 'create') return { ...eventData, ...schedule, kind: get('kind') }
    if (mode === 'reschedule') return { ...schedule, reason: get('reason') }
    if (mode === 'edit') return Object.fromEntries(Object.entries(eventData).filter(([name, value]) =>
      value !== (event[name] ?? null)))
    if (mode === 'outcome') return { outcome: get('outcome') }
    if (mode === 'complete') return { status: get('status'), outcome: get('outcome') }
    if (mode === 'cancel') return { reason: get('reason') }
    if (mode === 'cancelReminder') return {}
    const data = {
      label: get('label'), timeZone: get('timeZone'), dueLocal: entry('dueLocal'), dueOccurrence: entry('dueOccurrence'),
    }
    if (reminder && sameLocalTime(data.dueLocal, reminder.dueAt, reminder.timeZone) && data.timeZone === reminder.timeZone &&
        !data.dueOccurrence && !acknowledgements.current.overdueReminderChoice) delete data.dueLocal
    return mode === 'reminder' ? { ...data, kind: editor.kind, applicationId } : data
  }

  function submit() {
    const data = { ...payload(), ...acknowledgements.current }
    if (dateEditor && !isReminder && data.reminderOffsets.some(value => !Number.isInteger(value) || value < 1)) {
      setLocalWarning('Enter whole minutes greater than zero, separated by commas.')
      return
    }
    setLocalWarning('')
    const serialized = JSON.stringify(data)
    if (key.current?.serialized !== serialized) key.current = { serialized, value: crypto.randomUUID() }
    const path = mode === 'create' ? '/applications/' + applicationId + '/interviews'
      : mode === 'reminder' ? '/reminders' : reminder ? '/reminders/' + reminder.id + (mode === 'cancelReminder' ? '/cancel' : '')
        : '/interviews/' + event.id + (['reschedule', 'complete', 'cancel'].includes(mode) ? '/' + mode : '')
    const method = ['edit', 'outcome', 'editReminder'].includes(mode) ? 'PATCH' : 'POST'
    mutation.mutate({ path, method, data, version, key: original ? undefined : key.current.value })
  }

  function acknowledge(name, value) {
    acknowledgements.current[name] = value
    if (form.current.reportValidity()) submit()
  }

  async function reviewLatest() {
    setLoadingLatest(true)
    try {
      const result = await read((reminder ? '/reminders/' : '/interviews/') + original.id)
      setLatest(result.data)
      setLocalWarning('')
    } catch {
      setLocalWarning('Could not load the latest version. Your draft is still here.')
    } finally {
      setLoadingLatest(false)
    }
  }

  function occurrence(prefix) {
    const choice = details?.field === prefix && code === 'AMBIGUOUS_TIME'
      ? { earlier: details.earlier, later: details.later } : offsetChoices[prefix]
    if (!choice) return null
    return <Control label={prefix === 'due' ? 'Reminder time occurrence' : prefix === 'starts' ? 'Start time occurrence' : 'End time occurrence'}
      name={prefix + 'Occurrence'} required defaultValue="" onChange={() => setOffsetChoices(current => ({ ...current, [prefix]: choice }))}>
      {props => <select {...props}><Options labels={{ earlier: 'Earlier (' + choice.earlier + ')', later: 'Later (' + choice.later + ')' }} empty="Choose an occurrence" /></select>}
    </Control>
  }

  return <EditorDialog title={heading} onClose={close} busy={busy}>
    <form ref={form} onSubmit={action => { action.preventDefault(); submit() }}>
      <ApplicationError error={error} />
      {code === 'CONFIRM_OVERLAP' && details?.label && <p className="muted">Overlaps with {details.label}.</p>}
      {code === 'NOTIFICATIONS_DISABLED' && <Link className="text-link" to="/workspace/notifications/preferences">Notification preferences</Link>}
      {code === 'STALE_VERSION' && <div className="conflict-panel">
        <p className="muted">Your draft is still here. Review the current details before applying it.</p>
        <button type="button" className="button secondary" disabled={loadingLatest} onClick={reviewLatest}>
          {loadingLatest ? 'Loading…' : 'Review latest version'}
        </button>
        {latest && <>
          <p className="muted">{latest.label} · {eventStates[latest.status ?? latest.state]} · {scheduleTime(latest.startsAt ?? latest.dueAt, latest.timeZone)}
            {latest.endsAt && ' – ' + scheduleTime(latest.endsAt, latest.timeZone)}</p>
          {latest.reminderOffsets && <p className="muted">Saved reminder offsets · {latest.reminderOffsets.join(', ') || 'None'}</p>}
          <button type="button" className="button secondary" onClick={() => {
            setVersion(latest.version)
            setLatest(null)
            mutation.reset()
          }}>Keep draft and use latest version</button>
        </>}
      </div>}
      {localWarning && <p className="notice error" role="alert">{localWarning}</p>}
      {['create', 'edit'].includes(mode) && <div className="form-grid">
        {mode === 'create' && <Control label="Activity type" name="kind" defaultValue={editor.kind} error={error}>
          {props => <select {...props}><Options labels={{ interview: 'Interview', assessment: 'Assessment' }} /></select>}
        </Control>}
        <Control label="Activity title" name="label" required maxLength={200} defaultValue={event?.label ?? ''} error={error} />
      </div>}
      {dateEditor && <div className="form-grid">
        {isReminder ? <>
          <Control label="Reminder title" name="label" required maxLength={200} defaultValue={reminder?.label ?? ''} error={error} />
          <Control label="Reminder time" name="dueLocal" type="datetime-local" step="1" required
            defaultValue={localInput(reminder?.dueAt, timeZone)} error={error} />
          {occurrence('due')}
        </> : <>
          <Control label="Start date and time" name="startsLocal" type="datetime-local" step="1" required
            defaultValue={event ? localInput(event.startsAt, timeZone) : editor.initialLocal ?? ''} error={error} />
          {occurrence('starts')}
          <Control label="End date and time" name="endsLocal" type="datetime-local" step="1"
            defaultValue={localInput(event?.endsAt, timeZone)} error={error} />
          {occurrence('ends')}
        </>}
        <ZoneField defaultValue={timeZone} error={error} />
        {!isReminder && <Control label="Reminder offsets in minutes" name="offsets" defaultValue={defaultValues.join(', ')}
          hint="1440 is 24 hours. Separate up to five offsets with commas, or leave blank for no reminders." error={error} />}
        {event?.reminderTimes?.length > 0 && <label className="checkbox-label"><input name="clearTimes" type="checkbox" />Remove fixed reminder times</label>}
      </div>}
      {['create', 'edit'].includes(mode) && <div className="form-grid">
        <Control label="Round number" name="round" type="number" min="1" max="1000" defaultValue={event?.round ?? ''} error={error} />
        <Control label="Channel" name="channel" defaultValue={event?.channel ?? ''} error={error}>
          {props => <select {...props}><Options labels={channels} empty="Unknown" /></select>}
        </Control>
        <Control label="Meeting URL" name="meetingUrl" type="url" maxLength={2048} defaultValue={event?.meetingUrl ?? ''} error={error} />
        <Control label="Physical location" name="location" maxLength={300} defaultValue={event?.location ?? ''} error={error} />
        <Control label="Instructions" name="instructions" maxLength={10000} defaultValue={event?.instructions ?? ''} error={error}>
          {props => <textarea {...props} rows={2} />}
        </Control>
        <Control label="Notes" name="notes" maxLength={10000} defaultValue={event?.notes ?? ''} error={error}>
          {props => <textarea {...props} rows={2} />}
        </Control>
      </div>}
      {['cancel', 'reschedule'].includes(mode) && <Control label="Reason" name="reason" maxLength={1000} error={error} />}
      {mode === 'complete' && <Control label="Result" name="status" defaultValue="completed">
        {props => <select {...props}><Options labels={{ completed: 'Completed', no_show: 'No-show' }} /></select>}
      </Control>}
      {['complete', 'outcome'].includes(mode) && <Control label="Outcome" name="outcome" maxLength={2000}
        defaultValue={event?.outcome ?? ''} error={error}>
        {props => <textarea {...props} rows={3} />}
      </Control>}
      {mode === 'cancelReminder' && <p className="muted">This reminder will stop appearing in the upcoming agenda.</p>}
      {mode === 'cancel' && <p className="muted">This activity stays in the application history. Pending reminders will be cancelled.</p>}
      <div className="action-row">
        <button type="button" className="button secondary" disabled={mutation.isPending} onClick={close}>Close</button>
        {flags[code] ? <button type="button" className="button primary" disabled={mutation.isPending}
          onClick={() => acknowledge(flags[code][0], true)}>{flags[code][1]}</button>
          : code === 'CHOOSE_OVERDUE_REMINDERS' ? <>
            {!isReminder && <button type="button" className="button secondary" disabled={mutation.isPending}
              onClick={() => acknowledge('overdueReminderChoice', 'skip')}>Skip past reminders</button>}
            <button type="button" className="button primary" disabled={mutation.isPending}
              onClick={() => acknowledge('overdueReminderChoice', 'send_now')}>Send reminder now</button>
            {isReminder && <button className="button secondary" disabled={mutation.isPending}>Save changed time</button>}
          </> : <button className={mode.startsWith('cancel') ? 'button danger' : 'button primary'} disabled={mutation.isPending || code === 'STALE_VERSION'}>
            {mutation.isPending ? 'Saving…' : mode === 'cancel' ? 'Cancel activity' : mode === 'cancelReminder' ? 'Cancel reminder' : 'Save'}
          </button>}
      </div>
    </form>
  </EditorDialog>
}
