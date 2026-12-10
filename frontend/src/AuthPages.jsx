import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { setSession, useSession, write } from './api.js'
import { Brand, Failure, Field, formValues, passwordHint } from './ui.jsx'

export function Landing() {
  const session = useSession()
  return <>
    <header className="public-header"><Brand /><nav aria-label="Main">
      {session.data ? <Link className="button primary" to="/workspace">Open workspace</Link> :
        <Link className="button secondary" to="/login">Sign in</Link>}
    </nav></header>
    <main className="landing">
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">YOUR JOB SEARCH</p>
          <h1>One place for your next move.</h1>
          <p className="hero-description">ApplyTrack is a private workspace for your job search. Create your account to get started.</p>
          <Link className="button primary" to={session.data ? '/workspace' : '/register'}>
            {session.data ? 'Open workspace' : 'Create your account'} <span aria-hidden="true">→</span>
          </Link>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="art-grid" /><div className="art-sheet sheet-back" />
          <div className="art-sheet sheet-front">
            <span className="art-heading" />
            <span className="art-row" /><span className="art-row" /><span className="art-row" />
          </div>
          <div className="art-check">✓</div>
        </div>
      </section>
    </main>
  </>
}

export function AuthPage({ register = false }) {
  const client = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const session = useSession()
  const candidate = location.state?.returnTo
  const destination = typeof candidate === 'string' &&
    /^\/workspace(?:\/security|\/upcoming|\/calendar|\/resumes|\/notifications(?:\/preferences)?|\/(?:interviews|follow-ups)\/[a-f0-9]{24}|\/applications(?:\/(?:new|board|[a-f0-9]{24}(?:\/edit)?))?)?$/.test(candidate)
    ? candidate : '/workspace'
  const mutation = useMutation({
    mutationFn: values => write('POST', register ? '/auth/register' : '/auth/login', values),
    onSuccess: async result => {
      if (register) {
        navigate('/login', { replace: true, state: { registered: true, returnTo: destination } })
      } else {
        await setSession(client, result.data)
        navigate(destination, { replace: true })
      }
    },
  })
  if (session.data) return <Navigate to={destination} replace />

  return <>
    <header className="public-header"><Brand /><Link className="button secondary" to={register ? '/login' : '/register'} state={{ returnTo: destination }}>
      {register ? 'Sign in' : 'Create account'}
    </Link></header>
    <main className="auth-wrap">
      <section className="auth-panel" aria-labelledby="auth-title">
        <h1 id="auth-title">{register ? 'Create your account' : 'Sign in'}</h1>
        <p className="muted">{register ? 'Set up your private ApplyTrack workspace.' : 'Welcome back to your ApplyTrack workspace.'}</p>
        {!register && location.state?.registered && <p role="status" className="notice success">Account created. Sign in to continue.</p>}
        <form onSubmit={event => mutation.mutate(formValues(event))}>
          <Failure error={mutation.error} />
          {register && <Field label="Display name" name="displayName" autoComplete="name" maxLength={100} error={mutation.error} />}
          <Field label="Email address" name="email" type="email" autoComplete="email" maxLength={254} error={mutation.error} />
          <Field label="Password" name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            hint={register ? passwordHint : undefined} error={mutation.error} />
          <button className="button primary w-full" disabled={mutation.isPending}>
            {mutation.isPending ? (register ? 'Creating account…' : 'Signing in…') : (register ? 'Create account' : 'Sign in')}
          </button>
        </form>
      </section>
    </main>
  </>
}
