import { useState } from 'react';
import Avatar from './Avatar.jsx';

export default function Sidebar({ user, channels, activeId, online, onSelect, onCreate, onLogout }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');

  async function submit(e) {
    e.preventDefault();
    try {
      await onCreate(name);
      setName('');
      setAdding(false);
    } catch {
      // the error is shown in the notice bar
    }
  }

  return (
    <aside className="sidebar">
      <div className="brand small">
        <span className="brand-mark">R</span> Relay
      </div>

      <div className="me">
        <Avatar user={user} size={30} />
        <div className="me-text">
          <div className="me-name">{user.displayName}</div>
          <div className="me-handle">@{user.username}</div>
        </div>
        <button className="link light" onClick={onLogout}>
          Log out
        </button>
      </div>

      <div className="section-title">
        Channels
        <button className="icon light" title="Add a channel" onClick={() => setAdding((v) => !v)}>
          +
        </button>
      </div>
      {adding && (
        <form className="add-channel" onSubmit={submit}>
          <input autoFocus placeholder="new-channel-name" value={name} onChange={(e) => setName(e.target.value)} />
        </form>
      )}
      <nav>
        {channels.map((c) => (
          <button
            key={c.id}
            className={`channel ${c.id === activeId ? 'active' : ''}`}
            onClick={() => onSelect(c.id)}
          >
            <span className="hash">#</span> {c.name}
          </button>
        ))}
      </nav>

      <div className="section-title">Online · {online.length}</div>
      <ul className="online">
        {online.map((u) => (
          <li key={u.id}>
            <span className="dot" /> {u.displayName}
          </li>
        ))}
      </ul>
    </aside>
  );
}
