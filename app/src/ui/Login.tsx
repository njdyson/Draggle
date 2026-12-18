import { useState } from 'react';
import { login } from '../store';

export function Login() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          if (mode === 'register' && password !== confirm) return setError('Passwords do not match.');
          setBusy(true);
          try {
            await login(email.trim(), password, mode === 'register');
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Sign in failed');
          } finally {
            setBusy(false);
          }
        }}
      >
        <img className="login-logo" src="/favicon.svg" alt="" width="56" height="56" />
        <h1>Draggle</h1>
        <input type="email" placeholder="Email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input
          type="password"
          placeholder="Password"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        {mode === 'register' && (
          <input type="password" placeholder="Confirm password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        )}
        {error && <div className="error">{error}</div>}
        <button type="submit" disabled={busy}>
          {mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        <button type="button" className="link" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Create an account' : 'I already have an account'}
        </button>
      </form>
    </div>
  );
}
