'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createApp } = require('../src/app');
const { buildJobView } = require('../src/jobService');
const { createFakeFirestore } = require('./helpers/fakeFirestore');

const VALID_TYPED = Object.freeze({
  o2: '20.9',
  co: '0',
  h2s: '0',
  lel: '0',
});

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

function createManualClock(initialIso = '2026-12-28T18:00:00.000Z') {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => currentMs,
    advance: (ms) => {
      currentMs += ms;
    },
  };
}

async function startServer({ db, clock, photoReader } = {}) {
  const fakeDb = db || createFakeFirestore();
  const testClock = clock || createManualClock();
  const app = createApp({
    db: fakeDb,
    clock: testClock,
    photoReader,
    photoReaderOptions: photoReader ? undefined : { env: {} },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    db: fakeDb,
    clock: testClock,
    baseUrl,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function extractHashToken(link) {
  return new URL(link).hash.slice(1);
}

describe('Finding 1 — crew.js STOP lock & stale-response guard', () => {
  it('exports shouldApplyCrewJobUpdate and enforces STOP permanence, staleness rejection, and STOP override', () => {
    const crewModule = require('../public/crew.js');
    assert.equal(typeof crewModule.shouldApplyCrewJobUpdate, 'function');

    const { shouldApplyCrewJobUpdate } = crewModule;

    const openT1 = { status: 'OPEN', latestOutcome: null, updatedAt: '2026-12-28T18:00:01.000Z' };
    const openT2 = { status: 'OPEN', latestOutcome: 'NO STOP FOUND', updatedAt: '2026-12-28T18:00:05.000Z' };
    const openT3 = { status: 'OPEN', latestOutcome: 'RECHECK', updatedAt: '2026-12-28T18:00:10.000Z' };
    const stopEarly = { status: 'STOP', latestOutcome: 'STOP', updatedAt: '2026-12-28T18:00:02.000Z' };
    const stopLate = { status: 'STOP', latestOutcome: 'STOP', updatedAt: '2026-12-28T18:00:15.000Z' };

    // Initial load applies
    assert.equal(shouldApplyCrewJobUpdate({ job: null, requestSeq: 0 }, { job: openT1, requestSeq: 1 }), true);

    // Newer response applies
    assert.equal(shouldApplyCrewJobUpdate({ job: openT1, requestSeq: 1 }, { job: openT2, requestSeq: 2 }), true);

    // Older response (by updatedAt) is ignored
    assert.equal(shouldApplyCrewJobUpdate({ job: openT2, requestSeq: 2 }, { job: openT1, requestSeq: 3 }), false);

    // Older response (by requestSeq with equal updatedAt) is ignored
    assert.equal(shouldApplyCrewJobUpdate({ job: openT2, requestSeq: 5 }, { job: openT2, requestSeq: 3 }), false);

    // Incoming STOP is ALWAYS applied, even if older by both updatedAt and requestSeq
    assert.equal(shouldApplyCrewJobUpdate({ job: openT3, requestSeq: 9 }, { job: stopEarly, requestSeq: 1 }), true);

    // Once STOP is shown, NO later response may replace it (even newer OPEN or another STOP)
    assert.equal(shouldApplyCrewJobUpdate({ job: stopEarly, requestSeq: 1 }, { job: openT3, requestSeq: 10 }), false);
    assert.equal(shouldApplyCrewJobUpdate({ job: stopEarly, requestSeq: 1 }, { job: stopLate, requestSeq: 10 }), false);
  });
});

describe('Finding 2 — Firestore undefined rejection and strict photo/reason field sanitization', () => {
  it('fakeFirestore rejects undefined in set, create, update, and transactions like real Firestore', async () => {
    const db = createFakeFirestore();
    const ref = db.collection('test').doc('doc1');

    await assert.rejects(() => ref.set({ a: 1, b: undefined }), /undefined/i);
    await assert.rejects(() => ref.create({ nested: { x: undefined } }), /undefined/i);
    await ref.set({ a: 1 });
    await assert.rejects(() => ref.update({ list: [1, undefined] }), /undefined/i);
    await assert.rejects(
      () =>
        db.runTransaction(async (tx) => {
          tx.set(ref, { deep: { bad: undefined } });
        }),
      /undefined/i
    );
  });

  it('saves only expected photo and reason fields to Firestore, turning undefined into null', async () => {
    let expectedCode = null;
    const ctx = await startServer({
      photoReader: {
        async readDetectorPhoto() {
          return {
            status: 'OK',
            photo: {
              readings: {
                o2: { value: '20.9', unit: '%', extraReadingField: 'drop-me', confidence: 0.99 },
                co: { value: undefined, unit: 'ppm' },
                h2s: { value: '0', unit: undefined },
                lel: { value: '0', unit: '%LEL' },
                unexpectedGas: { value: '99', unit: 'ppm' },
              },
              controlCode: expectedCode,
              displayState: 'normal',
              photoProblem: undefined,
              simulationMarker: true,
              rawImageBase64: 'SHOULD_NEVER_BE_STORED',
              debugPrompt: 'drop-me',
            },
          };
        },
      },
    });

    try {
      const createdRes = await fetch(`${ctx.baseUrl}/api/jobs`, { method: 'POST' });
      const created = await createdRes.json();
      const crewToken = extractHashToken(created.crewLink);

      const lockRes = await fetch(`${ctx.baseUrl}/api/crew/attempts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${crewToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ typed: VALID_TYPED }),
      });
      const locked = await lockRes.json();
      expectedCode = locked.attempt.controlCode;

      const photoRes = await fetch(`${ctx.baseUrl}/api/crew/attempts/${locked.attempt.attemptId}/photo`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${crewToken}`,
          'Content-Type': 'image/jpeg',
        },
        body: SAMPLE_JPEG,
      });
      assert.equal(photoRes.status, 200);

      const storedAttempt = ctx.db._getRaw(`jobs/${created.jobId}/attempts/${locked.attempt.attemptId}`);
      assert.ok(storedAttempt, 'Stored attempt should exist');
      assert.deepEqual(storedAttempt.photoSummary, {
        readings: {
          o2: { value: '20.9', unit: '%' },
          co: { value: null, unit: 'ppm' },
          h2s: { value: '0', unit: null },
          lel: { value: '0', unit: '%LEL' },
        },
        controlCode: expectedCode,
        displayState: 'normal',
        photoProblem: null,
        simulationMarker: true,
      });

      const dumpStr = JSON.stringify(ctx.db._dumpAll());
      assert.equal(dumpStr.includes('SHOULD_NEVER_BE_STORED'), false);
      assert.equal(dumpStr.includes('extraReadingField'), false);
      assert.equal(dumpStr.includes('unexpectedGas'), false);
      assert.equal(dumpStr.includes('debugPrompt'), false);
    } finally {
      await ctx.close();
    }
  });

  it('saves only expected reason fields (code, severity, audience, message) with undefined turned into null', async () => {
    const ctx = await startServer({
      photoReader: {
        async readDetectorPhoto() {
          return {
            status: 'UNVERIFIED',
            reasons: [
              {
                code: 'CUSTOM_ERR',
                severity: 'UNVERIFIED',
                audience: 'crew',
                message: 'reader busy',
                extraField: 'should-be-stripped',
                internalStack: 'secret-stack',
              },
              {
                code: undefined,
                severity: 'UNVERIFIED',
                audience: 'supervisor',
                message: 'reader busy detail',
                debugBlob: { secret: true },
              },
            ],
          };
        },
      },
    });

    try {
      const created = await (await fetch(`${ctx.baseUrl}/api/jobs`, { method: 'POST' })).json();
      const crewToken = extractHashToken(created.crewLink);

      const locked = await (
        await fetch(`${ctx.baseUrl}/api/crew/attempts`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${crewToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ typed: VALID_TYPED }),
        })
      ).json();

      const photoRes = await fetch(`${ctx.baseUrl}/api/crew/attempts/${locked.attempt.attemptId}/photo`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${crewToken}`,
          'Content-Type': 'image/jpeg',
        },
        body: SAMPLE_JPEG,
      });
      assert.equal(photoRes.status, 200);

      const storedAttempt = ctx.db._getRaw(`jobs/${created.jobId}/attempts/${locked.attempt.attemptId}`);
      assert.deepEqual(storedAttempt.reasons, [
        {
          code: 'CUSTOM_ERR',
          severity: 'UNVERIFIED',
          audience: 'crew',
          message: 'reader busy',
        },
        {
          code: null,
          severity: 'UNVERIFIED',
          audience: 'supervisor',
          message: 'reader busy detail',
        },
      ]);
    } finally {
      await ctx.close();
    }
  });
});

describe('Finding 3 — buildJobView reports STOP if any attempt is STOP even when job doc says OPEN', () => {
  it('forces job status and latestOutcome to STOP for both crew and supervisor views', () => {
    assert.equal(typeof buildJobView, 'function');

    const nowMs = Date.parse('2026-12-28T18:10:00.000Z');
    const staleOpenJob = {
      jobId: 'job-1',
      status: 'OPEN',
      latestOutcome: 'NO STOP FOUND',
      activeAttemptId: 'att-2',
      attemptCount: 2,
      stopAttemptId: null,
      stopReasons: [],
      createdAt: '2026-12-28T18:00:00.000Z',
      stoppedAt: null,
      updatedAt: '2026-12-28T18:09:00.000Z',
    };
    const attempts = [
      {
        attemptId: 'att-1',
        attemptNumber: 1,
        kind: 'GAS_CHECK',
        state: 'FINISHED',
        typed: VALID_TYPED,
        controlCode: '1234',
        controlCodeIssuedAtMs: nowMs - 60000,
        controlCodeExpiresAtMs: nowMs + 240000,
        controlCodeUsed: true,
        controlCodeExpiredAtSubmit: false,
        readingStartedAtMs: nowMs - 55000,
        readingStartedAt: '2026-12-28T18:09:05.000Z',
        outcome: 'STOP',
        reasons: [
          {
            code: 'READING_OUT_OF_RANGE',
            severity: 'STOP',
            audience: 'crew',
            message: 'One or more gas readings are out of range. Do not enter.',
          },
          {
            code: 'READING_OUT_OF_RANGE',
            severity: 'STOP',
            audience: 'supervisor',
            message: 'Photo O2 reading "18.0" is out of range (required 19.5 to 21).',
          },
        ],
        photoSummary: null,
        timedOut: false,
        lateStopRecorded: true,
        createdAt: '2026-12-28T18:09:00.000Z',
        updatedAt: '2026-12-28T18:09:30.000Z',
        finishedAt: '2026-12-28T18:09:30.000Z',
      },
      {
        attemptId: 'att-2',
        attemptNumber: 2,
        kind: 'GAS_CHECK',
        state: 'LOCKED',
        typed: VALID_TYPED,
        controlCode: '5678',
        controlCodeIssuedAtMs: nowMs - 10000,
        controlCodeExpiresAtMs: nowMs + 290000,
        controlCodeUsed: false,
        controlCodeExpiredAtSubmit: null,
        readingStartedAtMs: null,
        readingStartedAt: null,
        outcome: null,
        reasons: [],
        photoSummary: null,
        timedOut: false,
        lateStopRecorded: false,
        createdAt: '2026-12-28T18:09:50.000Z',
        updatedAt: '2026-12-28T18:09:50.000Z',
        finishedAt: null,
      },
    ];

    const crewView = buildJobView(staleOpenJob, attempts, nowMs, 'crew');
    assert.equal(crewView.status, 'STOP');
    assert.equal(crewView.latestOutcome, 'STOP');
    assert.equal(crewView.canStartNewAttempt, false);
    assert.equal(crewView.activeAttempt, null);
    assert.ok(crewView.stopReasons.every((r) => r.audience === 'crew'));
    assert.ok(crewView.stopReasons.length > 0);

    const supView = buildJobView(staleOpenJob, attempts, nowMs, 'supervisor');
    assert.equal(supView.status, 'STOP');
    assert.equal(supView.latestOutcome, 'STOP');
    assert.equal(supView.activeAttempt, null);
    assert.equal(supView.stopAttemptId, 'att-1');
    assert.ok(supView.stopReasons.some((r) => r.audience === 'supervisor'));
  });
});

describe('Finding 4 — crew.js polling resilience on network/5xx errors (only 401/403 shows Access Error)', () => {
  function runCrewScriptInFakeDom({ fetchImpl }) {
    const elements = new Map();

    function makeElement(id) {
      const el = {
        id,
        hidden: true,
        disabled: false,
        value: '',
        textContent: '',
        className: '',
        children: [],
        listeners: {},
        get childElementCount() {
          return this.children.length;
        },
        appendChild(child) {
          this.children.push(child);
        },
        addEventListener(type, fn) {
          this.listeners[type] = this.listeners[type] || [];
          this.listeners[type].push(fn);
        },
        reset() {},
        classList: {
          add() {},
          remove() {},
        },
      };
      elements.set(id, el);
      return el;
    }

    const ids = [
      'job-status-pill',
      'auth-error-section',
      'auth-error-message',
      'connection-error-section',
      'connection-error-message',
      'connection-retry-btn',
      'polling-warning',
      'outcome-section',
      'outcome-banner',
      'outcome-heading',
      'outcome-summary',
      'outcome-reasons',
      'outcome-actions',
      'start-new-attempt-btn',
      'reading-section',
      'refresh-reading-btn',
      'entry-section',
      'readings-form',
      'input-o2',
      'input-co',
      'input-h2s',
      'input-lel',
      'entry-error',
      'review-section',
      'review-o2',
      'review-co',
      'review-h2s',
      'review-lel',
      'lock-error',
      'lock-btn',
      'edit-btn',
      'locked-section',
      'control-code-value',
      'control-code-expiry',
      'locked-o2',
      'locked-co',
      'locked-h2s',
      'locked-lel',
      'expired-code-actions',
      'expired-new-attempt-btn',
      'photo-submit-error',
      'submit-photo-btn',
      'no-monitor-section',
      'no-monitor-btn',
      'no-monitor-confirm',
      'no-monitor-confirm-btn',
      'no-monitor-cancel-btn',
    ];
    for (const id of ids) {
      makeElement(id);
    }

    let nextTimerId = 1;
    const activeIntervals = new Map();

    const fakeWindow = {
      location: { hash: '#valid-crew-token-0123456789abcdef' },
      TopsideCamera: {
        createCameraController() {
          return {
            startCamera() {},
            stopCamera() {},
            hideAll() {},
            getLastBlob() {
              return null;
            },
          };
        },
      },
      setInterval(fn, ms) {
        const id = nextTimerId++;
        activeIntervals.set(id, { fn, ms });
        return id;
      },
      clearInterval(id) {
        activeIntervals.delete(id);
      },
    };

    const fakeDocument = {
      getElementById(id) {
        return elements.get(id) || null;
      },
      createElement(tag) {
        return { tagName: tag.toUpperCase(), textContent: '' };
      },
    };

    const crewCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'crew.js'), 'utf8');
    const sandbox = {
      window: fakeWindow,
      document: fakeDocument,
      fetch: fetchImpl,
      Headers,
      Date,
      console,
    };
    vm.runInNewContext(crewCode, sandbox);

    return { elements, activeIntervals };
  }

  it('keeps reading screen, keeps polling, and keeps No Monitor visible on 500 and network errors; only 401/403 shows Access Error', async () => {
    let callCount = 0;
    const readingJobResponse = {
      status: 200,
      ok: true,
      async json() {
        return {
          job: {
            jobId: 'job-1',
            status: 'OPEN',
            latestOutcome: null,
            canStartNewAttempt: false,
            activeAttempt: {
              attemptId: 'att-1',
              state: 'READING',
              readingInProgress: true,
              timedOut: false,
              outcome: null,
              reasons: [],
            },
            attempts: [],
            stopReasons: [],
            updatedAt: '2026-12-28T18:00:00.000Z',
          },
        };
      },
    };

    const { elements, activeIntervals } = runCrewScriptInFakeDom({
      async fetchImpl() {
        callCount += 1;
        if (callCount === 1) {
          return readingJobResponse;
        }
        if (callCount === 2) {
          return {
            status: 503,
            ok: false,
            async json() {
              return { error: 'Service temporarily unavailable' };
            },
          };
        }
        if (callCount === 3) {
          throw new TypeError('Failed to fetch');
        }
        return {
          status: 403,
          ok: false,
          async json() {
            return { error: 'Access denied for this role.' };
          },
        };
      },
    });

    // Wait for initial loadJob() to finish
    await new Promise((r) => setImmediate(r));
    assert.equal(elements.get('reading-section').hidden, false);
    assert.equal(elements.get('no-monitor-section').hidden, false);
    assert.equal(elements.get('auth-error-section').hidden, true);
    assert.equal(activeIntervals.size, 1, 'Polling interval should be active during READING');

    // Trigger poll #1 -> HTTP 503: must keep current screen, keep polling, keep No Monitor, NO Access Error
    const [pollEntry] = Array.from(activeIntervals.values());
    pollEntry.fn();
    await new Promise((r) => setImmediate(r));

    assert.equal(elements.get('reading-section').hidden, false, '5xx during poll must keep reading screen');
    assert.equal(elements.get('no-monitor-section').hidden, false, '5xx during poll must keep No Monitor available');
    assert.equal(elements.get('auth-error-section').hidden, true, '5xx must NOT show Access Error');
    assert.equal(activeIntervals.size, 1, '5xx during poll must keep polling');

    // Trigger poll #2 -> network error: must keep current screen, keep polling, keep No Monitor, NO Access Error
    pollEntry.fn();
    await new Promise((r) => setImmediate(r));

    assert.equal(elements.get('reading-section').hidden, false, 'Network error must keep reading screen');
    assert.equal(elements.get('no-monitor-section').hidden, false, 'Network error must keep No Monitor available');
    assert.equal(elements.get('auth-error-section').hidden, true, 'Network error must NOT show Access Error');
    assert.equal(activeIntervals.size, 1, 'Network error during poll must keep polling');

    // Trigger poll #3 -> HTTP 403: MUST show Access Error and stop polling
    pollEntry.fn();
    await new Promise((r) => setImmediate(r));

    assert.equal(elements.get('auth-error-section').hidden, false, '403 must show Access Error');
    assert.equal(activeIntervals.size, 0, '403 must stop polling');
  });
});

describe('Finding 5 — invalid attemptId returns 404, not 500', () => {
  it('returns HTTP 404 for malformed, reserved, path-separator, or non-existent attemptIds', async () => {
    const ctx = await startServer();
    try {
      const created = await (await fetch(`${ctx.baseUrl}/api/jobs`, { method: 'POST' })).json();
      const crewToken = extractHashToken(created.crewLink);

      const invalidIds = [
        'bad%2Fid',
        '..%2Fjobs%2Fother',
        '__reserved__',
        'bad%20id',
        'a'.repeat(2000),
      ];

      for (const encodedId of invalidIds) {
        const res = await fetch(`${ctx.baseUrl}/api/crew/attempts/${encodedId}/photo`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${crewToken}`,
            'Content-Type': 'image/jpeg',
          },
          body: SAMPLE_JPEG,
        });
        assert.equal(
          res.status,
          404,
          `Expected HTTP 404 for invalid attemptId "${encodedId}", got HTTP ${res.status}`
        );
      }
    } finally {
      await ctx.close();
    }
  });
});
