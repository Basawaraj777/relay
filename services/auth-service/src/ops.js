// Routes that every Relay service has, for the load balancer and the AWS labs:
//   GET  /health           -> the target group's health check (200 = healthy, 503 = unhealthy)
//   GET  /instance         -> which EC2 instance answered (for the Infra panel's load test)
//   POST /admin/unhealthy  -> chaos switch: pretend to be unhealthy for N seconds
import crypto from 'node:crypto';
import os from 'node:os';
import express from 'express';

// On AWS, the launch template's user data passes these in as environment variables.
// Locally they are missing, so we fall back to the container's own name and IP.
export const instance = {
  instanceId: process.env.INSTANCE_ID || os.hostname(),
  az: process.env.AZ || 'local',
  privateIp: process.env.PRIVATE_IP || localIp(),
  startedAt: new Date().toISOString(),
};

function localIp() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const a of addresses ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

export function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_KEY;
  if (!expected) return res.status(403).json({ error: 'Admin actions are turned off (ADMIN_KEY is not set)' });
  const given = Buffer.from(req.get('x-admin-key') ?? '');
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) {
    return res.status(401).json({ error: 'Wrong admin key' });
  }
  next();
}

let unhealthyUntil = 0;

export function opsRouter(service, extraHealth = () => ({})) {
  const router = express.Router();

  router.get('/health', (req, res) => {
    const healthy = Date.now() >= unhealthyUntil;
    res.status(healthy ? 200 : 503).json({
      service,
      status: healthy ? 'ok' : 'unhealthy',
      instance,
      ...extraHealth(),
    });
  });

  router.get('/instance', (req, res) => res.json({ service, instance }));

  // Reports "unhealthy" for a while, then recovers by itself. Recovery has to be
  // automatic: once the ALB sees this instance as unhealthy it stops sending it
  // traffic, so a second "make healthy" request could never reach it.
  router.post('/admin/unhealthy', requireAdmin, (req, res) => {
    const seconds = Math.min(Math.max(Number(req.body?.seconds) || 120, 10), 900);
    unhealthyUntil = Date.now() + seconds * 1000;
    res.json({ service, instance, unhealthyUntil: new Date(unhealthyUntil).toISOString() });
  });

  return router;
}
