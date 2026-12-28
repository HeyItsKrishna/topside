'use strict';

const express = require('express');

function createApp() {
  const app = express();
  app.disable('x-powered-by');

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
