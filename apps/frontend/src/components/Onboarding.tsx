import type { User } from '@dataassistant/shared';
import { useEffect, useState } from 'react';
import { login, resendVerification, setupAccount, signup, ssoLookup, ssoStartUrl } from '../api.js';

const SSO_ERRORS: Record<string, string> = {
  not_configured: 'No single sign-on is configured for that email domain.',
  domain_mismatch: 'Your email domain isn’t allowed for that workspace’s SSO.',
  email_unverified: 'Your identity provider hasn’t verified your email.',
  invalid_state: 'The sign-in link expired. Please try again.',
  start_failed: 'Could not start single sign-on. Check the SSO configuration.',
  callback_failed: 'Single sign-on failed. Please try again or contact your admin.',
  provisioning_failed: 'Could not create your account. Contact your admin.',
};

const VERIFY_ERRORS: Record<string, string> = {
  invalid: 'That verification link is invalid or has expired. Try signing in to get a new one.',
  no_org: 'Your account has no workspace. Please sign up again.',
  failed: 'We couldn’t verify your email. Please try again.',
};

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
  // When set, we show the "check your email" screen instead of the form.
  const [pendingEmail, setPendingEmail] = useState('');
  const [resent, setResent] = useState(false);

  // Surface an SSO or verification failure passed back on the redirect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sso = params.get('sso_error');
    const verify = params.get('verify_error');
    if (sso) {
      setError(SSO_ERRORS[sso] ?? 'Single sign-on failed. Please try again.');
      window.history.replaceState({}, '', window.location.pathname);
    } else if (verify) {
      setError(VERIFY_ERRORS[verify] ?? 'Email verification failed. Please try again.');
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const ssoSignIn = async () => {
    const addr = email.trim();
    if (!addr) {
      setError('Enter your work email first, then continue with SSO.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { available } = await ssoLookup(addr);
      if (!available) {
        setError('No single sign-on is configured for that email domain.');
        setBusy(false);
        return;
      }
      window.location.href = ssoStartUrl(addr);
    } catch {
      setError('Could not start single sign-on.');
      setBusy(false);
    }
  };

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
        // With email verification on, show "check your email"; otherwise (self-host
        // without email) signup returns a session and we're logged straight in.
        if ('needsVerification' in r) setPendingEmail(r.email);
        else onLoggedIn(r.user);
      } else {
        onLoggedIn(await login(email, password));
      }
    } catch (err) {
      const message = (err as Error).message;
      // An unverified account gets routed to the check-your-email screen.
      if (/verify your email/i.test(message)) {
        setPendingEmail(email);
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResent(false);
    try {
      await resendVerification(pendingEmail);
      setResent(true);
    } catch {
      setResent(true); // response is intentionally opaque
    }
  };

  if (pendingEmail) {
    return (
      <div className="login">
        <div className="login__card">
          <div className="login__brand">
            <span className="brand__mark" aria-hidden>▦</span>
            <span>Data Assistant</span>
          </div>
          <h2>Check your email</h2>
          <p className="login__hint">
            We sent a verification link to <strong>{pendingEmail}</strong>. Click it to activate your
            workspace, then you’ll be signed in.
          </p>
          <button type="button" onClick={() => void resend()} disabled={resent}>
            {resent ? 'Verification email sent' : 'Resend verification email'}
          </button>
          <p className="login__toggle">
            <button
              type="button"
              onClick={() => {
                setPendingEmail('');
                setResent(false);
              }}
            >
              Back to sign in
            </button>
          </p>
        </div>
      </div>
    );
  }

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

        {!isSetup && !isSignup && (
          <>
            <div className="login__divider"><span>or</span></div>
            <button type="button" className="login__sso" onClick={ssoSignIn} disabled={busy}>
              Sign in with SSO
            </button>
          </>
        )}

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
