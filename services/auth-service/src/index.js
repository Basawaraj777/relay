// auth-service: sign up, log in, and "who am I?". Issues the JWT that the
// other services use to recognise a logged-in user.
import express from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { opsRouter, instance } from './ops.js';

const PORT = Number(process.env.PORT) || 3001;
const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017/relay';
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('JWT_SECRET is required');
  process.exit(1);
}

const User = mongoose.model(
  'User',
  new mongoose.Schema(
    {
      username: { type: String, required: true, unique: true },
      displayName: { type: String, required: true },
      passwordHash: { type: String, required: true },
    },
    { timestamps: true },
  ),
);

const publicUser = (u) => ({ id: String(u._id), username: u.username, displayName: u.displayName });
const signToken = (u) =>
  jwt.sign({ username: u.username, displayName: u.displayName }, JWT_SECRET, {
    subject: String(u._id),
    expiresIn: '7d',
  });

function authenticate(req, res, next) {
  try {
    const token = req.get('authorization')?.replace(/^Bearer /, '');
    req.userId = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }).sub;
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again' });
  }
}

const api = express.Router();
api.use(
  opsRouter('auth-service', () => ({
    mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  })),
);

api.post('/register', async (req, res) => {
  const { username, password, displayName } = req.body ?? {};
  if (typeof username !== 'string' || !/^[a-zA-Z0-9._-]{3,20}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-20 letters, numbers, dots, dashes or underscores' });
  }
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim().slice(0, 40) : username;
  try {
    const user = await User.create({
      username: username.toLowerCase(),
      displayName: name,
      passwordHash: await bcrypt.hash(password, 10),
    });
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'That username is taken' });
    throw err;
  }
});

api.post('/login', async (req, res) => {
  const { username, password } = req.body ?? {};
  const user = typeof username === 'string' ? await User.findOne({ username: username.toLowerCase() }) : null;
  if (!user || typeof password !== 'string' || !(await bcrypt.compare(password, user.passwordHash))) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

api.get('/me', authenticate, async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) return res.status(401).json({ error: 'Please log in again' });
  res.json(publicUser(user));
});

const app = express();
app.use(express.json({ limit: '10kb' }));
// The ALB forwards the full path (it does not strip /api/auth), so we mount there.
app.use('/api/auth', api);
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

const server = app.listen(PORT, () =>
  console.log(`auth-service listening on :${PORT} (instance ${instance.instanceId}, ${instance.az})`),
);

async function connectMongo() {
  for (;;) {
    try {
      await mongoose.connect(MONGO_URL, { serverSelectionTimeoutMS: 5000 });
      console.log('Connected to MongoDB');
      return;
    } catch (err) {
      console.error(`MongoDB not reachable (${err.message}). Retrying in 5s...`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
connectMongo();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
