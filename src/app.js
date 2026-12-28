'use strict';

const path = require('node:path');
const express = require('express');
const {
  DEFAULT_DATABASE_ID,
  createFirestoreClient,
  runFirestoreConnectivityTest,
} = require('./firestore');
const { AUDIENCES } = require('./gasCheckRules');
const { createJobService } = require('./jobService');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function extractBearerToken(req) {
  const header = req.get('authorization');
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function getRequestOrigin(req) {
  const forwardedProto = req.get('x-forwarded-proto');
  const proto =
    typeof forwardedProto === 'string' && forwardedProto.trim() !== ''
      ? forwardedProto.split(',')[0].trim()
      : req.protocol || 'http';
  const host = req.get('host') || 'localhost:8080';
  return `${proto}://${host}`;
}

function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');

  const enableFirestoreTest =
    options.enableFirestoreTest !== undefined
      ? Boolean(options.enableFirestoreTest)
      : process.env.ENABLE_FIRESTORE_TEST === 'true';

  const runFirestoreTest = options.runFirestoreTest || runFirestoreConnectivityTest;

  let cachedDb = options.db || null;
  function getDb() {
    if (!cachedDb) {
      cachedDb = createFirestoreClient();
    }
    return cachedDb;
  }

  const jobService = createJobService({
    getDb,
    clock: options.clock,
    photoReader: options.photoReader,
    photoReaderOptions: options.photoReaderOptions,
    randomBytes: options.randomBytes,
    randomInt: options.randomInt,
    randomUUID: options.randomUUID,
  });

  app.use((_req, res, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Page routes
  app.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.get('/camera', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'camera.html'));
  });

  app.get('/crew', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'crew.html'));
  });

  app.get('/supervisor', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'supervisor.html'));
  });

  app.use(express.static(PUBLIC_DIR));

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'topside',
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/features', (_req, res) => {
    res.status(200).json({
      firestoreTestEnabled: enableFirestoreTest,
    });
  });

  function requireRole(requiredRole) {
    return async (req, res, next) => {
      try {
        const rawToken = extractBearerToken(req);
        if (!rawToken) {
          res.status(401).json({ error: 'Missing access token.' });
          return;
        }

        const auth = await jobService.authenticateToken(rawToken);
        if (!auth) {
          res.status(401).json({ error: 'Invalid access token.' });
          return;
        }

        if (auth.role !== requiredRole) {
          res.status(403).json({ error: 'Access denied for this role.' });
          return;
        }

        req.topsideAuth = auth;
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  const jsonBody = express.json({ limit: '64kb' });
  const rawPhotoBody = express.raw({
    type: ['image/jpeg', 'image/png', 'image/webp'],
    limit: '5mb',
  });

  app.post('/api/jobs', async (req, res, next) => {
    try {
      const origin = getRequestOrigin(req);
      const created = await jobService.createJob({ origin });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/crew/job', requireRole(AUDIENCES.CREW), async (req, res, next) => {
    try {
      const job = await jobService.getJobForCrew(req.topsideAuth.jobId);
      if (!job) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      res.status(200).json({ job });
    } catch (err) {
      next(err);
    }
  });

  app.post(
    '/api/crew/attempts',
    requireRole(AUDIENCES.CREW),
    jsonBody,
    async (req, res, next) => {
      try {
        const typed = req.body && req.body.typed;
        const result = await jobService.lockTypedAttempt(req.topsideAuth.jobId, typed);
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/crew/attempts/:attemptId/photo',
    requireRole(AUDIENCES.CREW),
    rawPhotoBody,
    async (req, res, next) => {
      try {
        const imageBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const mimeType = req.get('content-type') || 'image/jpeg';
        const result = await jobService.submitAttemptPhoto(
          req.topsideAuth.jobId,
          req.params.attemptId,
          { imageBuffer, mimeType }
        );
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    '/api/crew/no-monitor',
    requireRole(AUDIENCES.CREW),
    async (req, res, next) => {
      try {
        const result = await jobService.recordNoMonitorStop(req.topsideAuth.jobId);
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    '/api/supervisor/job',
    requireRole(AUDIENCES.SUPERVISOR),
    async (req, res, next) => {
      try {
        const job = await jobService.getJobForSupervisor(req.topsideAuth.jobId);
        if (!job) {
          res.status(404).json({ error: 'Job not found.' });
          return;
        }
        res.status(200).json({ job });
      } catch (err) {
        next(err);
      }
    }
  );

  if (enableFirestoreTest) {
    app.post('/api/firestore-test', async (_req, res) => {
      try {
        const result = await runFirestoreTest();
        res.status(200).json(result);
      } catch (err) {
        const code = err && err.code !== undefined ? String(err.code) : 'UNKNOWN';
        console.error(`Firestore connectivity test failed (code=${code})`);
        res.status(503).json({
          ok: false,
          databaseId: DEFAULT_DATABASE_ID,
          error: 'Firestore write and read-back check failed.',
          code,
        });
      }
    });
  }

  // Centralized error handler (never leaks stack traces, tokens, or prohibited wording)
  app.use((err, _req, res, _next) => {
    if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
      res.status(400).json({ error: 'Malformed request body.' });
      return;
    }
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Uploaded payload exceeds the maximum allowed size.' });
      return;
    }
    const code = err && err.code !== undefined ? String(err.code) : 'INTERNAL';
    console.error(`Topside request failed (code=${code})`);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
