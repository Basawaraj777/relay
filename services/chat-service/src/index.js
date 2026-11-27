// chat-service: channels, messages, and real-time delivery with Socket.IO.
//
// Real-time across several EC2 instances needs Redis: if Alice's live connection
// is on instance A and Bob's is on instance B, a message saved by B must still
// reach Alice. The Socket.IO Redis adapter passes the message between instances.
import http from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Redis } from 'ioredis';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { opsRouter, instance } from './ops.js';

const PORT = Number(process.env.PORT) || 3002;
const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017/relay';
const REDIS_URL = process.env.REDIS_URL;
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('JWT_SECRET is required');
  process.exit(1);
}

// ---------- Data ----------
const { Schema } = mongoose;
const Channel = mongoose.model(
  'Channel',
  new Schema(
    {
      name: { type: String, required: true, unique: true },
      topic: { type: String, default: '' },
      createdBy: { type: String, required: true },
    },
    { timestamps: true },
  ),
);

const messageSchema = new Schema(
  {
    channelId: { type: Schema.Types.ObjectId, required: true },
    user: { id: String, username: String, displayName: String },
    text: { type: String, required: true },
    // Which instance saved this message. Shown in the UI so you can see the ALB at work.
    servedBy: { instanceId: String, az: String },
  },
  { timestamps: true },
);
messageSchema.index({ channelId: 1, createdAt: -1 });
const Message = mongoose.model('Message', messageSchema);

const toChannel = (c) => ({ id: String(c._id), name: c.name, topic: c.topic, createdBy: c.createdBy });
const toMessage = (m) => ({
  id: String(m._id),
  channelId: String(m.channelId),
  user: m.user,
  text: m.text,
  servedBy: m.servedBy,
  createdAt: m.createdAt,
});
const isObjectId = (id) => /^[a-f0-9]{24}$/i.test(id);

function verifyToken(token) {
  const p = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  return { id: p.sub, username: p.username, displayName: p.displayName };
}

// ---------- HTTP server + Socket.IO ----------
const app = express();
app.use(express.json({ limit: '16kb' }));
const server = http.createServer(app);
const io = new Server(server);

let redisStatus = () => 'not configured';
if (REDIS_URL) {
  const pub = new Redis(REDIS_URL);
  const sub = pub.duplicate();
  for (const client of [pub, sub]) client.on('error', (err) => console.error('Redis error:', err.message));
  io.adapter(createAdapter(pub, sub));
  redisStatus = () => pub.status;
} else {
  console.warn('REDIS_URL is not set: real-time messages only reach users connected to THIS instance.');
}

io.use((socket, next) => {
  try {
    socket.data.user = verifyToken(socket.handshake.auth?.token);
    next();
  } catch {
    next(new Error('unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.emit('server:hello', { instance });
  socket.on('channel:join', (channelId) => {
    if (typeof channelId !== 'string') return;
    for (const room of socket.rooms) if (room.startsWith('channel:')) socket.leave(room);
    socket.join(`channel:${channelId}`);
  });
  broadcastPresence();
  socket.on('disconnect', broadcastPresence);
});

// fetchSockets() asks every instance (through Redis) for its connected users.
async function broadcastPresence() {
  try {
    const sockets = await io.fetchSockets();
    const online = new Map(sockets.map((s) => [s.data.user.id, s.data.user]));
    io.emit('presence:update', [...online.values()]);
  } catch (err) {
    console.warn('Could not update presence:', err.message);
  }
}

// ---------- REST API ----------
const api = express.Router();
api.use(
  opsRouter('chat-service', () => ({
    mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    redis: redisStatus(),
  })),
);

api.use((req, res, next) => {
  try {
    req.user = verifyToken(req.get('authorization')?.replace(/^Bearer /, ''));
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again' });
  }
});

api.get('/channels', async (req, res) => {
  const channels = await Channel.find().sort({ name: 1 }).lean();
  res.json(channels.map(toChannel));
});

api.post('/channels', async (req, res) => {
  const name = String(req.body?.name ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!/^[a-z0-9-]{2,30}$/.test(name)) {
    return res.status(400).json({ error: 'Channel names are 2-30 lowercase letters, numbers or dashes' });
  }
  const topic = String(req.body?.topic ?? '').trim().slice(0, 120);
  try {
    const channel = toChannel(await Channel.create({ name, topic, createdBy: req.user.username }));
    io.emit('channel:created', channel);
    res.status(201).json(channel);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: `#${name} already exists` });
    throw err;
  }
});

api.get('/channels/:id/messages', async (req, res) => {
  if (!isObjectId(req.params.id)) return res.status(404).json({ error: 'Channel not found' });
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const filter = { channelId: req.params.id };
  const before = new Date(req.query.before);
  if (!Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
  const messages = await Message.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  res.json(messages.reverse().map(toMessage));
});

api.post('/channels/:id/messages', async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text || text.length > 4000) return res.status(400).json({ error: 'Messages must be 1-4000 characters' });
  if (!isObjectId(req.params.id) || !(await Channel.exists({ _id: req.params.id }))) {
    return res.status(404).json({ error: 'Channel not found' });
  }
  const doc = await Message.create({
    channelId: req.params.id,
    user: req.user,
    text,
    servedBy: { instanceId: instance.instanceId, az: instance.az },
  });
  const message = toMessage(doc.toObject());
  io.to(`channel:${req.params.id}`).emit('message:new', message);
  res.status(201).json(message);
});

// The ALB forwards the full path (it does not strip /api/chat), so we mount there.
app.use('/api/chat', api);
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

server.listen(PORT, () =>
  console.log(`chat-service listening on :${PORT} (instance ${instance.instanceId}, ${instance.az})`),
);

// ---------- Startup: connect to MongoDB and create the default channels ----------
async function connectMongo() {
  for (;;) {
    try {
      await mongoose.connect(MONGO_URL, { serverSelectionTimeoutMS: 5000 });
      break;
    } catch (err) {
      console.error(`MongoDB not reachable (${err.message}). Retrying in 5s...`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  console.log('Connected to MongoDB');
  await Channel.init(); // wait for the unique index so two instances can't both create #general
  const defaults = [
    ['general', 'Team-wide announcements and chat'],
    ['random', 'Anything goes'],
  ];
  for (const [name, topic] of defaults) {
    await Channel.updateOne({ name }, { $setOnInsert: { topic, createdBy: 'relay' } }, { upsert: true }).catch(
      (err) => {
        if (err.code !== 11000) throw err;
      },
    );
  }
}
connectMongo().catch((err) => console.error('Startup failed:', err));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    io.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
