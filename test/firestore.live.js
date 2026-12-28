'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');

describe('Live Firestore write, read-back, and cleanup check ((default) in asia-south1)', () => {
  let server;
  let baseUrl;

  before(async () => {
    assert.equal(
      process.env.ENABLE_FIRESTORE_TEST,
      'true',
      'Set ENABLE_FIRESTORE_TEST=true to run the live Firestore integration check.'
    );

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (!server) {
      return;
    }
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('writes a real document to (default) Firestore, reads it back, and cleans it up', async () => {
    const res = await fetch(`${baseUrl}/api/firestore-test`, { method: 'POST' });
    const body = await res.json();

    assert.equal(
      res.status,
      200,
      `Expected HTTP 200 from live Firestore test, got ${res.status}: ${JSON.stringify(body)}`
    );
    assert.equal(body.ok, true);
    assert.equal(body.databaseId, '(default)');
    assert.equal(body.collection, '_connectivity_tests');
    assert.match(body.documentId, /^check-/);
    assert.equal(body.readBackVerified, true);
    assert.equal(body.readBackData.writtenAt, body.writtenAt);
    assert.equal(body.cleanedUp, true);

    console.log(
      `Live Firestore verified: database=${body.databaseId} collection=${body.collection} doc=${body.documentId} writtenAt=${body.writtenAt} cleanedUp=${body.cleanedUp} durationMs=${body.durationMs}`
    );
  });
});
