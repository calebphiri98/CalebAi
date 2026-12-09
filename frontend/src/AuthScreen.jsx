import { useEffect, useRef, useState } from "react";

const GoogleMark = () => <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.6h11a9.4 9.4 0 0 1-4.1 6.2v5h6.7c3.9-3.6 6-8.8 6-14.8z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.7-5A12.3 12.3 0 0 1 12.5 28H5.6v5.2A20.5 20.5 0 0 0 24 44z"/><path fill="#FBBC05" d="M12.5 28a12 12 0 0 1 0-8V14.8H5.6a20 20 0 0 0 0 18.4z"/><path fill="#EA4335" d="M24 11.9c3 0 5.6 1 7.7 3l5.9-5.8A20 20 0 0 0 5.6 14.8l6.9 5.2A12 12 0 0 1 24 11.9z"/></svg>;

export default function AuthScreen({ mode, busy, error, exhausted, googleEnabled, onSubmit, onGoogle, onClose, onSwitch }) {
  const register = mode === "register";
  const [visible, setVisible] = useState(false);
  const formRef = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  useEffect(() => {
    setVisible(false);
    formRef.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [mode]);
  const handleKey = event => {
    if (event.key === "Escape" && !busy) onClose();
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled)'));
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  return <div className="auth-overlay account-overlay" onKeyDown={handleKey}>
    <section className="account-screen" role="dialog" aria-modal="true" aria-labelledby="account-heading">
      <header className="account-top"><span className="account-brand">Caleb AI</span><button className="account-close" type="button" aria-label="Close account screen" disabled={busy} onClick={onClose}>×</button></header>
      <div className="account-content">
        <div className="account-heading"><h2 id="account-heading">{register ? "Create an account" : "Welcome back"}</h2><p>{register ? "Your ideas, conversations and possibilities, in one place." : "Sign in to continue your conversations."}</p></div>
        {exhausted && <p className="account-notice">You have used your 15 free messages. Sign in to continue now, or return when your allowance refreshes.</p>}
        <form ref={formRef} key={mode} onSubmit={onSubmit} className="account-form">
          {register && <label className="account-field"><span>Full name</span><input name="name" placeholder="Enter your full name" autoComplete="name" required maxLength={100}/></label>}
          <label className="account-field"><span>Email address</span><input name="email" type="email" placeholder="Enter your email" autoComplete="email" required maxLength={254}/></label>
          <label className="account-field"><span>Password</span><div className="account-password"><input name="password" type={visible ? "text" : "password"} placeholder={register ? "At least 8 characters" : "Enter your password"} autoComplete={register ? "new-password" : "current-password"} required minLength={register ? 8 : 1} maxLength={128}/><button type="button" className="password-toggle" onClick={()=>setVisible(v=>!v)} aria-label={visible ? "Hide password" : "Show password"}>{visible ? "Hide" : "Show"}</button></div></label>
          {error && <p className="account-error" role="alert">{error}</p>}
          <button className="account-primary" disabled={busy} type="submit">{busy ? "Please wait…" : register ? "Create account" : "Sign in"}</button>
        </form>
        {googleEnabled && <><div className="account-separator"><span>or</span></div><button className="account-google" type="button" disabled={busy} onClick={onGoogle}><GoogleMark/>Continue with Google</button></>}
        <p className="account-switch">{register ? "Already have an account?" : "New to Caleb AI?"} <button type="button" disabled={busy} onClick={onSwitch}>{register ? "Sign in" : "Create an account"}</button></p>
      </div>
      <footer className="account-footer"><span>Caleb AI</span><button type="button" disabled={busy} onClick={onClose}>Back to chat</button></footer>
    </section>
  </div>;
}
