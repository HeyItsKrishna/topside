'use strict';

const crypto = require('node:crypto');
const { Firestore } = require('@google-cloud/firestore');

const DEFAULT_DATABASE_ID = '(default)';
const TEST_COLLECTION = '_connectivity_tests';

function createFirestoreClient() {
  const options = {
    databaseId: DEFAULT_DATABASE_ID,
  };

  const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;
  if (projectId) {
    options.projectId = projectId;
  }

  return new Firestore(options);
}

async function runFirestoreConnectivityTest(db = createFirestoreClient()) {
  const startedAt = Date.now();
  const checkId = crypto.randomUUID();
  const documentId = `check-${checkId}`;
  const writtenAt = new Date().toISOString();
  const payload = {
    checkId,
    writtenAt,
    source: 'topside-server',
  };

  const docRef = db.collection(TEST_COLLECTION).doc(documentId);
  let writeSucceeded = false;
  let readBackData = null;
  let readBackVerified = false;
  let cleanedUp = false;

  try {
    await docRef.set(payload);
    writeSucceeded = true;

    const snapshot = await docRef.get();
    if (!snapshot.exists) {
      throw new Error('Firestore read-back did not find the written document.');
    }

    const data = snapshot.data() || {};
    readBackData = {
      checkId: data.checkId,
      writtenAt: data.writtenAt,
      source: data.source,
    };

    readBackVerified =
      readBackData.checkId === payload.checkId &&
      readBackData.writtenAt === payload.writtenAt &&
      readBackData.source === payload.source;

    if (!readBackVerified) {
      throw new Error('Firestore read-back document fields did not match written values.');
    }
  } finally {
    if (writeSucceeded) {
      try {
        await docRef.delete();
        cleanedUp = true;
      } catch (_cleanupErr) {
        cleanedUp = false;
      }
    }
  }

  return {
    ok: true,
    databaseId: DEFAULT_DATABASE_ID,
    collection: TEST_COLLECTION,
    documentId,
    writtenAt,
    readBackVerified,
    readBackData,
    cleanedUp,
    durationMs: Date.now() - startedAt,
  };
}

module.exports = {
  DEFAULT_DATABASE_ID,
  TEST_COLLECTION,
  createFirestoreClient,
  runFirestoreConnectivityTest,
};
