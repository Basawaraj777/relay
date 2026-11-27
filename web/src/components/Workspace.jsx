import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, session } from '../api.js';
import { TRANSPORT_MODES } from '../transport.js';
import Sidebar from './Sidebar.jsx';
import ChannelView from './ChannelView.jsx';
import InfraPanel from './InfraPanel.jsx';

const byTime = (a, b) => new Date(a.createdAt) - new Date(b.createdAt);
const byName = (a, b) => a.name.localeCompare(b.name);

function mergeMessages(list, incoming) {
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort(byTime);
}

// crypto.randomUUID() only works on HTTPS, and our ALB starts on plain HTTP.
let counter = 0;
const localId = () => `local-${Date.now()}-${++counter}`;

function useStoredState(key, initial) {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? initial);
  useEffect(() => {
    localStorage.setItem(key, value);
  }, [key, value]);
  return [value, setValue];
}

export default function Workspace({ user, onLogout }) {
  const [channels, setChannels] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [botReplies, setBotReplies] = useState([]); // "only visible to you", never saved
  const [online, setOnline] = useState([]);
  const [notice, setNotice] = useState('');
  const [showInfra, setShowInfra] = useState(false);
  const [transportMode, setTransportMode] = useStoredState('relay.transport', 'default');
  const [adminKey, setAdminKey] = useStoredState('relay.adminKey', '');
  const [conn, setConn] = useState({ status: 'connecting', reconnects: 0 });

  const activeRef = useRef(null);
  activeRef.current = activeId;
  const socketRef = useRef(null);

  const fail = useCallback(
    (err) => (err.status === 401 ? onLogout() : setNotice(err.message)),
    [onLogout],
  );

  const loadMessages = useCallback(
    (channelId) =>
      api
        .messages(channelId)
        .then((list) => activeRef.current === channelId && setMessages((prev) => mergeMessages(prev, list)))
        .catch(fail),
    [fail],
  );

  const addChannel = useCallback(
    (ch) => setChannels((list) => (list.some((c) => c.id === ch.id) ? list : [...list, ch].sort(byName))),
    [],
  );

  useEffect(() => {
    api
      .channels()
      .then((list) => {
        setChannels(list);
        setActiveId((id) => id ?? (list.find((c) => c.name === 'general') ?? list[0])?.id ?? null);
      })
      .catch(fail);
  }, [fail]);

  // The live connection to chat-service. Recreated when you change the transport mode.
  useEffect(() => {
    const transports = (TRANSPORT_MODES[transportMode] ?? TRANSPORT_MODES.default).transports;
    const socket = io({ auth: { token: session.token }, transports });
    socketRef.current = socket;
    let reconnects = 0;
    const update = (patch) => setConn((c) => ({ ...c, ...patch }));
    const transportName = () => socket.io.engine?.transport?.name;
    setConn({ status: 'connecting', reconnects: 0 });

    socket.on('connect', () => {
      update({ status: 'connected', transport: transportName(), error: null });
      socket.io.engine.once('upgrade', () => update({ transport: transportName() }));
      const id = activeRef.current;
      if (id) {
        socket.emit('channel:join', id);
        loadMessages(id); // catch up on anything missed while disconnected
      }
    });
    socket.on('server:hello', ({ instance }) => update({ instance }));
    socket.on('disconnect', (reason) => update({ status: 'disconnected', error: reason }));
    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') return onLogout();
      update({ status: 'error', error: err.message });
    });
    socket.io.on('reconnect_attempt', () => update({ reconnects: ++reconnects }));
    socket.on('message:new', (m) => {
      if (m.channelId === activeRef.current) setMessages((prev) => mergeMessages(prev, [m]));
    });
    socket.on('channel:created', addChannel);
    socket.on('presence:update', setOnline);
    return () => socket.disconnect();
  }, [transportMode, loadMessages, addChannel, onLogout]);

  useEffect(() => {
    if (!activeId) return;
    setMessages([]);
    socketRef.current?.emit('channel:join', activeId);
    loadMessages(activeId);
  }, [activeId, loadMessages]);

  const patchReply = (id, patch) => setBotReplies((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  function runCommand(text) {
    const id = localId();
    setBotReplies((list) => [
      ...list,
      { id, channelId: activeId, command: text, pending: true, createdAt: new Date().toISOString() },
    ]);
    api
      .command(text, adminKey)
      .then((result) => patchReply(id, { pending: false, result }))
      .catch((err) => patchReply(id, { pending: false, error: err.message }));
  }

  async function send(text) {
    if (text.startsWith('/')) return runCommand(text); // don't wait: /slow can take a minute
    try {
      const msg = await api.sendMessage(activeId, text);
      setMessages((prev) => mergeMessages(prev, [msg]));
    } catch (err) {
      fail(err);
      throw err;
    }
  }

  async function createChannel(name) {
    try {
      const ch = await api.createChannel({ name });
      addChannel(ch);
      setActiveId(ch.id);
    } catch (err) {
      fail(err);
      throw err;
    }
  }

  const timeline = useMemo(
    () =>
      [...messages, ...botReplies.filter((r) => r.channelId === activeId).map((r) => ({ ...r, ephemeral: true }))].sort(
        byTime,
      ),
    [messages, botReplies, activeId],
  );

  return (
    <div className={`workspace ${showInfra ? 'with-infra' : ''}`}>
      <Sidebar
        user={user}
        channels={channels}
        activeId={activeId}
        online={online}
        onSelect={setActiveId}
        onCreate={createChannel}
        onLogout={onLogout}
      />
      <ChannelView
        channel={channels.find((c) => c.id === activeId)}
        timeline={timeline}
        conn={conn}
        notice={notice}
        onDismissNotice={() => setNotice('')}
        onSend={send}
        showInfra={showInfra}
        onToggleInfra={() => setShowInfra((v) => !v)}
      />
      {showInfra && (
        <InfraPanel
          conn={conn}
          transportMode={transportMode}
          onTransportMode={setTransportMode}
          adminKey={adminKey}
          onAdminKey={setAdminKey}
          onClose={() => setShowInfra(false)}
        />
      )}
    </div>
  );
}
