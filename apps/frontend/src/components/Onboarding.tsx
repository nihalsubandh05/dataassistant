import type { User } from '@ttsr/shared';
import { useState } from 'react';
import { login, setupAccount, signup } from '../api.js';

interface Props {
  /** First run of a fresh instance — create the first admin + workspace. */
  needsSetup: boolean;
  /** Cloud edition allows self-serve workspace creation. */
  signupEnabled: boolean;
  onLoggedIn: (user: User) => void;
}

/**
 * The single sign-in surface. It shows one of three flows:
 *  - setup  : first run, create the first admin + organization
 *  - signup : cloud self-serve, start a new workspace
 *  - login  : everyone else
 */
export function Onboarding({ needsSetup, signupEnabled, onLoggedIn }: Props) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [orgName, setOrgName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const isSetup = needsSetup;
  const isSignup = !isSetup && mode === 'signup';
  const showOrgFields = isSetup || isSignup;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const base = { organizationName: orgName, email, password, ...(name ? { name } : {}) };
      if (isSetup) {
        const r = await setupAccount(base);
        onLoggedIn(r.user);
      } else if (isSignup) {
        const r = await signup(base);
        onLoggedIn(r.user);
      } else {
        onLoggedIn(await login(email, password));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = isSetup
    ? 'Set up your workspace'
    : isSignup
      ? 'Create your workspace'
      : 'Sign in';
  const hint = isSetup
    ? 'Create the first administrator account for this instance.'
    : isSignup
      ? 'Start a new workspace and invite your team later.'
      : 'Use the email and password from your invitation.';
  const cta = isSetup ? 'Create workspace' : isSignup ? 'Create workspace' : 'Sign in';

  return (
    <div className="login">
      <form className="login__card" onSubmit={submit}>
        <div className="login__brand">
          <span className="brand__mark" aria-hidden>
            ▦
          </span>
          <span>Data Assistant</span>
        </div>
        <h2>{title}</h2>
        <p className="login__hint">{hint}</p>

        {showOrgFields && (
          <label>
            Organization name
            <input
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Acme Inc."
              required
              autoFocus
            />
          </label>
        )}
        {showOrgFields && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jordan Lee" />
          </label>
        )}
        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
            autoFocus={!showOrgFields}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={showOrgFields ? 'At least 8 characters' : '••••••••'}
            minLength={showOrgFields ? 8 : undefined}
            required
          />
        </label>

        {error && <div className="login__error">{error}</div>}

        <button type="submit" disabled={busy}>
          {busy ? 'Please wait…' : cta}
        </button>

        {!isSetup && signupEnabled && (
          <p className="login__toggle">
            {mode === 'login' ? (
              <>
                New here?{' '}
                <button type="button" onClick={() => setMode('signup')}>
                  Create a workspace
                </button>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <button type="button" onClick={() => setMode('login')}>
                  Sign in
                </button>
              </>
            )}
          </p>
        )}
      </form>
    </div>
  );
}
