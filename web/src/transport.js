// How the browser talks to chat-service in real time.
// Socket.IO's default first opens several HTTP "polling" requests and then upgrades
// to a WebSocket. Those polling requests must all reach the SAME server, so behind a
// load balancer with 2+ instances they need sticky sessions (AWS lab 11).
export const TRANSPORT_MODES = {
  default: { label: 'Polling first, then WebSocket (Socket.IO default)', transports: ['polling', 'websocket'] },
  websocket: { label: 'WebSocket only', transports: ['websocket'] },
};
