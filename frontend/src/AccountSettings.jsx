import { useState, useEffect, useRef } from 'react';
import { request } from './api.js';

export default function AccountSettings({
  account,
  emailEnabled,
  onAccount,
  onClose,
  onSignOut,
  install,
  installHelp,
}) {
  const [name, setName] = useState(account.name);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const dialog = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => previous?.focus?.();
  }, []);
  const run = async (task) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setError(false);
    try {
      await task();
    } catch (e) {
      setError(true);
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
  const post = (path, body) =>
    request('/auth/' + path, { method: 'POST', body: JSON.stringify(body || {}) });
  const changeName = (e) => {
    e.preventDefault();
    run(async () => {
      const result = await request('/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      onAccount(result.user);
      setMessage('Profile saved.');
    });
  };
  const changePassword = (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    if (data.password !== data.confirm) {
      setError(true);
      setMessage('The new passwords do not match.');
      return;
    }
    run(async () => {
      const r = await post('change-password', {
        currentPassword: data.currentPassword,
        password: data.password,
      });
      form.reset();
      setMessage(r.message);
    });
  };
  const keydown = (e) => {
    if (e.key === 'Escape' && !busy) onClose();
    if (e.key !== 'Tab') return;
    const all = [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled)')];
    if (e.shiftKey && document.activeElement === all[0]) {
      e.preventDefault();
      all.at(-1)?.focus();
    } else if (!e.shiftKey && document.activeElement === all.at(-1)) {
      e.preventDefault();
      all[0]?.focus();
    }
  };
  return (
    <div className="auth-overlay" onKeyDown={keydown}>
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="settings-card"
      >
        <header>
          <div>
            <span className="settings-kicker">CALEB AI / ACCOUNT</span>
            <h2 id="settings-title">Account settings</h2>
          </div>
          <button
            className="account-close"
            disabled={busy}
            onClick={onClose}
            aria-label="Close settings"
          >
            ×
          </button>
        </header>
        <form onSubmit={changeName} className="settings-section">
          <h3>Profile</h3>
          <label className="account-field">
            <span>Full name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
              autoComplete="name"
            />
          </label>
          <label className="account-field">
            <span>Email address</span>
            <input value={account.email} readOnly type="email" />
          </label>
          <p className="settings-muted">
            {account.emailVerified ? 'Email verified' : 'Email not verified'} ·{' '}
            {account.googleAccount ? 'Google account' : 'Email and password account'}
          </p>
          <button
            type="submit"
            className="account-primary"
            disabled={busy || name.trim() === account.name}
          >
            Save profile
          </button>
          {!account.emailVerified && (
            <button
              type="button"
              className="settings-secondary"
              disabled={busy || !emailEnabled}
              onClick={() =>
                run(async () => setMessage((await post('resend-verification')).message))
              }
            >
              {emailEnabled ? 'Send verification email' : 'Email delivery not configured'}
            </button>
          )}
        </form>
        <section className="settings-section">
          <h3>Security</h3>
          {account.hasPassword ? (
            <form className="settings-fields" onSubmit={changePassword}>
              <label className="account-field">
                <span>Current password</span>
                <input
                  name="currentPassword"
                  type="password"
                  required
                  maxLength={128}
                  autoComplete="current-password"
                />
              </label>
              <label className="account-field">
                <span>New password</span>
                <input
                  name="password"
                  type="password"
                  minLength={8}
                  maxLength={128}
                  required
                  autoComplete="new-password"
                />
              </label>
              <label className="account-field">
                <span>Confirm new password</span>
                <input
                  name="confirm"
                  type="password"
                  minLength={8}
                  maxLength={128}
                  required
                  autoComplete="new-password"
                />
              </label>
              <button type="submit" className="account-primary" disabled={busy}>
                Change password
              </button>
            </form>
          ) : (
            <p className="settings-muted">Manage your password through your Google account.</p>
          )}
          <button
            className="settings-secondary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (window.confirm('Sign out of all other devices?'))
                  setMessage((await post('logout-others')).message);
              })
            }
          >
            Sign out other devices
          </button>
        </section>
        <section className="settings-section">
          <h3>Install Caleb AI</h3>
          <button className="settings-secondary" type="button" onClick={install}>
            Install app
          </button>
          {installHelp && <p className="settings-muted">{installHelp}</p>}
        </section>
        {message && (
          <p className={error ? 'account-error' : 'settings-message'} role="status">
            {message}
          </p>
        )}
        <button className="settings-secondary" type="button" disabled={busy} onClick={onSignOut}>
          Sign out
        </button>
      </section>
    </div>
  );
}
