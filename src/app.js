'use strict';

const path = require('node:path');
const express = require('express');

function createApp() {
  const app = express();
  app.disable('x-powered-by');

  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'topside',
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}

module.exports = { createApp };
