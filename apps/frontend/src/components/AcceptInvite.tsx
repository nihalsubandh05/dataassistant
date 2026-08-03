import type { User } from '@dataassistant/shared';
import { useState } from 'react';
import { acceptInvite } from '../api.js';

interface Props {
  token: string;
  onLoggedIn: (user: User) => void;
}

/** Landing page for /accept-invite?token=… — invitee sets a password and joins. */
export function AcceptInvite({ token, onLoggedIn }: Props) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!token) {
    return (
      <div className="login">
        <div className="login__card">
          <div className="login__brand">
            <span className="brand__mark" aria-hidden>
              ▦
            </span>
            <span>Data Assistant</span>
          </div>
          <h2>Invalid invitation</h2>
          <p className="login__hint">
            This invitation link is missing its token. Ask your administrator to send a new one.
          </p>
        </div>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await acceptInvite({ token, password, ...(name ? { name } : {}) });
      onLoggedIn(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login__card" onSubmit={submit}>
        <div className="login__brand">
          <span className="brand__mark" aria-hidden>
            ▦
          </span>
          <span>Data Assistant</span>
        </div>
        <h2>Accept your invitation</h2>
        <p className="login__hint">Set a password to join the workspace.</p>

        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jordan Lee" autoFocus />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 8 characters"
            minLength={8}
            required
          />
        </label>

        {error && <div className="login__error">{error}</div>}

        <button type="submit" disabled={busy}>
          {busy ? 'Joining…' : 'Join workspace'}
        </button>
      </form>
    </div>
  );
}
