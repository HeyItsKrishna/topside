'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');
const {
  DEFAULT_DATABASE_ID,
  TEST_COLLECTION,
  runFirestoreConnectivityTest,
} = require('../src/firestore');

function createFakeFirestore({ tamperReadBack = false, failWrite = false, failDelete = false } = {}) {
  const store = new Map();

  return {
    store,
    collection(collectionName) {
      return {
        doc(docId) {
          const key = `${collectionName}/${docId}`;
          return {
            async set(data) {
              if (failWrite) {
                const err = new Error('Simulated Firestore write failure');
                err.code = 14;
                throw err;
              }
              store.set(key, { ...data });
            },
            async get() {
              if (!store.has(key)) {
                return { exists: false, data: () => undefined };
              }
              const stored = store.get(key);
              const data = tamperReadBack ? { ...stored, checkId: 'mismatch' } : { ...stored };
              return { exists: true, data: () => data };
            },
            async delete() {
              if (failDelete) {
                throw new Error('Simulated cleanup failure');
              }
              store.delete(key);
            },
          };
        },
      };
    },
  };
}

describe('runFirestoreConnectivityTest (local unit tests)', () => {
  it('writes a document, verifies exact read-back, and cleans it up', async () => {
    const fakeDb = createFakeFirestore();
    const result = await runFirestoreConnectivityTest(fakeDb);

    assert.equal(result.ok, true);
    assert.equal(result.databaseId, DEFAULT_DATABASE_ID);
    assert.equal(result.collection, TEST_COLLECTION);
    assert.match(result.documentId, /^check-/);
    assert.equal(result.readBackVerified, true);
    assert.equal(result.readBackData.writtenAt, result.writtenAt);
    assert.equal(result.readBackData.source, 'topside-server');
    assert.equal(result.cleanedUp, true);
    assert.equal(fakeDb.store.size, 0, 'test document should be removed after verification');
  });

  it('fails closed and still attempts cleanup when read-back data does not match', async () => {
    const fakeDb = createFakeFirestore({ tamperReadBack: true });

    await assert.rejects(
      () => runFirestoreConnectivityTest(fakeDb),
      /read-back document fields did not match/
    );
    assert.equal(fakeDb.store.size, 0, 'cleanup should still delete written test document');
  });

  it('propagates write errors without returning a verified result', async () => {
    const fakeDb = createFakeFirestore({ failWrite: true });

    await assert.rejects(
      () => runFirestoreConnectivityTest(fakeDb),
      /Simulated Firestore write failure/
    );
  });
});

describe('POST /api/firestore-test default disabled state (local unit tests)', () => {
  let server;
  let baseUrl;
  let previousEnv;

  before(async () => {
    previousEnv = process.env.ENABLE_FIRESTORE_TEST;
    delete process.env.ENABLE_FIRESTORE_TEST;

    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (previousEnv === undefined) {
      delete process.env.ENABLE_FIRESTORE_TEST;
    } else {
      process.env.ENABLE_FIRESTORE_TEST = previousEnv;
    }
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('reports firestoreTestEnabled as false and returns HTTP 404 for POST /api/firestore-test', async () => {
    const featuresRes = await fetch(`${baseUrl}/api/features`);
    assert.equal(featuresRes.status, 200);
    const features = await featuresRes.json();
    assert.deepEqual(features, { firestoreTestEnabled: false });

    const testRes = await fetch(`${baseUrl}/api/firestore-test`, { method: 'POST' });
    assert.equal(testRes.status, 404);
  });
});

describe('POST /api/firestore-test enabled via option/env (local unit tests)', () => {
  let server;
  let baseUrl;
  let nextRunner;

  before(async () => {
    const app = createApp({
      enableFirestoreTest: true,
      runFirestoreTest: () => nextRunner(),
    });
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('returns HTTP 200 with verified write/read result when runner succeeds', async () => {
    nextRunner = async () => ({
      ok: true,
      databaseId: '(default)',
      collection: '_connectivity_tests',
      documentId: 'check-test-123',
      writtenAt: '2026-12-28T08:00:00.000Z',
      readBackVerified: true,
      readBackData: {
        checkId: 'test-123',
        writtenAt: '2026-12-28T08:00:00.000Z',
        source: 'topside-server',
      },
      cleanedUp: true,
      durationMs: 42,
    });

    const featuresRes = await fetch(`${baseUrl}/api/features`);
    assert.equal(featuresRes.status, 200);
    assert.deepEqual(await featuresRes.json(), { firestoreTestEnabled: true });

    const res = await fetch(`${baseUrl}/api/firestore-test`, { method: 'POST' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.documentId, 'check-test-123');
    assert.equal(body.readBackVerified, true);
    assert.equal(body.cleanedUp, true);
  });

  it('returns HTTP 503 with sanitized error payload when runner fails', async () => {
    nextRunner = async () => {
      const err = new Error('Internal secret token=xyz should never leak');
      err.code = 7;
      throw err;
    };

    const res = await fetch(`${baseUrl}/api/firestore-test`, { method: 'POST' });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.databaseId, '(default)');
    assert.equal(body.code, '7');
    assert.doesNotMatch(JSON.stringify(body), /secret|token=xyz/i);
  });
});
