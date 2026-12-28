'use strict';

const path = require('node:path');
const express = require('express');
const { DEFAULT_DATABASE_ID, runFirestoreConnectivityTest } = require('./firestore');

function createApp(options = {}) {
  const app = express();
  app.disable('x-powered-by');

  const enableFirestoreTest =
    options.enableFirestoreTest !== undefined
      ? Boolean(options.enableFirestoreTest)
      : process.env.ENABLE_FIRESTORE_TEST === 'true';

  const runFirestoreTest = options.runFirestoreTest || runFirestoreConnectivityTest;

  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'topside',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/features', (_req, res) => {
    res.status(200).json({
      firestoreTestEnabled: enableFirestoreTest,
    });
  });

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

  return app;
}

module.exports = { createApp };
