import { useEffect, useRef, useState } from 'react'
import { Link, useBlocker, useLocation, useNavigate, useParams } from 'react-router'
import { employmentTypes, salaryPeriods, statuses, workModes } from '../../../shared/applications.js'
import { errorCode, write } from '../api.js'
import { applicationsPath, detailPath, useApplicationQuery, useApplicationWrite } from './api.js'
import { ApplicationError, ConfirmDialog, Control, Options } from './components.jsx'
import { ResumeSelector } from '../records/Resumes.jsx'
import { DuplicateReview } from './DuplicateReview.jsx'

const textFields = ['company', 'title', 'location', 'employmentType', 'workMode', 'source', 'postingUrl', 'description', 'appliedOn', 'resumeId']

function formPayload(form, editing) {
  const values = new FormData(form)
  const get = name => values.get(name)?.trim() || null
  const amount = name => get(name) === null ? null : Number(get(name))
  const salary = { min: amount('salary.min'), max: amount('salary.max'), currency: get('salary.currency'), period: get('salary.period') }
  const data = Object.fromEntries(textFields.map(name => [name, get(name)]))
  data.salary = Object.values(salary).some(value => value !== null) ? {
    ...salary, currency: salary.currency?.toUpperCase() ?? '', period: salary.period ?? '',
  } : null
  if (editing) {
    data.submitted = values.has('submitted')
    data.responseRecorded = values.has('responseRecorded') || Boolean(get('firstResponseOn'))
    data.firstResponseOn = get('firstResponseOn')
    const interview = get('interviewReachedOverride')
    data.interviewReachedOverride = interview === 'automatic' ? null : interview === 'yes'
  }
  else data.status = get('status')
  return data
}

function baseline(job) {
  const data = Object.fromEntries(textFields.map(name => [name, job[name] ?? null]))
  return {
    ...data, salary: job.salary ?? null, submitted: Boolean(job.submittedAt), responseRecorded: Boolean(job.responseRecorded),
    firstResponseOn: job.firstResponseOn ?? null, interviewReachedOverride: job.interviewReachedOverride ?? null,
  }
}

function equivalent(a, b) {
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return a.min === b.min && a.max === b.max && a.currency === b.currency && a.period === b.period
  }
  return a === b
}

function comparisonValue(value) {
  if (value == null) return 'Unknown'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'object') return [value.min, value.max, value.currency, value.period].filter(item => item != null).join(' · ')
  return String(value)
}

export function EditApplication() {
  const { id } = useParams()
  const query = useApplicationQuery(['detail', id], '/' + id)
  if (query.isPending) return <p role="status" className="muted">Loading application…</p>
  if (!query.data) return <ApplicationError error={query.error} retry={query.refetch} />
  return <ApplicationForm key={id} initialJob={query.data.data} reload={query.refetch} />
}

