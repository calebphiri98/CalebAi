import { useCallback, useEffect, useRef, useState } from 'react';
import { lazy, Suspense } from 'react';
const Markdown = lazy(() => import('./Markdown.jsx'));
const AdminDashboard = lazy(() => import('./AdminDashboard.jsx'));
import AccountSettings from './AccountSettings.jsx';
import AuthScreen from './AuthScreen.jsx';
import MobileChatActions from './MobileChatActions.jsx';
import { request, streamChat, setSession, resetGuest } from './api.js';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  MemoryIcon,
  MenuIcon,
  MicIcon,
  MoonIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  SpeakerIcon,
  StopIcon,
  SunIcon,
  ThumbIcon,
  TrashIcon,
} from './icons.jsx';
import './App.css';
import './AdminDashboard.css';
import './MobileChat.css';

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

const SUGGESTIONS = [
  'Help me plan my study week',
  'Explain a difficult concept in simple terms',
  'Give me honest feedback on this: ',
  'Help me debug my code',
];

const GROUP_ORDER = ['Today', 'Yesterday', 'Previous 7 days', 'Older'];

const GUEST_LIMIT = 15;
const MAX_IMAGES = 20;
const MAX_DOCUMENTS = 2;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'pptx', 'xlsx', 'txt', 'md', 'csv', 'json'];
const LEGACY_EXTENSIONS = ['doc', 'ppt', 'xls'];
const MAX_IMAGE_CHARS = 1400000;
const THUMB_SIDE = 256;
const IMAGE_ATTEMPTS = [
  [1024, 0.8],
  [900, 0.7],
  [768, 0.6],
];

const ImageIcon = ({ size = 20 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="3" y="3" width="18" height="18" rx="3" ry="3"></rect>
    <circle cx="9" cy="9" r="2"></circle>
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path>
  </svg>
);
const PaperclipIcon = ({ size = 20 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"></path>
  </svg>
);

const formatSize = (bytes) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
};

const readAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.slice(result.indexOf(',') + 1));
    };

    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });

const DocumentChip = ({ doc, onRemove }) => (
  <div className={`document-chip ${doc.kind}`} title={doc.name}>
    <span className="document-badge">{doc.kind.toUpperCase()}</span>

    <span className="document-meta">
      <span className="document-name">{doc.name}</span>
      <span className="document-size">
        {formatSize(doc.size)}
        {doc.truncated ? ' · partly read' : ''}
      </span>
    </span>

    {onRemove && (
      <button className="document-remove" onClick={onRemove} title="Remove file">
        <CloseIcon size={12} />
      </button>
    )}
  </div>
);

const loadImage = async (file) => {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file);
    } catch (error) {
      console.error('Bitmap error:', error);
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unsupported image'));
    };

    image.src = url;
  });
};

const drawScaled = (source, maxSide, quality) => {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');

  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));

  const context = canvas.getContext('2d');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  return canvas.toDataURL('image/jpeg', quality);
};

const prepareImage = async (file) => {
  const source = await loadImage(file);

  try {
    let data = '';

    for (const [side, quality] of IMAGE_ATTEMPTS) {
      const url = drawScaled(source, side, quality);
      data = url.slice(url.indexOf(',') + 1);

      if (data.length <= MAX_IMAGE_CHARS) break;
    }

    if (data.length > MAX_IMAGE_CHARS) {
      throw new Error('Image is too large');
    }

    return {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      mimeType: 'image/jpeg',
      data,
      thumb: drawScaled(source, THUMB_SIDE, 0.7),
    };
  } finally {
    if (source.close) source.close();
  }
};

const groupLabel = (iso) => {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const days = Math.round((startOfToday - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);

  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days <= 7) return 'Previous 7 days';
  return 'Older';
};

const hostname = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (error) {
    console.error('URL error:', error);
    return url;
  }
};

const plainText = (text) =>
  text
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#`>~|]/g, '');

const dropTrailingAi = (list) => {
  const copy = [...list];

  while (copy.length > 0 && copy[copy.length - 1].role === 'ai') {
    copy.pop();
  }

  return copy;
};

