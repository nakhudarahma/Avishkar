import { Router } from 'express';
import { SYSTEM } from '../config/constants.js';
import { env } from '../config/env.js';
import { checkDatabaseHealth } from '../services/health.service.js';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) =>
  res.json({
    ok: true,
    service: SYSTEM.NAME,
    version: SYSTEM.VERSION,
    status: 'healthy',
    timestamp: new Date().toISOString(),
  }),
);

healthRouter.get('/health/database', async (_req, res) => {
  const status = await checkDatabaseHealth();
  res.status(status.ok ? 200 : 503).json({
    ok: status.ok,
    service: SYSTEM.NAME,
    timestamp: new Date().toISOString(),
    database: {
      status: status.status,
      latencyMs: status.latencyMs,
    },
  });
});

healthRouter.get('/system/info', (_req, res) => {
  const mem = process.memoryUsage();
  res.json({
    service: SYSTEM.NAME,
    version: SYSTEM.VERSION,
    environment: env.NODE_ENV,
    uptimeSeconds: Math.floor(process.uptime()),
    nodeVersion: process.version,
    memory: {
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
    },
    timestamp: new Date().toISOString(),
  });
});

healthRouter.get('/docs', (_req, res) =>
  res.type('html').send(`<!doctype html><title>NIRIKSHAN API</title>
<style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 20px;color:#17211b}code{background:#eef4ef;padding:3px 6px;border-radius:4px}li{margin:12px 0}</style>
<h1>NIRIKSHAN API (${SYSTEM.VERSION})</h1>
<p>Unified human-verification child welfare coordination backend (mounted at <code>/api</code> and <code>/api/v1</code>).</p>
<h2>Health &amp; System</h2>
<ul>
<li><code>GET /api/health</code> quick service health probe</li>
<li><code>GET /api/health/database</code> database connectivity and latency</li>
<li><code>GET /api/system/info</code> safe process telemetry</li>
</ul>
<h2>Auth</h2>
<ul>
<li><code>POST /api/auth/register</code> citizen registration</li>
<li><code>POST /api/auth/login</code> email + password login</li>
<li><code>POST /api/auth/logout</code> end &amp; revoke session</li>
<li><code>POST /api/auth/refresh</code> refresh access token</li>
<li><code>POST /api/auth/password-reset</code> send reset email</li>
<li><code>POST /api/auth/password-reset/confirm</code> confirm new password</li>
<li><code>GET /api/auth/google</code> Google OAuth redirect</li>
</ul>
<h2>Cases, Verification &amp; Workflows</h2>
<ul>
<li><code>GET /api/cases</code>, <code>POST /api/cases</code>, <code>GET /api/cases/:id</code>, <code>PATCH /api/cases/:id</code>, <code>DELETE /api/cases/:id</code></li>
<li><code>POST /api/cases/:id/evidence</code>, <code>GET /api/cases/:id/evidence</code>, <code>POST/GET /api/cases/:id/verification-evidence</code></li>
<li><code>POST /api/cases/:id/assignments/respond</code>, <code>POST /api/cases/:id/verification</code>, <code>POST /api/cases/:id/escalations</code></li>
<li><code>POST /api/cases/:id/emergency-flag</code>, <code>GET /api/emergency/contacts</code></li>
<li><code>POST /api/cases/:id/intervention</code>, <code>GET/POST /api/cases/:id/followup(s)</code>, <code>POST /api/cases/:id/complete</code></li>
<li><code>GET /api/cases/:id/closure-requests</code>, <code>POST /api/cases/:id/closure-requests/:requestId/decision</code></li>
<li><code>GET/POST /api/cases/:id/chat</code>, <code>GET /api/cases/:id/flow</code></li>
</ul>
<h2>Responders, Organizations, Admin &amp; Analytics</h2>
<ul>
<li><code>GET /api/responders/queue</code>, <code>GET/PUT /api/responders/availability</code>, <code>PUT /api/responders/location</code></li>
<li><code>GET /api/escalations/queue</code>, <code>GET /api/escalations/mine</code>, <code>POST /api/escalations/:id/claim|decline|update|evidence|resolve</code></li>
<li><code>GET/POST /api/organizations</code>, <code>GET /api/organizations/mine</code>, <code>GET /api/organizations/:orgId/professionals</code></li>
<li><code>GET /api/admin/overview|cases|users|users/search|audit-logs|access-logs|analytics</code></li>
<li><code>GET /api/analytics/summary|vulnerability-baseline|spatiotemporal-patterns|corroboration|vulnerability-map|blind-spots|response-times|intervention-effectiveness|intervention-displacement</code></li>
</ul>`),
);