export function ApplicationForm({ initialJob, reload }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [initial] = useState(initialJob)
  const [version, setVersion] = useState(initialJob?.version)
  const [dirty, setDirty] = useState(false)
  const [comparison, setComparison] = useState(null)
  const [reviewing, setReviewing] = useState(false)
  const [rebaseReady, setRebaseReady] = useState(false)
  const [review, setReview] = useState(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState(null)
  const form = useRef(null)
  const leaving = useRef(false)
  const request = useRef(null)
  const editing = Boolean(initial)
  const back = editing ? detailPath(initial.id) : applicationsPath
  const blocker = useBlocker(() => dirty && !leaving.current)
  const mutation = useApplicationWrite(result => {
    leaving.current = true
    navigate(detailPath(result.data.id), {
      replace: true, state: { notice: editing ? 'Application details saved.' : 'Application saved.', list: location.state?.list },
    })
  })
  const stale = errorCode(mutation.error) === 'STALE_VERSION'

  useEffect(() => {
    if (!dirty) return
    function prevent(event) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [dirty])

  function draft() {
    const data = formPayload(form.current, editing)
    if (!editing) return data
    const original = baseline(initial)
    return Object.fromEntries(Object.entries(data).filter(([name, value]) => !equivalent(original[name], value)))
  }

  async function reviewLatest() {
    setReviewing(true)
    const latest = await reload()
    setReviewing(false)
    if (latest.isError || !latest.data) {
      setComparison({ error: latest.error })
      return
    }
    const { data } = latest.data
    const edited = draft()
    const current = baseline(data)
    setComparison({
      version: data.version,
      changes: Object.entries(edited).map(([name, value]) => ({ name, value, current: current[name] })),
    })
  }

  function save(data, repost) {
    if (editing) {
      mutation.mutate({ method: 'PATCH', path: '/' + initial.id, version, data })
      return
    }
    const route = repost ? '/' + repost.id + '/posting-instances' : ''
    const payload = repost ? { ...data, reason: repost.reason } : data
    const serialized = JSON.stringify([route, payload])
    if (request.current?.serialized !== serialized) request.current = { serialized, key: crypto.randomUUID() }
    mutation.mutate({ method: 'POST', path: route, data: payload, key: request.current.key })
  }

  async function check(data = draft(), refresh = false) {
    const { company, title, location, postingUrl } = formPayload(form.current, editing)
    setChecking(true)
    setCheckError(null)
    try {
      const result = await write('POST', '/applications/duplicate-check', {
        company, title, location, postingUrl, ...(editing && { excludeApplicationId: initial.id }),
      })
      if (result.data.confirmed.length || result.data.possible.length) setReview({ matches: result.data, data })
      else if (!refresh) save(data)
    } catch (error) {
      setCheckError(error)
    } finally {
      setChecking(false)
    }
  }

  function submit(event) {
    event.preventDefault()
    mutation.reset()
    const data = draft()
    if (editing && !['company', 'title', 'location', 'postingUrl'].some(field => field in data)) save(data)
    else void check(data)
  }

  const current = name => initial?.[name] ?? ''
  const error = mutation.error
  return <>
    <Link className="text-link back-link" to={back} state={location.state}>← {editing ? 'Application details' : 'Applications'}</Link>
    <div className="page-heading">
      <div><h1>{editing ? 'Edit application' : 'Add application'}</h1>
        <p className="muted">{editing ? 'Update the job and submission details.' : 'Start with a company and job title. Add other details when you have them.'}</p></div>
    </div>
    <form ref={form} className="application-form" onChange={() => setDirty(true)} onSubmit={submit}>
      <ApplicationError error={error} />
      <ApplicationError error={checkError} />
      {stale && <div className="panel conflict-panel">
        <p>Your draft is still here. Review the latest saved values before applying your edits.</p>
        <button type="button" className="button secondary" disabled={reviewing} onClick={reviewLatest}>{reviewing ? 'Loading…' : 'Review latest version'}</button>
        {comparison && (comparison.error ? <ApplicationError error={comparison.error} /> : <>
          <dl className="comparison-list">
            {comparison.changes.map(({ name, value, current: saved }) => <div key={name}>
              <dt>{fieldLabels[name] ?? name}</dt>
              <dd>Saved · {comparisonValue(saved)}</dd><dd>Your draft · {comparisonValue(value)}</dd>
            </div>)}
          </dl>
          <button type="button" className="button secondary" onClick={() => {
            setVersion(comparison.version)
            setComparison(null)
            setRebaseReady(true)
            mutation.reset()
          }}>Keep draft and use latest version</button>
        </>)}
      </div>}
      {rebaseReady && !stale && <p role="status" className="notice success">Draft kept. Save when you’re ready to apply your edits.</p>}
      <fieldset className="panel form-section">
        <legend>Basic job information</legend>
        <div className="form-grid">
          <Control label="Company" name="company" required maxLength={200} defaultValue={current('company')} error={error} />
          <Control label="Job title" name="title" required maxLength={200} defaultValue={current('title')} error={error} />
          <Control label="Location" name="location" maxLength={300} defaultValue={current('location')} error={error} />
        </div>
      </fieldset>
      <fieldset className="panel form-section">
        <legend>Employment and salary</legend>
        <div className="form-grid">
          <Control label="Employment type" name="employmentType" defaultValue={current('employmentType')} error={error}>
            {props => <select {...props}><Options labels={employmentTypes} empty="Unknown" /></select>}
          </Control>
          <Control label="Work mode" name="workMode" defaultValue={current('workMode')} error={error}>
            {props => <select {...props}><Options labels={workModes} empty="Unknown" /></select>}
          </Control>
          <Control label="Minimum salary" name="salary.min" type="number" min="0" step="any" defaultValue={initial?.salary?.min ?? ''} error={error} />
          <Control label="Maximum salary" name="salary.max" type="number" min="0" step="any" defaultValue={initial?.salary?.max ?? ''} error={error} />
          <Control label="Currency code" name="salary.currency" maxLength={3} placeholder="e.g. INR" defaultValue={initial?.salary?.currency ?? ''} error={error} />
          <Control label="Pay period" name="salary.period" defaultValue={initial?.salary?.period ?? ''} error={error}>
            {props => <select {...props}><Options labels={salaryPeriods} empty="Select period" /></select>}
          </Control>
        </div>
        {error?.response?.data?.error?.fields?.find(field => field.path === 'salary') && <p className="field-error">
          {error.response.data.error.fields.find(field => field.path === 'salary').message}
        </p>}
      </fieldset>
      <fieldset className="panel form-section">
        <legend>Job posting</legend>
        <div className="form-grid">
          <Control label="Source" name="source" maxLength={100} defaultValue={current('source')} error={error} />
          <Control label="Posting URL" name="postingUrl" type="url" maxLength={2048} defaultValue={current('postingUrl')} error={error} />
          <Control label="Description" name="description" maxLength={50000} defaultValue={current('description')} error={error}>
            {props => <textarea {...props} rows={5} />}
          </Control>
        </div>
      </fieldset>
      <fieldset className="panel form-section">
        <legend>{editing ? 'Submission details' : 'Application status and date'}</legend>
        <div className="form-grid">
          {!editing && <Control label="Status" name="status" defaultValue="saved" error={error}>
            {props => <select {...props}><Options labels={statuses} /></select>}
          </Control>}
          <Control label="Actual application date" name="appliedOn" type="date" defaultValue={current('appliedOn')} error={error}
            hint="Leave blank if you don’t know the date." />
          <ResumeSelector job={initial} error={error} />
        </div>
        {editing && <label className="checkbox-label">
          <input name="submitted" type="checkbox" defaultChecked={Boolean(initial.submittedAt)} />
          I submitted this application. Clear the date too if correcting a mistaken submission.
        </label>}
      </fieldset>
      {editing && <fieldset className="panel form-section">
        <legend>Recorded hiring progress</legend>
        <label className="checkbox-label"><input name="responseRecorded" type="checkbox" defaultChecked={initial.responseRecorded} />
          Employer response received</label>
        <div className="form-grid">
          <Control label="First response date" name="firstResponseOn" type="date" defaultValue={current('firstResponseOn')} error={error}
            hint="Optional. Clear this date and uncheck the box to remove a response." />
          <Control label="Reached interview stage" name="interviewReachedOverride"
            defaultValue={initial.interviewReachedOverride == null ? 'automatic' : initial.interviewReachedOverride ? 'yes' : 'no'}>
            {props => <select {...props}><Options labels={{ automatic: 'Use recorded interview evidence', yes: 'Yes', no: 'No' }} /></select>}
          </Control>
        </div>
      </fieldset>}
      <div className="action-row form-footer">
        <button className="button primary" disabled={mutation.isPending || checking || stale}>
          {checking ? 'Checking duplicates…' : mutation.isPending ? 'Saving…' : editing ? 'Save changes' : 'Save application'}
        </button>
        <Link className="button secondary" to={back} state={location.state}>Cancel</Link>
      </div>
    </form>
    {review && <DuplicateReview matches={review.matches} editing={editing} pending={mutation.isPending || checking}
      error={error ?? checkError} close={() => setReview(null)} refresh={() => check(review.data, true)}
      separate={() => { setReview(null); save(review.data) }}
      repost={(id, reason) => save(review.data, { id, reason })} />}
    {blocker.state === 'blocked' && <ConfirmDialog
      title="Discard unsaved changes?" action="Discard changes" pending={false}
      onCancel={() => blocker.reset()} onConfirm={() => blocker.proceed()}>
      Your changes have not been saved.
    </ConfirmDialog>}
  </>
}

const fieldLabels = {
  company: 'Company', title: 'Job title', location: 'Location', employmentType: 'Employment type', workMode: 'Work mode',
  source: 'Source', postingUrl: 'Posting URL', description: 'Description', appliedOn: 'Application date', salary: 'Salary', submitted: 'Submission recorded',
  resumeId: 'Resume version',
  responseRecorded: 'Employer response recorded', firstResponseOn: 'First response date', interviewReachedOverride: 'Reached interview stage',
}
