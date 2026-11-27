import { useState } from 'react';
import { api } from '../api.js';
import { TRANSPORT_MODES } from '../transport.js';

const SERVICES = ['auth', 'chat', 'bot'];
const REQUESTS = 20;

export default function InfraPanel({ conn, transportMode, onTransportMode, adminKey, onAdminKey, onClose }) {
  const [service, setService] = useState('chat');
  const [test, setTest] = useState(null);
  const [chaos, setChaos] = useState('');

  async function runLoadTest() {
    setTest({ busy: true });
    const results = await Promise.allSettled(Array.from({ length: REQUESTS }, () => api.instance(service)));
    const rows = new Map();
    let failed = 0;
    for (const r of results) {
      if (r.status !== 'fulfilled') {
        failed++;
        continue;
      }
      const { instanceId, az } = r.value.instance;
      const row = rows.get(instanceId) ?? { instanceId, az, count: 0 };
      row.count++;
      rows.set(instanceId, row);
    }
    setTest({ busy: false, failed, rows: [...rows.values()].sort((a, b) => b.count - a.count) });
  }

  async function makeUnhealthy(svc) {
    setChaos(`Sending to ${svc}-service…`);
    try {
      const r = await api.makeUnhealthy(svc, 120, adminKey);
      const until = new Date(r.unhealthyUntil).toLocaleTimeString();
      setChaos(`${svc}-service on ${r.instance.instanceId} (${r.instance.az}) reports UNHEALTHY until ${until}.`);
    } catch (err) {
      setChaos(err.message);
    }
  }

  return (
    <aside className="infra">
      <div className="infra-head">
        <h2>Infra panel</h2>
        <button className="icon" onClick={onClose} title="Close">
          ×
        </button>
      </div>

      <section>
        <h3>Live connection (Socket.IO)</h3>
        <dl className="kv">
          <dt>Status</dt>
          <dd className={`status ${conn.status}`}>{conn.status}</dd>
          <dt>Transport</dt>
          <dd>{conn.transport ?? '—'}</dd>
          <dt>Instance</dt>
          <dd>{conn.instance?.instanceId ?? '—'}</dd>
          <dt>Availability Zone</dt>
          <dd>{conn.instance?.az ?? '—'}</dd>
          <dt>Reconnect attempts</dt>
          <dd>{conn.reconnects}</dd>
          {conn.error && (
            <>
              <dt>Last error</dt>
              <dd className="error-text">{conn.error}</dd>
            </>
          )}
        </dl>
        <div className="radio-group">
          {Object.entries(TRANSPORT_MODES).map(([key, mode]) => (
            <label key={key}>
              <input type="radio" name="transport" checked={transportMode === key} onChange={() => onTransportMode(key)} />
              {mode.label}
            </label>
          ))}
        </div>
        <p className="hint">
          With 2+ instances and no sticky sessions, the default mode keeps failing and reconnecting. "WebSocket only"
          uses one long connection, so it doesn't need stickiness.
        </p>
      </section>

      <section>
        <h3>Load balancing test</h3>
        <div className="row">
          <select value={service} onChange={(e) => setService(e.target.value)}>
            {SERVICES.map((s) => (
              <option key={s} value={s}>
                {s}-service
              </option>
            ))}
          </select>
          <button className="primary" onClick={runLoadTest} disabled={test?.busy}>
            {test?.busy ? 'Sending…' : `Send ${REQUESTS} requests`}
          </button>
        </div>
        {test?.rows && (
          <table className="lb-table">
            <thead>
              <tr>
                <th>Instance</th>
                <th>AZ</th>
                <th>Requests</th>
              </tr>
            </thead>
            <tbody>
              {test.rows.map((r) => (
                <tr key={r.instanceId}>
                  <td className="mono">{r.instanceId}</td>
                  <td>{r.az}</td>
                  <td>
                    <div className="bar">
                      <span style={{ width: `${(r.count / REQUESTS) * 100}%` }} />
                    </div>
                    {r.count}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {test?.failed > 0 && <p className="error-text">{test.failed} requests failed.</p>}
      </section>

      <section>
        <h3>Admin (chaos) tools</h3>
        <label className="stack">
          Admin key
          <input type="password" value={adminKey} onChange={(e) => onAdminKey(e.target.value)} placeholder="the ADMIN_KEY you set" />
        </label>
        <p className="hint">
          Make ONE instance's service report unhealthy for 2 minutes, then recover by itself. The load balancer decides
          which instance receives this request.
        </p>
        <div className="row wrap">
          {SERVICES.map((s) => (
            <button key={s} onClick={() => makeUnhealthy(s)} disabled={!adminKey}>
              {s}-service
            </button>
          ))}
        </div>
        {chaos && <p className="hint strong">{chaos}</p>}
        <p className="hint">
          CPU stress: type <code>/stress 300</code> in any channel. It uses this admin key.
        </p>
      </section>
    </aside>
  );
}