const getInitialTheme = () => {
  try {
    const saved = localStorage.getItem('caleb-ai-theme');

    if (saved === 'light' || saved === 'dark') return saved;
  } catch (error) {
    console.error('Theme error:', error);
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

function App() {
  const [account, setAccount] = useState(null);
  const [showAdmin, setShowAdmin] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [remaining, setRemaining] = useState(null);
  const [authMode, setAuthMode] = useState(null);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMessage, setAuthMessage] = useState('');
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [installHelp, setInstallHelp] = useState('');
  const linkToken = useRef(null);
  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    const token = params.get('reset_password') || params.get('verify_email');
    if (token) {
      linkToken.current = token;
      setAuthMode(params.has('reset_password') ? 'reset' : 'verify');
      history.replaceState(null, '', location.pathname + location.search);
    }
  }, []);
  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);
  const installApp = async () => {
    if (installPrompt) {
      try {
        await installPrompt.prompt();
        await installPrompt.userChoice;
      } catch {
        setInstallHelp('Use the browser menu to install Caleb AI.');
      } finally {
        setInstallPrompt(null);
      }
    } else {
      setInstallHelp(
        'Use your browser menu → Install app, or on iPhone use Safari → Share → Add to Home Screen.'
      );
    }
  };
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [shared, setShared] = useState(null);
  const sharedToken = new URLSearchParams(location.search).get('share');
  const [sharedError, setSharedError] = useState('');
  const [identityVersion, setIdentityVersion] = useState(0);
  const oauthCode = useRef(new URLSearchParams(location.search).get('google_code'));
  const oauthStarted = useRef(false);
  const [oauthPending, setOauthPending] = useState(!!oauthCode.current);
  const finishLogin = (data) => {
    setSession(data.token);
    setAccount(data.user);
    setRemaining(null);
    setAuthMode(null);
    setIdentityVersion((v) => v + 1);
  };
  const submitAuth = async (e) => {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget));
    setAuthBusy(true);
    setAuthError('');
    setAuthMessage('');
    try {
      if (authMode === 'reset' && form.password !== form.confirm)
        throw Error('Passwords do not match.');
      const mode =
        { forgot: 'forgot-password', reset: 'reset-password', verify: 'verify-email' }[authMode] ||
        authMode;
      if (authMode === 'reset' || authMode === 'verify') form.token = linkToken.current;
      const data = await request('/auth/' + mode, { method: 'POST', body: JSON.stringify(form) });
      if (authMode === 'forgot') {
        setAuthMessage(data.message);
        return;
      }
      if (authMode === 'reset') {
        linkToken.current = null;
        setSession(null);
        resetGuest();
        setAccount(null);
        setIdentityVersion((v) => v + 1);
        setAuthMode('login');
        setAuthMessage(data.message);
        return;
      }
      if (authMode === 'verify') {
        linkToken.current = null;
        setAuthMode(null);
        setIdentityVersion((v) => v + 1);
        showNotice(data.message);
        return;
      }
      finishLogin(data);
      if (authMode === 'register' && data.emailEnabled)
        showNotice(
          data.verificationSent
            ? 'Check your email to verify your account.'
            : 'Verification email could not be sent; retry in settings.'
        );
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setAuthBusy(false);
    }
  };
  const startGoogle = async () => {
    try {
      const d = await request('/auth/google/start', { method: 'POST' });
      location.assign(d.url);
    } catch (e) {
      setAuthError(e.message);
    }
  };
  const signOut = async () => {
    try {
      await request('/auth/logout', { method: 'POST' });
      setSession(null);
      resetGuest();
      setAccount(null);
      setShowSettings(false);
      setRemaining(GUEST_LIMIT);
      setIdentityVersion((v) => v + 1);
    } catch (e) {
      showNotice(e.message);
    }
  };
  const shareChat = async () => {
    if (!account) {
      setAuthMode('login');
      return;
    }
    if (
      !window.confirm(
        'Create a public read-only link containing the chat text? Anyone with the link can read it.'
      )
    )
      return;
    try {
      const d = await request(`/conversations/${activeId}/share`, { method: 'POST' });
      const url = new URL(location.pathname, location.origin);
      url.searchParams.set('share', d.token);
      setShareUrl(url.href);
    } catch (e) {
      showNotice(e.message);
    }
  };
  useEffect(() => {
    if (sharedToken) {
      request('/shares/' + encodeURIComponent(sharedToken))
        .then((d) => setShared(d.conversation))
        .catch((e) => setSharedError(e.message));
      return;
    }
    const params = new URLSearchParams(location.search);
    const code = oauthCode.current;
    const error = params.get('auth_error');
    if (code || error) {
      history.replaceState(null, '', location.pathname);
      if (error) {
        setAuthMode('login');
        setAuthError(error);
      }
      if (code && !oauthStarted.current) {
        oauthStarted.current = true;
        request('/auth/google/exchange', { method: 'POST', body: JSON.stringify({ code }) })
          .then(finishLogin)
          .catch((e) => {
            setAuthMode('login');
            setAuthError(e.message);
          })
          .finally(() => setOauthPending(false));
      }
    }
  }, []);

  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [facts, setFacts] = useState([]);
  const [input, setInput] = useState('');
  const [editId, setEditId] = useState(null);
  const [editText, setEditText] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [dragging, setDragging] = useState(false);
  const documentInputRef = useRef(null);
  const [processing, setProcessing] = useState(false);
  const guestCheckRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [showMemory, setShowMemory] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth > 800);
  const [search, setSearch] = useState('');
  const [newFact, setNewFact] = useState('');
  const [notice, setNotice] = useState('');
  const [theme, setTheme] = useState(getInitialTheme);

  const messagesRef = useRef(null);
  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const recognitionRef = useRef(null);
  const baseTextRef = useRef('');
  const abortRef = useRef(null);
  const stickRef = useRef(true);
  const loadingRef = useRef(false);
  const activeIdRef = useRef(null);
  const noticeTimerRef = useRef(null);
  const utteranceRef = useRef(null);

  const showNotice = useCallback((text) => {
    setNotice(text);
    clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(''), 4500);
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const data = await request('/conversations');
      setConversations(data.conversations);
    } catch (error) {
      console.error('Conversations error:', error);
    }
  }, []);

  const refreshMemory = useCallback(async () => {
    try {
      const data = await request('/memory');
      setFacts(data.facts);
    } catch (error) {
      console.error('Memory error:', error);
    }
  }, []);

  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;

    try {
      localStorage.setItem('caleb-ai-theme', theme);
    } catch (error) {
      console.error('Theme error:', error);
    }
  }, [theme]);

  useEffect(() => {
    const init = async () => {
      if (sharedToken || oauthPending) return;
      try {
        let me;
        try {
          me = await request('/auth/me');
        } catch (e) {
          if (e.status !== 401) throw e;
          setSession(null);
          resetGuest();
          me = await request('/auth/me');
        }
        setAccount(me.user);
        setRemaining(me.remaining);
        setGoogleEnabled(me.googleEnabled);
        setEmailEnabled(me.emailEnabled);
        setActiveId(null);
        setMessages([]);
        const [list, memory] = await Promise.all([request('/conversations'), request('/memory')]);

        setConversations(list.conversations);
        setFacts(memory.facts);

        if (list.conversations.length > 0) {
          const first = list.conversations[0];
          const data = await request(`/conversations/${first.id}`);

          setActiveId(first.id);
          setMessages(data.conversation.messages);
        }
      } catch (error) {
        console.error('Load error:', error);
        showNotice('You might be experiencing poor or slow network?');
      }
    };

    init();
  }, [showNotice, identityVersion, oauthPending]);

  useEffect(() => {
    if (stickRef.current) {
      const el = messagesRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [messages, status, loading]);

  useEffect(() => {
    if (sharedToken || oauthPending) return;
    let alive = true;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      request('/activity/heartbeat', { method: 'POST' }).catch(() => {});
      request('/activity/announcement')
        .then((d) => {
          if (alive) setAnnouncement(d.message);
        })
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 90000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [sharedToken, oauthPending, identityVersion]);
  useEffect(() => {
    if (account?.role !== 'admin') setShowAdmin(false);
  }, [account]);
  // The composer has a fixed height; long drafts scroll inside the textarea.
  useEffect(() => {
    if (account || sharedToken || oauthPending) return;
    let disposed = false;
    const refreshAllowance = async () => {
      if (loadingRef.current) return;
      try {
        const me = await request('/auth/me');
        if (!disposed && !loadingRef.current && !me.user) setRemaining(me.remaining);
      } catch {
        /* The chat endpoint remains authoritative. */
      }
    };
    window.addEventListener('focus', refreshAllowance);
    const timer = setInterval(refreshAllowance, 60000);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener('focus', refreshAllowance);
    };
  }, [account, sharedToken, oauthPending, identityVersion]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      recognitionRef.current?.abort();
      window.speechSynthesis?.cancel();
    };
  }, []);

  const handleScroll = () => {
    const element = messagesRef.current;

    if (!element) return;

    stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 140;
  };

  const stopGeneration = () => {
    abortRef.current?.abort();
  };

  const stopSpeaking = () => {
    utteranceRef.current = null;
    window.speechSynthesis?.cancel();
    setSpeakingId(null);
  };

  const addImages = async (fileList) => {
    const files = Array.from(fileList || []).filter((file) => file.type.startsWith('image/'));

    if (files.length === 0) {
      showNotice('Choose an image file.');
      return;
    }

    const room = MAX_IMAGES - attachments.length;

    if (room <= 0) {
      showNotice(`You can attach up to ${MAX_IMAGES} images.`);
      return;
    }

    if (files.length > room) {
      showNotice(`Only ${room} more image${room === 1 ? '' : 's'} can be added.`);
    }

    setProcessing(true);

    const prepared = [];

    for (const file of files.slice(0, room)) {
      try {
        prepared.push(await prepareImage(file));
      } catch (error) {
        console.error('Image error:', error);
        showNotice('Could not read that image. Try a JPG or PNG.');
      }
    }

    setAttachments((previous) => [...previous, ...prepared].slice(0, MAX_IMAGES));
    setProcessing(false);
  };

  const addDocuments = async (fileList) => {
    const files = Array.from(fileList || []);

    if (files.length === 0) return;

    const room = MAX_DOCUMENTS - documents.length;

    if (room <= 0) {
      showNotice(`You can attach up to ${MAX_DOCUMENTS} documents.`);
      return;
    }

    if (files.length > room) {
      showNotice(`Only ${room} more document${room === 1 ? '' : 's'} can be added.`);
    }

    const prepared = [];

    for (const file of files.slice(0, room)) {
      const extension = (file.name.split('.').pop() || '').toLowerCase();

      if (LEGACY_EXTENSIONS.includes(extension)) {
        showNotice(`"${file.name}" is an old Office format. Save it as PDF or DOCX first.`);
        continue;
      }

      if (!DOCUMENT_EXTENSIONS.includes(extension)) {
        showNotice(
          `"${file.name}" is not supported. Use PDF, DOCX, PPTX, XLSX, TXT, MD, CSV or JSON.`
        );
        continue;
      }

      if (file.size === 0) {
        showNotice(`"${file.name}" is empty.`);
        continue;
      }

      if (file.size > MAX_DOCUMENT_BYTES) {
        showNotice(`"${file.name}" is larger than 20 MB.`);
        continue;
      }

      try {
        prepared.push({
          id: `doc-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          name: file.name,
          kind: extension,
          size: file.size,
          data: await readAsBase64(file),
        });
      } catch (error) {
        console.error('Document error:', error);
        showNotice(`Could not read "${file.name}".`);
      }
    }

    if (prepared.length > 0) {
      setDocuments((previous) => [...previous, ...prepared].slice(0, MAX_DOCUMENTS));
    }
  };

  const removeDocument = (id) => {
    setDocuments((previous) => previous.filter((item) => item.id !== id));
  };

  const addFiles = (fileList) => {
    const all = Array.from(fileList || []);
    const pictures = all.filter((file) => file.type.startsWith('image/'));
    const others = all.filter((file) => !file.type.startsWith('image/'));

    if (pictures.length > 0) addImages(pictures);
    if (others.length > 0) addDocuments(others);
  };

  const handleDragOver = (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) {
      event.preventDefault();
      setDragging(true);
    }
  };

  const handleDragLeave = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setDragging(false);
    }
  };

  const handleDrop = (event) => {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer.files);
  };

  const removeAttachment = (id) => {
    setAttachments((previous) => previous.filter((item) => item.id !== id));
  };

  const handlePaste = (event) => {
    const files = Array.from(event.clipboardData?.files || []);

    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  };

  const startListening = () => {
    if (!SpeechRecognition) {
      showNotice('Voice input is not supported in this browser. Use Chrome or Edge.');
      return;
    }

    const recognition = new SpeechRecognition();

    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = true;

    baseTextRef.current = input.trim() ? `${input.trim()} ` : '';

    recognition.onresult = (event) => {
      let transcript = '';

      for (let index = 0; index < event.results.length; index += 1) {
        transcript += event.results[index][0].transcript;
      }

      setInput(baseTextRef.current + transcript);
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') {
        showNotice('Microphone access was blocked. Allow it in your browser settings.');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        showNotice(`Voice input error: ${event.error}`);
      }

      setListening(false);
    };

    recognition.onend = () => setListening(false);

    recognition.start();
    recognitionRef.current = recognition;
    setListening(true);
  };

  const stopListening = () => {
    recognitionRef.current?.stop();
    setListening(false);
  };

  const streamReply = async ({
    text,
    images = [],
    documents = [],
    regenerate = false,
    editMessageId = null,
  }) => {
    const controller = new AbortController();
    const stamp = Date.now();
    const draftId = `draft-${stamp}`;
    const localUserId = `local-${stamp}`;
    let conversationId = activeId;
    const messagesBeforeRegeneration = regenerate ? messages : null;
    let receivedMeta = false;
    let pendingText = '',
      flushTimer = null;

    abortRef.current = controller;
    loadingRef.current = true;
    stickRef.current = true;
    setLoading(true);
    setStatus('');

    setMessages((previous) => {
      const base = regenerate
        ? dropTrailingAi(previous).map((item) =>
            item.id === editMessageId ? { ...item, text } : item
          )
        : previous;
      const added = [];

      if (!regenerate) {
        added.push({
          id: localUserId,
          role: 'user',
          text,
          images: images.map((image) => ({ id: image.id, thumb: image.thumb })),
          documents: documents.map((doc) => ({
            id: doc.id,
            name: doc.name,
            kind: doc.kind,
            size: doc.size,
          })),
          feedback: null,
          local: true,
        });
      }

      added.push({
        id: draftId,
        role: 'ai',
        text: '',
        feedback: null,
        local: true,
        sources: [],
      });

      return [...base, ...added];
    });

    const updateDraft = (change) => {
      setMessages((previous) =>
        previous.map((item) => (item.id === draftId ? { ...item, ...change(item) } : item))
      );
    };

    const flushTokens = () => {
      if (flushTimer !== null) clearTimeout(flushTimer);
      flushTimer = null;
      const chunk = pendingText;
      pendingText = '';
      if (chunk) {
        setStatus('');
        updateDraft((item) => ({ text: item.text + chunk }));
      }
    };
    try {
      await streamChat({
        body: {
          conversationId,
          message: text,
          regenerate,
          editMessageId,
          images: regenerate
            ? []
            : images.map(({ mimeType, data, thumb }) => ({ mimeType, data, thumb })),
          documents: regenerate ? [] : documents.map(({ name, data }) => ({ name, data })),
        },
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'meta') {
            receivedMeta = true;
            conversationId = event.conversationId;
            setRemaining(event.remaining);
            setActiveId(event.conversationId);

            if (event.userMessage) {
              setMessages((previous) =>
                previous.map((item) => (item.id === localUserId ? event.userMessage : item))
              );
            }

            refreshConversations();
          } else if (event.type === 'status') {
            setStatus(event.text);
          } else if (event.type === 'sources') {
            updateDraft(() => ({ sources: event.sources }));
          } else if (event.type === 'token') {
            pendingText += event.text;
            if (flushTimer === null) flushTimer = setTimeout(flushTokens, 200);
          } else if (event.type === 'error') {
            showNotice(event.message);
          } else if (event.type === 'done') {
            flushTokens();
            if (event.replacementFailed && messagesBeforeRegeneration) {
              setMessages(messagesBeforeRegeneration);
              return;
            }
            setMessages((previous) =>
              event.message
                ? previous.map((item) => (item.id === draftId ? event.message : item))
                : previous.filter((item) => item.id !== draftId || item.text)
            );
          }
        },
      });
    } catch (error) {
      flushTokens();
      if (regenerate && messagesBeforeRegeneration) setMessages(messagesBeforeRegeneration);
      if (error.code === 'EMAIL_VERIFICATION_REQUIRED') {
        setShowSettings(true);
        if (!regenerate) {
          setInput(text);
          setAttachments(images);
          setDocuments(documents);
        }
      }
      if (!receivedMeta && !regenerate) {
        setMessages((prev) =>
          prev.filter((item) => item.id !== localUserId && item.id !== draftId)
        );
        setInput(text);
        setAttachments(images);
        setDocuments(documents);
      }
      if (error.code === 'LOGIN_REQUIRED') {
        setRemaining(0);
        setAuthError('');
        setAuthMode('login');
        if (!regenerate) {
          setInput(text);
          setAttachments(images);
          setDocuments(documents);
        }
        setMessages(
          (prev) =>
            messagesBeforeRegeneration ||
            prev.filter((item) => item.id !== localUserId && item.id !== draftId)
        );
      }
      if (error.name === 'AbortError') {
        setMessages((previous) =>
          previous
            .filter((item) => item.id !== draftId || item.text)
            .map((item) => (item.id === draftId ? { ...item, stopped: true } : item))
        );

        const savedId = conversationId;

        if (savedId) {
          setTimeout(async () => {
            if (loadingRef.current || activeIdRef.current !== savedId) return;

            try {
              const data = await request(`/conversations/${savedId}`);
              setMessages(data.conversation.messages);
            } catch (reloadError) {
              console.error('Reload error:', reloadError);
            }
          }, 700);
        }
      } else {
        console.error('Chat error:', error);

        showNotice(
          error.message === 'Failed to fetch'
            ? 'Could not reach Caleb AI. Is the backend running?'
            : error.message
        );

        setMessages((previous) => previous.filter((item) => item.id !== draftId || item.text));
      }
    } finally {
      flushTokens();
      if (abortRef.current === controller) {
        abortRef.current = null;
        loadingRef.current = false;
        setLoading(false);
        setStatus('');
      }

      refreshConversations();
      setTimeout(refreshConversations, 3500);
      setTimeout(refreshMemory, 4500);
    }
  };

  const maySendAsGuest = async () => {
    if (account || remaining !== 0) return true;
    if (guestCheckRef.current) return false;
    guestCheckRef.current = true;
    try {
      const me = await request('/auth/me');
      setRemaining(me.remaining);
      if (me.user || me.remaining > 0) return true;
      setAuthError('');
      setAuthMode('login');
      return false;
    } catch (error) {
      showNotice(error.message);
      return false;
    } finally {
      guestCheckRef.current = false;
    }
  };
  const sendMessage = async () => {
    const text = input.trim();
    if (
      (!text && attachments.length === 0 && documents.length === 0) ||
      loading ||
      loadingRef.current ||
      processing ||
      oauthPending ||
      guestCheckRef.current
    )
      return;
    if (!(await maySendAsGuest()) || loadingRef.current) return;
    if (listening) stopListening();
    const images = attachments;
    const docs = documents;
    setInput('');
    setAttachments([]);
    setDocuments([]);
    streamReply({ text, images, documents: docs });
  };
  const regenerate = async () => {
    if (loading || loadingRef.current || !activeId || guestCheckRef.current) return;
    if (!(await maySendAsGuest()) || loadingRef.current) return;
    streamReply({ text: '', regenerate: true });
  };

  const latestUserId = [...messages].reverse().find((item) => item.role === 'user')?.id;
  useEffect(() => {
    setEditId(null);
    setEditText('');
  }, [activeId]);
  const editLatest = async () => {
    const text = editText.trim();
    if (!text || text.length > 8000 || loadingRef.current || editId !== latestUserId) return;
    if (!(await maySendAsGuest()) || loadingRef.current) return;
    const id = editId;
    setEditId(null);
    setEditText('');
    streamReply({ text, regenerate: true, editMessageId: id });
  };
  const pickSuggestion = (text) => {
    setInput(text);
    textareaRef.current?.focus();
  };

  const giveFeedback = async (item, rating) => {
    const next = item.feedback === rating ? null : rating;
    const previousRating = item.feedback;

    setMessages((previous) =>
      previous.map((entry) => (entry.id === item.id ? { ...entry, feedback: next } : entry))
    );

    try {
      await request('/feedback', {
        method: 'POST',
        body: JSON.stringify({
          conversationId: activeId,
          messageId: item.id,
          rating: next,
        }),
      });
    } catch (error) {
      console.error('Feedback error:', error);

      setMessages((previous) =>
        previous.map((entry) =>
          entry.id === item.id ? { ...entry, feedback: previousRating } : entry
        )
      );

      showNotice('Could not save feedback.');
    }
  };

  const copyMessage = async (item) => {
    try {
      await navigator.clipboard.writeText(item.text);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch (error) {
      console.error('Copy error:', error);
      showNotice('Could not copy the message.');
    }
  };

  const speak = (item) => {
    if (!('speechSynthesis' in window)) {
      showNotice('Read aloud is not supported in this browser.');
      return;
    }

    if (speakingId === item.id) {
      stopSpeaking();
      return;
    }

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(plainText(item.text));

    const finish = () => {
      if (utteranceRef.current === utterance) {
        utteranceRef.current = null;
        setSpeakingId(null);
      }
    };

    utterance.onend = finish;
    utterance.onerror = finish;

    utteranceRef.current = utterance;
    setSpeakingId(item.id);
    window.speechSynthesis.speak(utterance);
  };

  const closeSidebarOnMobile = () => {
    if (window.innerWidth <= 800) setSidebarOpen(false);
  };

  const startNewChat = () => {
    stopGeneration();
    stopSpeaking();
    setActiveId(null);
    setMessages([]);
    setAttachments([]);
    setDocuments([]);
    stickRef.current = true;
    textareaRef.current?.focus();
    closeSidebarOnMobile();
  };

  const openConversation = async (id) => {
    if (id === activeId) {
      closeSidebarOnMobile();
      return;
    }

    stopGeneration();
    stopSpeaking();

    try {
      const data = await request(`/conversations/${id}`);

      setActiveId(id);
      setMessages(data.conversation.messages);
      stickRef.current = true;
    } catch (error) {
      console.error('Open error:', error);
      showNotice('Could not open that chat.');
    }

    closeSidebarOnMobile();
  };

  const renameConversation = async (conversation) => {
    const title = window.prompt('Rename chat', conversation.title);

    if (!title || !title.trim()) return;

    try {
      await request(`/conversations/${conversation.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: title.trim() }),
      });

      setConversations((previous) =>
        previous.map((item) =>
          item.id === conversation.id ? { ...item, title: title.trim() } : item
        )
      );
    } catch (error) {
      console.error('Rename error:', error);
      showNotice('Could not rename the chat.');
    }
  };

  const deleteConversation = async (conversation) => {
    if (!window.confirm(`Delete "${conversation.title}"?`)) return;

    try {
      await request(`/conversations/${conversation.id}`, { method: 'DELETE' });

      if (conversation.id === activeId) {
        stopGeneration();
        stopSpeaking();
        setActiveId(null);
        setMessages([]);
      }

      setConversations((previous) => previous.filter((item) => item.id !== conversation.id));
    } catch (error) {
      console.error('Delete error:', error);
      showNotice('Could not delete the chat.');
    }
  };

  const addFact = async () => {
    const text = newFact.trim();

    if (!text) return;

    try {
      const data = await request('/memory', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });

      setFacts(data.facts);
      setNewFact('');
    } catch (error) {
      console.error('Add memory error:', error);
      showNotice('Could not save that memory.');
    }
  };

  const deleteFact = async (id) => {
    try {
      await request(`/memory/${id}`, { method: 'DELETE' });
      setFacts((previous) => previous.filter((fact) => fact.id !== id));
    } catch (error) {
      console.error('Delete memory error:', error);
      showNotice('Could not delete that memory.');
    }
  };

  const clearMemory = async () => {
    if (!window.confirm('Delete everything Caleb AI remembers about you?')) return;

    try {
      await request('/memory', { method: 'DELETE' });
      setFacts([]);
    } catch (error) {
      console.error('Clear memory error:', error);
      showNotice('Could not clear memory.');
    }
  };

  const filtered = conversations.filter((item) =>
    item.title.toLowerCase().includes(search.trim().toLowerCase())
  );

  const groups = GROUP_ORDER.map((label) => ({
    label,
    items: filtered.filter((item) => groupLabel(item.updatedAt) === label),
  })).filter((group) => group.items.length > 0);

  const activeTitle = conversations.find((item) => item.id === activeId)?.title || 'New chat';

  const canSend =
    !oauthPending &&
    !loading &&
    !processing &&
    (input.trim() || attachments.length > 0 || documents.length > 0);

  if (sharedToken)
    return (
      <main className="shared-view">
        <a href={location.pathname}>Open Caleb AI</a>
        <h1>{shared?.title || 'Shared conversation'}</h1>
        <p>Read-only text snapshot</p>
        {sharedError ||
          (!shared
            ? 'Loading shared chat…'
            : shared.messages.map((m, i) => (
                <article key={i}>
                  <strong>{m.role === 'ai' ? 'Caleb AI' : 'User'}</strong>
                  <Suspense fallback={<div className="stream-plain">{m.text}</div>}>
                    <Markdown text={m.text || ''} />
                  </Suspense>
                </article>
              )))}
      </main>
    );
  return (
    <div className="app">
      {sidebarOpen && <div className="backdrop" onClick={() => setSidebarOpen(false)}></div>}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-top">
          <button className="header-button install-app" onClick={installApp}>
            Install app
          </button>
          {installHelp && <p className="settings-muted">{installHelp}</p>}
          <button className="new-chat" onClick={startNewChat}>
            <PlusIcon /> New chat
          </button>

          <input
            className="sidebar-search"
            type="text"
            placeholder="Search chats"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <nav className="conversation-list">
          {conversations.length === 0 && (
            <p className="sidebar-empty">No chats yet. Start one below.</p>
          )}

          {conversations.length > 0 && groups.length === 0 && (
            <p className="sidebar-empty">No chats match your search.</p>
          )}

          {groups.map((group) => (
            <div key={group.label} className="conversation-group">
              <h3>{group.label}</h3>

              {group.items.map((conversation) => (
                <div
                  key={conversation.id}
                  className={`conversation-item ${conversation.id === activeId ? 'active' : ''}`}
                  onClick={() => openConversation(conversation.id)}
                >
                  <span className="conversation-title">{conversation.title}</span>

                  <span className="conversation-actions">
                    <button
                      title="Rename"
                      onClick={(event) => {
                        event.stopPropagation();
                        renameConversation(conversation);
                      }}
                    >
                      <PencilIcon size={14} />
                    </button>
                    <button
                      title="Delete"
                      onClick={(event) => {
                        event.stopPropagation();
                        deleteConversation(conversation);
                      }}
                    >
                      <TrashIcon size={14} />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <section className="chat">
        <header className="chat-header">
          <div className="header-left">
            <button
              className="ghost-button"
              onClick={() => setSidebarOpen((open) => !open)}
              title="Toggle sidebar"
              aria-label="Toggle chat history"
              aria-expanded={sidebarOpen}
            >
              <MenuIcon />
            </button>

            <div className="header-title">
              <h1>{activeTitle}</h1>
              <p>Caleb AI</p>
            </div>
            <div className="mobile-header-title">
              <h1>Caleb AI</h1>
              <p title={activeTitle}>{activeTitle}</p>
            </div>
          </div>

          <div className="header-actions">
            {account?.role === 'admin' && (
              <button
                className="header-button"
                disabled={loading}
                onClick={() => setShowAdmin(true)}
              >
                Admin
              </button>
            )}
            {activeId && (
              <button className="header-button" disabled={loading} onClick={shareChat}>
                Share
              </button>
            )}
            <button
              className="header-button"
              disabled={loading}
              onClick={() => (account ? setShowSettings(true) : setAuthMode('login'))}
            >
              {account ? 'Account' : 'Log in'}
            </button>
            <button className="header-button" onClick={() => setShowMemory(true)}>
              <MemoryIcon size={16} /> Memory ({facts.length})
            </button>

            <button
              className="ghost-button"
              onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
              title="Switch theme"
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
          </div>
          <MobileChatActions
            account={account}
            hasChat={Boolean(activeId)}
            loading={loading}
            factsCount={facts.length}
            theme={theme}
            onAccount={() => (account ? setShowSettings(true) : setAuthMode('login'))}
            onShare={shareChat}
            onMemory={() => setShowMemory(true)}
            onTheme={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
            onAdmin={() => setShowAdmin(true)}
            onNewChat={startNewChat}
          />
        </header>
        {announcement && (
          <div className="caleb-announcement" role="status">
            {announcement}
          </div>
        )}

        <main className="messages" ref={messagesRef} onScroll={handleScroll}>
          <div className="thread">
            {messages.length === 0 && (
              <div className="welcome">
                <h2>Hello, I am Caleb AI</h2>
                <p>
                  Ask me about your studies, code, writing, plans or what is happening in the world
                  today. Type, tap the mic to talk, or attach an image for me to look at.
                </p>

                <div className="suggestions">
                  {SUGGESTIONS.map((suggestion) => (
                    <button key={suggestion} onClick={() => pickSuggestion(suggestion)}>
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((item, index) => {
              const isLast = index === messages.length - 1;
              const streaming = loading && isLast && item.role === 'ai';

              return (
                <div key={item.id} className={`message-row ${item.role}`}>
                  <div className="message-wrap">
                    <div className="message">
                      {item.role === 'ai' ? (
                        item.text ? (
                          streaming ? (
                            <div className="stream-plain">{item.text}</div>
                          ) : (
                            <Suspense fallback={<div className="stream-plain">{item.text}</div>}>
                              <Markdown text={item.text} />
                            </Suspense>
                          )
                        ) : (
                          <div className="typing">
                            <span></span>
                            <span></span>
                            <span></span>
                            <em title={status || 'Caleb AI is typing'}>
                              {status || 'Caleb AI is typing…'}
                            </em>
                          </div>
                        )
                      ) : (
                        <>
                          {item.images && item.images.length > 0 && (
                            <div className="message-images">
                              {item.images.map((image) => (
                                <img key={image.id} src={image.thumb} alt="Attached" />
                              ))}
                            </div>
                          )}

                          {item.documents && item.documents.length > 0 && (
                            <div className="message-documents">
                              {item.documents.map((doc) => (
                                <DocumentChip key={doc.id} doc={doc} />
                              ))}
                            </div>
                          )}

                          {editId === item.id ? (
                            <div className="message-editor">
                              <textarea
                                aria-label="Edit message"
                                value={editText}
                                maxLength={8000}
                                onChange={(e) => setEditText(e.target.value)}
                              />
                              <div>
                                <button onClick={() => setEditId(null)}>Cancel</button>
                                <button disabled={!editText.trim() || loading} onClick={editLatest}>
                                  Save & resend
                                </button>
                              </div>
                            </div>
                          ) : (
                            item.text && <span className="plain-text">{item.text}</span>
                          )}
                        </>
                      )}
                    </div>

                    {item.role === 'user' &&
                      item.id === latestUserId &&
                      !item.local &&
                      !loading &&
                      editId !== item.id && (
                        <div className="actions user-actions">
                          <button
                            title="Edit latest message"
                            aria-label="Edit latest message"
                            onClick={() => {
                              setEditId(item.id);
                              setEditText(item.text || '');
                            }}
                          >
                            <PencilIcon />
                          </button>
                          {isLast && (
                            <button
                              title="Retry response"
                              aria-label="Retry response"
                              onClick={regenerate}
                            >
                              <RefreshIcon />
                            </button>
                          )}
                        </div>
                      )}
                    {item.role === 'ai' && item.sources && item.sources.length > 0 && (
                      <div className="sources">
                        {item.sources.map((source, sourceIndex) => (
                          <a
                            key={sourceIndex}
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={source.title}
                          >
                            {hostname(source.url)}
                          </a>
                        ))}
                      </div>
                    )}

                    {item.role === 'ai' && item.text && !streaming && (
                      <div className="actions">
                        <button onClick={() => copyMessage(item)} title="Copy">
                          {copiedId === item.id ? <CheckIcon /> : <CopyIcon />}
                        </button>

                        <button
                          className={speakingId === item.id ? 'active' : ''}
                          onClick={() => speak(item)}
                          title="Read aloud"
                        >
                          <SpeakerIcon />
                        </button>

                        {!item.local && (
                          <>
                            <button
                              className={item.feedback === 'up' ? 'active' : ''}
                              onClick={() => giveFeedback(item, 'up')}
                              title="Good response"
                            >
                              <ThumbIcon />
                            </button>

                            <button
                              className={item.feedback === 'down' ? 'active' : ''}
                              onClick={() => giveFeedback(item, 'down')}
                              title="Bad response"
                            >
                              <ThumbIcon down />
                            </button>
                          </>
                        )}

                        {isLast && !loading && !item.local && (
                          <button onClick={regenerate} title="Regenerate response">
                            <RefreshIcon />
                          </button>
                        )}

                        {item.stopped && <span className="stopped">Stopped</span>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            <div ref={bottomRef}></div>
          </div>
        </main>

        {notice && <div className="notice">{notice}</div>}

        <div
          className={`composer ${dragging ? 'dragging' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {(attachments.length > 0 || documents.length > 0 || processing) && (
            <div className="attachments">
              {attachments.map((attachment) => (
                <div key={attachment.id} className="attachment">
                  <img src={attachment.thumb} alt="Attachment preview" />
                  <button onClick={() => removeAttachment(attachment.id)} title="Remove image">
                    <CloseIcon size={12} />
                  </button>
                </div>
              ))}

              {documents.map((doc) => (
                <DocumentChip key={doc.id} doc={doc} onRemove={() => removeDocument(doc.id)} />
              ))}

              {processing && (
                <div className="attachment processing">
                  <span className="attachment-spinner"></span>
                </div>
              )}
            </div>
          )}

          <div className="composer-box">
            <button
              className={`icon-button mic ${listening ? 'listening' : ''}`}
              onClick={listening ? stopListening : startListening}
              title={listening ? 'Stop listening' : 'Speak'}
            >
              <MicIcon />
            </button>

            <button
              className="icon-button attach"
              onClick={() => fileInputRef.current?.click()}
              disabled={processing || attachments.length >= MAX_IMAGES}
              title="Attach an image"
            >
              <ImageIcon />
            </button>

            <button
              className="icon-button attach"
              onClick={() => documentInputRef.current?.click()}
              disabled={processing || documents.length >= MAX_DOCUMENTS}
              title="Attach a document"
            >
              <PaperclipIcon />
            </button>

            <input
              ref={documentInputRef}
              type="file"
              accept=".pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.json"
              multiple
              hidden
              onChange={(event) => {
                addDocuments(event.target.files);
                event.target.value = '';
              }}
            />

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(event) => {
                addImages(event.target.files);
                event.target.value = '';
              }}
            />

            <textarea
              ref={textareaRef}
              rows={1}
              placeholder={
                listening
                  ? 'Listening...'
                  : loading
                    ? 'Write your next message…'
                    : 'Ask Caleb AI anything...'
              }
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onPaste={handlePaste}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  sendMessage();
                }
              }}
            />

            {loading ? (
              <button className="icon-button stop" onClick={stopGeneration} title="Stop generating">
                <StopIcon />
              </button>
            ) : (
              <button
                className="icon-button send"
                onClick={sendMessage}
                disabled={!canSend}
                title={loading ? 'Wait for the reply to finish' : 'Send'}
              >
                <SendIcon />
              </button>
            )}
          </div>

          <div className="composer-hint" aria-live="polite">
            {!account && remaining !== null && (
              <span className="guest-hint">
                {remaining > 0 ? (
                  `${remaining} free messages remaining`
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthError('');
                      setAuthMode('login');
                    }}
                  >
                    Sign in to continue
                  </button>
                )}
              </span>
            )}
            <span
              className="composer-status"
              title={
                loading
                  ? 'Caleb AI is typing; your draft is safe'
                  : 'Enter to send, Shift+Enter for a new line'
              }
            >
              {loading ? (
                'Caleb AI is typing…'
              ) : (
                <span className="keyboard-hint">Enter to send · Shift+Enter for a new line</span>
              )}
            </span>
          </div>
        </div>

        {showAdmin && account?.role === 'admin' && (
          <Suspense fallback={<div className="auth-overlay">Loading administration…</div>}>
            <AdminDashboard onClose={() => setShowAdmin(false)} />
          </Suspense>
        )}
        {authMode && (
          <AuthScreen
            mode={authMode}
            busy={authBusy}
            error={authError}
            exhausted={remaining === 0}
            googleEnabled={googleEnabled}
            onSubmit={submitAuth}
            onGoogle={startGoogle}
            message={authMessage}
            emailEnabled={emailEnabled}
            onForgot={() => {
              setAuthMode('forgot');
              setAuthError('');
              setAuthMessage('');
            }}
            onClose={() => {
              setAuthMode(null);
              setAuthError('');
              setAuthMessage('');
            }}
            onSwitch={() => {
              setAuthMode(authMode === 'login' ? 'register' : 'login');
              setAuthError('');
              setAuthMessage('');
            }}
          />
        )}
        {showSettings && account && (
          <AccountSettings
            account={account}
            emailEnabled={emailEnabled}
            onAccount={setAccount}
            onClose={() => setShowSettings(false)}
            onSignOut={signOut}
            install={installApp}
            installHelp={installHelp}
          />
        )}
        {shareUrl && (
          <div className="auth-overlay">
            <div className="auth-card">
              <h2>Share conversation</h2>
              <p>
                Anyone with the link can read the text snapshot. Attachments and memory are
                excluded.
              </p>
              <input readOnly value={shareUrl} onFocus={(e) => e.target.select()} />
              <button
                onClick={() =>
                  navigator.clipboard
                    .writeText(shareUrl)
                    .then(() => showNotice('Link copied'))
                    .catch(() => showNotice('Select and copy the link manually'))
                }
              >
                Copy link
              </button>
              <button
                onClick={async () => {
                  try {
                    await request(`/conversations/${activeId}/share`, { method: 'DELETE' });
                    setShareUrl('');
                    showNotice('Shared links revoked');
                  } catch (e) {
                    showNotice(e.message);
                  }
                }}
              >
                Revoke all links for this chat
              </button>
              <button onClick={() => setShareUrl('')}>Close</button>
            </div>
          </div>
        )}
        {showMemory && (
          <aside className="memory-panel">
            <div className="memory-header">
              <h2>What I remember</h2>
              <button className="ghost-button" onClick={() => setShowMemory(false)}>
                <CloseIcon />
              </button>
            </div>

            <div className="memory-add">
              <input
                type="text"
                placeholder="Add something to remember"
                value={newFact}
                onChange={(event) => setNewFact(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') addFact();
                }}
              />
              <button onClick={addFact} disabled={!newFact.trim()}>
                Add
              </button>
            </div>

            <div className="memory-list">
              {facts.length === 0 && (
                <p className="memory-empty">
                  Nothing yet. Tell me about yourself, your studies or your projects and I will
                  remember it.
                </p>
              )}

              {facts.map((fact) => (
                <div key={fact.id} className="memory-item">
                  <span>{fact.text}</span>
                  <button onClick={() => deleteFact(fact.id)} title="Forget this">
                    <CloseIcon size={14} />
                  </button>
                </div>
              ))}
            </div>

            {facts.length > 0 && (
              <button className="memory-clear" onClick={clearMemory}>
                Forget everything
              </button>
            )}
          </aside>
        )}
      </section>
    </div>
  );
}

export default App;
