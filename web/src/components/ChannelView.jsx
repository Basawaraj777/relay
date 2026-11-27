import { Fragment, useEffect, useRef, useState } from 'react';
import Avatar from './Avatar.jsx';

const formatTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function ChannelView({ channel, timeline, conn, notice, onDismissNotice, onSend, showInfra, onToggleInfra }) {
  const endRef = useRef(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [timeline]);

  return (
    <main className="channel-view">
      <header className="channel-head">
        <div>
          <h1># {channel?.name ?? '…'}</h1>
          {channel?.topic && <p className="muted">{channel.topic}</p>}
        </div>
        <div className="head-actions">
          <ConnectionBadge conn={conn} />
          <button className={`infra-toggle ${showInfra ? 'on' : ''}`} onClick={onToggleInfra}>
            Infra
          </button>
        </div>
      </header>

      {notice && (
        <div className="notice">
          {notice}
          <button className="link" onClick={onDismissNotice}>
            Dismiss
          </button>
        </div>
      )}

      <div className="messages">
        {timeline.length === 0 && (
          <div className="empty">
            No messages yet. Say hi, or type <code>/help</code> to meet Relaybot.
          </div>
        )}
        {timeline.map((item) => (item.ephemeral ? <BotReply key={item.id} item={item} /> : <Message key={item.id} m={item} />))}
        <div ref={endRef} />
      </div>

      {channel && <Composer channelName={channel.name} onSend={onSend} />}
    </main>
  );
}

function ConnectionBadge({ conn }) {
  const live = conn.status === 'connected';
  return (
    <div className={`conn-badge ${live ? 'live' : 'down'}`} title={conn.error ?? ''}>
      <span className="dot" />
      {live ? `Live on ${conn.instance?.instanceId ?? '…'} · ${conn.instance?.az ?? ''}` : 'Reconnecting…'}
    </div>
  );
}

function Message({ m }) {
  return (
    <div className="msg">
      <Avatar user={m.user} />
      <div className="msg-body">
        <div className="msg-meta">
          <strong>{m.user.displayName}</strong>
          <span className="time">{formatTime(m.createdAt)}</span>
          <span className="served" title="The EC2 instance that saved this message">
            saved by {m.servedBy?.instanceId} · {m.servedBy?.az}
          </span>
        </div>
        <div className="msg-text">{m.text}</div>
      </div>
    </div>
  );
}

function BotReply({ item }) {
  const r = item.result;
  return (
    <div className="msg bot">
      <div className="avatar bot-avatar">RB</div>
      <div className="msg-body">
        <div className="msg-meta">
          <strong>Relaybot</strong>
          <span className="tag">Only visible to you</span>
          <span className="time">{formatTime(item.createdAt)}</span>
        </div>
        <div className="command">{item.command}</div>
        {item.pending && <div className="muted">Working…</div>}
        {item.error && <div className="error">{item.error}</div>}
        {r && (
          <div className="bot-card">
            <div className="bot-title">{r.title}</div>
            {r.fields.length > 0 && (
              <dl className="kv">
                {r.fields.map((f) => (
                  <Fragment key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </Fragment>
                ))}
              </dl>
            )}
            {r.text && <p>{r.text}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function Composer({ channelName, onSend }) {
  const [text, setText] = useState('');

  async function submit() {
    const t = text.trim();
    if (!t) return;
    setText('');
    try {
      await onSend(t);
    } catch {
      setText(t); // give the text back so it isn't lost
    }
  }

  return (
    <div className="composer">
      <textarea
        rows={1}
        value={text}
        placeholder={`Message #${channelName}   (type /help for bot commands)`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <button className="primary" onClick={submit} disabled={!text.trim()}>
        Send
      </button>
    </div>
  );
}
