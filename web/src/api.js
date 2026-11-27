// Every call goes to the same origin. The ALB (or the local gateway) looks at the
// path and sends it to the right microservice: /api/auth, /api/chat, /api/bot.
const TOKEN_KEY = 'relay.token';

export const session = {
  get token() {
    return localStorage.getItem(TOKEN_KEY);
  },
  save(token) {
    localStorage.setItem(TOKEN_KEY, token);
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
  },
};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error || (typeof data.detail === 'string' ? data.detail : null);
    throw new ApiError(res.status, message || `Request failed (${res.status})`);
  }
  return data;
}

const post = (path, body, headers) => request(path, { method: 'POST', body, headers });
const adminHeader = (key) => (key ? { 'X-Admin-Key': key } : {});

export const api = {
  register: (body) => post('/api/auth/register', body),
  login: (body) => post('/api/auth/login', body),
  me: () => request('/api/auth/me'),
  channels: () => request('/api/chat/channels'),
  createChannel: (body) => post('/api/chat/channels', body),
  messages: (channelId) => request(`/api/chat/channels/${channelId}/messages`),
  sendMessage: (channelId, text) => post(`/api/chat/channels/${channelId}/messages`, { text }),
  command: (text, adminKey) => post('/api/bot/command', { text }, adminHeader(adminKey)),
  instance: (service) => request(`/api/${service}/instance`),
  makeUnhealthy: (service, seconds, adminKey) =>
    post(`/api/${service}/admin/unhealthy`, { seconds }, adminHeader(adminKey)),
};
