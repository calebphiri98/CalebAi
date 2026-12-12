import { useEffect, useRef, useState } from 'react';
import { MemoryIcon, MoonIcon, PlusIcon, SunIcon } from './icons.jsx';

function MenuGlyph({ kind }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'more' && (
        <>
          <circle cx="5" cy="12" r="1" />
          <circle cx="12" cy="12" r="1" />
          <circle cx="19" cy="12" r="1" />
        </>
      )}
      {kind === 'share' && (
        <>
          <path d="M12 15V3m-4 4 4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
        </>
      )}
      {kind === 'admin' && (
        <>
          <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" />
          <path d="m9 12 2 2 4-4" />
        </>
      )}
    </svg>
  );
}

export default function MobileChatActions({
  account,
  hasChat,
  loading,
  factsCount,
  theme,
  onAccount,
  onShare,
  onMemory,
  onTheme,
  onAdmin,
  onNewChat,
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event) => {
      if (!wrapper.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const media = window.matchMedia('(max-width: 800px)');
    const resize = () => {
      if (!media.matches) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    media.addEventListener('change', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      media.removeEventListener('change', resize);
    };
  }, [open]);
  const select = (callback) => {
    setOpen(false);
    callback();
  };
  return (
    <div className="mobile-chat-actions" ref={wrapper}>
      <button
        type="button"
        className="mobile-account-button"
        disabled={loading}
        onClick={() => select(onAccount)}
      >
        {account ? 'Account' : 'Log in'}
      </button>
      <button
        type="button"
        ref={trigger}
        className="mobile-more-button"
        aria-label="More chat options"
        aria-expanded={open}
        aria-controls="mobile-chat-options"
        onClick={() => setOpen((value) => !value)}
      >
        <MenuGlyph kind="more" />
      </button>
      {open && (
        <div id="mobile-chat-options" className="mobile-chat-options" aria-label="Chat options">
          <span className="mobile-options-label">Chat</span>
          <button type="button" onClick={() => select(onNewChat)}>
            <PlusIcon size={20} />
            New chat
          </button>
          {hasChat && (
            <button type="button" disabled={loading} onClick={() => select(onShare)}>
              <MenuGlyph kind="share" />
              Share conversation
            </button>
          )}
          <button type="button" onClick={() => select(onMemory)}>
            <MemoryIcon size={20} />
            <span>Memory</span>
            <span className="mobile-options-count">{factsCount}</span>
          </button>
          <span className="mobile-options-label mobile-options-divider">Preferences</span>
          <button type="button" onClick={() => select(onTheme)}>
            {theme === 'dark' ? <SunIcon size={20} /> : <MoonIcon size={20} />}
            <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
          </button>
          {account?.role === 'admin' && (
            <button type="button" disabled={loading} onClick={() => select(onAdmin)}>
              <MenuGlyph kind="admin" />
              Administration
            </button>
          )}
        </div>
      )}
    </div>
  );
}
