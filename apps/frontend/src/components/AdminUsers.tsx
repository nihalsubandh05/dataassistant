import type { User, UserRole } from '@ttsr/shared';
import { useEffect, useState } from 'react';
import { createUser, listUsers } from '../api.js';

/** Admin-only panel: list users and provision new ones (email + password). */
export function AdminUsers({ onClose }: { onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listUsers().then(setUsers).catch(() => setUsers([]));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const created = await createUser({ email, password, role, ...(name ? { name } : {}) });
      setUsers((prev) => [...prev, created]);
      setMsg(`Created ${created.email}`);
      setEmail('');
      setPassword('');
      setName('');
      setRole('member');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3>Manage users</h3>
          <button type="button" className="modal__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form className="user-form" onSubmit={submit}>
          <p className="user-form__hint">Provision a user — they sign in with this email + password.</p>
          <div className="user-form__row">
            <input type="email" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            <input type="text" placeholder="name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="user-form__row">
            <input
              type="text"
              placeholder="temporary password (min 8)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={8}
              required
            />
            <select value={role} onChange={(e) => setRole(e.target.value as UserRole)}>
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
          </div>
          {error && <div className="login__error">{error}</div>}
          {msg && <div className="user-form__ok">{msg}</div>}
          <button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create user'}
          </button>
        </form>

        <div className="user-list">
          <h4>Users</h4>
          <ul>
            {users.map((u) => (
              <li key={u.id}>
                <span>{u.email}</span>
                <span className={`role-pill role-pill--${u.role}`}>{u.role}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
