import { useEffect, useState } from 'react';
import { request } from './api.js';
import './AdminDashboard.css';
const n = (value) => (value == null ? '—' : Number(value).toLocaleString());
const seconds = (value) => (value == null ? '—' : `${(value / 1000).toFixed(1)} s`);
const stamp = (value) => (value ? new Date(value).toLocaleString() : '—');
export default function AdminDashboard({ onClose }) {
  const [tab, setTab] = useState('Overview'),
    [data, setData] = useState(null),
    [users, setUsers] = useState(null),
    [events, setEvents] = useState(null),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [page, setPage] = useState(1),
    [notice, setNotice] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    setError('');
    setBusy(true);
    const path =
      tab === 'Users'
        ? `/admin/users?search=${encodeURIComponent(filter)}&page=${page}`
        : tab === 'Audit log'
          ? '/admin/audit'
          : '/admin/overview';
    request(path)
      .then((d) => {
        if (!alive) return;
        if (tab === 'Users') setUsers(d);
        else if (tab === 'Audit log') setEvents(d.events);
        else {
          setData(d);
          if (tab === 'Announcements') setNotice(d.announcement);
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [tab, filter, page, revision]);
  const action = async (path, body) => {
    setBusy(true);
    setError('');
    try {
      await request(path, { method: 'PATCH', body: JSON.stringify(body) });
      setRevision((v) => v + 1);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  const c = data?.counts || {},
    u = data?.usage || {};
  const metrics = [
    ['Registered accounts', c.users],
    ['Recently active accounts', c.active_accounts],
    ['Recently active guests', c.active_guests],
    ['Conversations', c.conversations],
    ['Stored messages', c.messages],
    ['Suspended accounts', c.suspended],
  ];
  return (
    <section className="admin-shell" aria-label="Administrator dashboard">
      <header className="admin-top">
        <div>
          <span className="admin-kicker">CALEB AI / ADMINISTRATION</span>
          <h1>Platform dashboard</h1>
        </div>
        <button onClick={onClose}>Back to chat</button>
      </header>
      <div className="admin-layout">
        <nav className="admin-nav" aria-label="Admin sections">
          {[
            'Overview',
            'Users',
            'AI usage',
            'Security & email',
            'Announcements',
            'Audit log',
            'Configuration',
          ].map((t) => (
            <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        <main className="admin-content">
          <div className="admin-section-title">
            <div>
              <h2>{tab}</h2>
              <p>Administrator access only</p>
            </div>
            <button disabled={busy} onClick={() => setRevision((v) => v + 1)}>
              Refresh
            </button>
          </div>
          {error && (
            <p className="admin-error" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p className="admin-muted" role="status">
              Loading…
            </p>
          )}
          {tab === 'Overview' && data && (
            <>
              <div className="admin-cards">
                {metrics.map(([label, value]) => (
                  <div className="admin-card" key={label}>
                    <span>{label}</span>
                    <strong>{n(value)}</strong>
                  </div>
                ))}
              </div>
              <p className="admin-muted">
                Activity means a visible app tab reported presence during the last five minutes.
                Counts are approximate, not unique people. Refresh to update.
              </p>
              <h3>AI activity · last 24 hours</h3>
              <div className="admin-cards">
                {[
                  ['Chat requests', u.requests],
                  ['Completed', u.completed],
                  ['Failed', u.failed],
                  ['Stopped', u.stopped],
                  ['Image inputs', u.images],
                  ['Document inputs', u.documents],
                ].map(([label, value]) => (
                  <div className="admin-card" key={label}>
                    <span>{label}</span>
                    <strong>{n(value)}</strong>
                  </div>
                ))}
              </div>
              <p className="admin-muted">
                Metrics start with this upgrade. Existing conversations and messages are counted
                from the database.
              </p>
              <h3>Response feedback</h3>
              <div className="admin-cards">
                {data.feedback.length ? (
                  data.feedback.map((f) => (
                    <div className="admin-card" key={f.feedback}>
                      <span>{f.feedback}</span>
                      <strong>{n(f.count)}</strong>
                    </div>
                  ))
                ) : (
                  <p>No feedback recorded.</p>
                )}
              </div>
            </>
          )}
          {tab === 'Users' && (
            <>
              <form
                className="admin-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  setFilter(search.trim());
                  setRevision((v) => v + 1);
                }}
              >
                <input
                  aria-label="Search users"
                  placeholder="Search name or email"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button disabled={busy}>Search</button>
              </form>
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th>Email</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users?.users.map((a) => (
                      <tr key={a.id}>
                        <td>{a.name}</td>
                        <td>
                          {a.email}
                          <small>{a.verified ? 'Verified' : 'Unverified'}</small>
                        </td>
                        <td>{a.role === 'admin' ? 'Administrator' : 'User'}</td>
                        <td>{a.suspended_at ? 'Suspended' : 'Active'}</td>
                        <td>
                          {a.protected ? (
                            'Protected'
                          ) : (
                            <button
                              disabled={busy}
                              onClick={() => {
                                const suspended = !a.suspended_at;
                                if (
                                  window.confirm(
                                    `${suspended ? 'Suspend' : 'Reactivate'} ${a.email}?${suspended ? ' Existing sessions will be revoked.' : ''}`
                                  )
                                )
                                  action(`/admin/users/${a.id}/status`, { suspended });
                              }}
                            >
                              {a.suspended_at ? 'Reactivate' : 'Suspend'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {users && !users.users.length && <p>No matching accounts.</p>}
              </div>
              <div className="admin-pager">
                <button disabled={busy || page === 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </button>
                <span>Page {page}</span>
                <button disabled={busy || !users?.hasMore} onClick={() => setPage((p) => p + 1)}>
                  Next
                </button>
              </div>
            </>
          )}
          {tab === 'AI usage' && data && (
            <>
              <p className="admin-muted">
                Last 24 hours · accepted chat generation attempts only, including edit and
                regenerate. Image and document counts are current-prompt inputs, not proof each
                attachment was understood.
              </p>
              <div className="admin-cards">
                {[
                  ['Requests', n(u.requests)],
                  ['Mean response duration', seconds(u.avg_ms)],
                  ['Mean first token', seconds(u.first_token_ms)],
                  ['Provider 429 failures', n(u.provider_429)],
                  ['Completed', n(u.completed)],
                  ['Failed', n(u.failed)],
                ].map(([label, value]) => (
                  <div className="admin-card" key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </div>
                ))}
              </div>
              <h3>Last opened model per request</h3>
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th>Requests</th>
                      <th>Failures</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.models.map((m) => (
                      <tr key={m.model}>
                        <td>{m.model}</td>
                        <td>{n(m.requests)}</td>
                        <td>{n(m.failed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h3>Daily requests · past seven days (UTC)</h3>
              <div className="admin-bars">
                {data.daily.map((d) => (
                  <div key={d.day}>
                    <span>{d.day}</span>
                    <div className="admin-track">
                      <div
                        style={{
                          width: `${(100 * d.requests) / Math.max(1, ...data.daily.map((x) => x.requests))}%`,
                        }}
                      />
                    </div>
                    <span>
                      {n(d.requests)} · {n(d.failed)} failed
                    </span>
                  </div>
                ))}
                {!data.daily.length && <p>No generation metrics yet.</p>}
              </div>
              <p className="admin-muted">
                Not a provider billing report: tokens, quotas, background title/memory calls and
                intermediate model attempts are not measured.
              </p>
            </>
          )}
          {tab === 'Security & email' && data && (
            <>
              <p className="admin-muted">
                Current UTC hour and previous 23 hours. Email accepted means accepted by Brevo, not
                confirmed inbox delivery.
              </p>
              <div className="admin-cards">
                {[
                  ['Failed password logins', 'login_failed'],
                  ['Rate-limit rejections', 'rate_limited'],
                  ['Verification emails accepted', 'email_verify_accepted'],
                  ['Verification email failures', 'email_verify_failed'],
                  ['Recovery emails accepted', 'email_reset_accepted'],
                  ['Recovery email failures', 'email_reset_failed'],
                ].map(([label, key]) => (
                  <div className="admin-card" key={key}>
                    <span>{label}</span>
                    <strong>{n(data.operations.find((x) => x.event === key)?.count || 0)}</strong>
                  </div>
                ))}
              </div>
              <p className="admin-muted">
                Counters begin with this upgrade. Detailed delivery and bounce status remains in the
                Brevo dashboard.
              </p>
            </>
          )}
          {tab === 'Announcements' && data && (
            <form
              className="admin-notice-form"
              onSubmit={(e) => {
                e.preventDefault();
                action('/admin/announcement', { message: notice });
              }}
            >
              <p>
                Publish a plain-text notice on the chat interface. Leave empty to remove the notice.
              </p>
              <textarea
                aria-label="Announcement"
                maxLength={500}
                rows={5}
                value={notice}
                onChange={(e) => setNotice(e.target.value)}
              />
              <span className="admin-muted">{notice.length}/500</span>
              <button disabled={busy}>Save announcement</button>
            </form>
          )}
          {tab === 'Audit log' && (
            <>
              <p className="admin-muted">Latest 100 administrative actions.</p>
              <div className="admin-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Administrator</th>
                      <th>Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events?.map((e) => (
                      <tr key={e.id}>
                        <td>{stamp(e.created_at)}</td>
                        <td>{e.action.replaceAll('_', ' ')}</td>
                        <td>{e.actor_email || '—'}</td>
                        <td>{e.target_email || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {events && !events.length && <p>No administrative actions yet.</p>}
              </div>
            </>
          )}
          {tab === 'Configuration' && data && (
            <>
              <p className="admin-muted">
                Read-only settings and credential presence, not live service checks.
              </p>
              <div className="admin-table-wrap">
                <table>
                  <tbody>
                    {[
                      ['Guest messages per 24 hours', data.settings.guestLimit],
                      ['Images per message', data.settings.imagesPerMessage],
                      ['Documents per message', data.settings.documentsPerMessage],
                      ['Gemini', data.settings.geminiConfigured ? 'Configured' : 'Not configured'],
                      ['Tavily', data.settings.tavilyConfigured ? 'Configured' : 'Not configured'],
                      ['Brevo', data.settings.emailConfigured ? 'Configured' : 'Not configured'],
                      [
                        'Google OAuth',
                        data.settings.googleConfigured ? 'Configured' : 'Not configured',
                      ],
                    ].map(([k, v]) => (
                      <tr key={k}>
                        <th>{k}</th>
                        <td>{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                Credentials, private chat content, attachments and passwords are not available in
                this portal.
              </p>
            </>
          )}
        </main>
      </div>
    </section>
  );
}
