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

const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
]);

function createManualClock(initialIso = '2026-12-28T20:00:00.000Z') {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => currentMs,
    advance: (ms) => {
      currentMs += ms;
    },
  };
}

async function startTestServer({ db, clock, photoReader } = {}) {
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
    close: () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function extractToken(link) {
  return new URL(link).hash.slice(1);
}

async function apiJson(baseUrl, urlPath, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

async function apiPhoto(baseUrl, attemptId, token) {
  const res = await fetch(`${baseUrl}/api/crew/attempts/${attemptId}/photo`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'image/jpeg',
    },
    body: SAMPLE_JPEG,
  });
  return { status: res.status, data: await res.json() };
}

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
    setInterval() {
      return 1;
    },
    clearInterval() {},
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
  vm.runInNewContext(crewCode, {
    window: fakeWindow,
    document: fakeDocument,
    fetch: fetchImpl,
    Headers,
    Date,
    console,
  });

  return { elements };
}

describe('Crew STOP reason filtering (crew API and crew screen show only STOP reasons; supervisor keeps all)', () => {
  it('photo STOP with RECHECK triggers returns only STOP reasons to crew API while supervisor API keeps all reasons', async () => {
    const clock = createManualClock('2026-12-28T20:00:00.000Z');
    const ctx = await startTestServer({
      clock,
      photoReader: {
        model: 'gemini-helium',
        async readDetectorPhoto() {
          return {
            status: 'OK',
            model: 'gemini-helium',
            photo: {
              readings: {
                o2: { value: '18.0', unit: '%' },
                co: { value: null, unit: 'MM' },
                h2s: { value: '0', unit: 'ppm' },
                lel: { value: '0', unit: '%LEL' },
              },
              controlCode: '9999',
              displayState: 'normal',
              photoProblem: 'blur',
              simulationMarker: false,
            },
          };
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractToken(created.data.crewLink);
      const supToken = extractToken(created.data.supervisorLink);

      const locked = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });

      // Also expire control code so expired RECHECK reason is generated alongside STOP
      clock.advance(5 * 60 * 1000 + 1);

      const photoRes = await apiPhoto(ctx.baseUrl, locked.data.attempt.attemptId, crewToken);
      assert.equal(photoRes.status, 200);
      assert.equal(photoRes.data.outcome, 'STOP');

      // Crew photo submit response: ONLY STOP reasons
      assert.ok(photoRes.data.attempt.reasons.length > 0);
      assert.ok(
        photoRes.data.attempt.reasons.every((r) => r.audience === 'crew' && r.severity === 'STOP'),
        `Crew attempt.reasons must contain only STOP reasons, got: ${JSON.stringify(photoRes.data.attempt.reasons)}`
      );
      assert.ok(photoRes.data.job.stopReasons.length > 0);
      assert.ok(
        photoRes.data.job.stopReasons.every((r) => r.audience === 'crew' && r.severity === 'STOP'),
        `Crew job.stopReasons must contain only STOP reasons, got: ${JSON.stringify(photoRes.data.job.stopReasons)}`
      );

      // Crew GET /api/crew/job: ONLY STOP reasons
      const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(crewView.status, 200);
      assert.ok(crewView.data.job.stopReasons.length > 0);
      assert.ok(
        crewView.data.job.stopReasons.every((r) => r.audience === 'crew' && r.severity === 'STOP'),
        `GET /api/crew/job stopReasons must contain only STOP reasons, got: ${JSON.stringify(crewView.data.job.stopReasons)}`
      );
      assert.ok(
        crewView.data.job.attempts[0].reasons.every(
          (r) => r.audience === 'crew' && r.severity === 'STOP'
        ),
        `GET /api/crew/job attempt.reasons must contain only STOP reasons, got: ${JSON.stringify(crewView.data.job.attempts[0].reasons)}`
      );

      // Supervisor GET /api/supervisor/job: keeps ALL reasons (both STOP and RECHECK)
      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.status, 200);
      assert.ok(
        supView.data.job.stopReasons.some((r) => r.severity === 'STOP'),
        'Supervisor job.stopReasons must keep STOP reasons'
      );
      assert.ok(
        supView.data.job.stopReasons.some((r) => r.severity === 'RECHECK'),
        'Supervisor job.stopReasons must keep RECHECK reasons'
      );
      assert.ok(
        supView.data.job.attempts[0].reasons.some((r) => r.severity === 'STOP'),
        'Supervisor attempt.reasons must keep STOP reasons'
      );
      assert.ok(
        supView.data.job.attempts[0].reasons.some((r) => r.severity === 'RECHECK'),
        'Supervisor attempt.reasons must keep RECHECK reasons'
      );
    } finally {
      await ctx.close();
    }
  });

  it('typed STOP combined with typed RECHECK returns only STOP reasons to crew API while supervisor keeps all', async () => {
    const ctx = await startTestServer();
    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractToken(created.data.crewLink);
      const supToken = extractToken(created.data.supervisorLink);

      const lockRes = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: { o2: '18.0', co: '-1', h2s: '', lel: '0' } },
      });
      assert.equal(lockRes.status, 201);
      assert.equal(lockRes.data.outcome, 'STOP');

      assert.ok(lockRes.data.attempt.reasons.length > 0);
      assert.ok(
        lockRes.data.attempt.reasons.every((r) => r.audience === 'crew' && r.severity === 'STOP'),
        `Crew typed STOP attempt.reasons must contain only STOP reasons, got: ${JSON.stringify(lockRes.data.attempt.reasons)}`
      );
      assert.ok(
        lockRes.data.job.stopReasons.every((r) => r.audience === 'crew' && r.severity === 'STOP'),
        `Crew typed STOP job.stopReasons must contain only STOP reasons, got: ${JSON.stringify(lockRes.data.job.stopReasons)}`
      );

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.ok(supView.data.job.stopReasons.some((r) => r.severity === 'STOP'));
      assert.ok(supView.data.job.stopReasons.some((r) => r.severity === 'RECHECK'));
    } finally {
      await ctx.close();
    }
  });

  it('buildJobView filters STOP reasons to severity=STOP for crew and preserves all reasons for supervisor', () => {
    const nowMs = Date.parse('2026-12-28T20:05:00.000Z');
    const mixedReasons = [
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
      {
        code: 'PHOTO_PROBLEM',
        severity: 'RECHECK',
        audience: 'crew',
        message: 'Detector photo could not be verified. Retake a clear photo.',
      },
      {
        code: 'PHOTO_PROBLEM',
        severity: 'RECHECK',
        audience: 'supervisor',
        message: 'Photo problem reported: "blur" (expected "none").',
      },
    ];

    const job = {
      jobId: 'job-mix',
      status: 'STOP',
      latestOutcome: 'STOP',
      activeAttemptId: null,
      attemptCount: 1,
      stopAttemptId: 'att-1',
      stopReasons: mixedReasons,
      createdAt: '2026-12-28T20:00:00.000Z',
      stoppedAt: '2026-12-28T20:01:00.000Z',
      updatedAt: '2026-12-28T20:01:00.000Z',
    };
    const attempts = [
      {
        attemptId: 'att-1',
        attemptNumber: 1,
        kind: 'GAS_CHECK',
        state: 'FINISHED',
        typed: VALID_TYPED,
        controlCode: '0427',
        controlCodeIssuedAtMs: nowMs - 60000,
        controlCodeExpiresAtMs: nowMs + 240000,
        controlCodeUsed: true,
        controlCodeExpiredAtSubmit: false,
        readingStartedAtMs: nowMs - 55000,
        readingStartedAt: '2026-12-28T20:00:05.000Z',
        model: 'gemini-helium',
        outcome: 'STOP',
        outcomeLabel: null,
        reasons: mixedReasons,
        photoSummary: null,
        timedOut: false,
        lateStopRecorded: false,
        createdAt: '2026-12-28T20:00:00.000Z',
        updatedAt: '2026-12-28T20:01:00.000Z',
        finishedAt: '2026-12-28T20:01:00.000Z',
      },
    ];

    const crewView = buildJobView(job, attempts, nowMs, 'crew');
    assert.deepEqual(crewView.stopReasons, [mixedReasons[0]]);
    assert.deepEqual(crewView.attempts[0].reasons, [mixedReasons[0]]);

    const supView = buildJobView(job, attempts, nowMs, 'supervisor');
    assert.equal(supView.stopReasons.length, 4);
    assert.equal(supView.attempts[0].reasons.length, 4);
  });

  it('crew screen (public/crew.js) renders only STOP reasons on STOP outcome and still renders RECHECK reasons on RECHECK outcome', async () => {
    // 1. STOP job carrying mixed STOP + RECHECK reasons -> crew screen must show ONLY STOP reason
    const stopDom = runCrewScriptInFakeDom({
      async fetchImpl() {
        return {
          status: 200,
          ok: true,
          async json() {
            return {
              job: {
                jobId: 'job-stop-ui',
                status: 'STOP',
                latestOutcome: 'STOP',
                canStartNewAttempt: false,
                activeAttempt: null,
                attempts: [],
                stopReasons: [
                  {
                    code: 'READING_OUT_OF_RANGE',
                    severity: 'STOP',
                    audience: 'crew',
                    message: 'One or more gas readings are out of range. Do not enter.',
                  },
                  {
                    code: 'PHOTO_PROBLEM',
                    severity: 'RECHECK',
                    audience: 'crew',
                    message: 'Detector photo could not be verified. Retake a clear photo.',
                  },
                  {
                    code: 'SIMULATION_MARKER_INVALID',
                    severity: 'RECHECK',
                    audience: 'crew',
                    message: 'Required training card marker was not verified. Recheck required.',
                  },
                ],
                updatedAt: '2026-12-28T20:01:00.000Z',
              },
            };
          },
        };
      },
    });

    await new Promise((r) => setImmediate(r));
    const renderedStopItems = stopDom.elements
      .get('outcome-reasons')
      .children.map((c) => c.textContent);
    assert.deepEqual(renderedStopItems, [
      'One or more gas readings are out of range. Do not enter.',
    ]);

    // 2. RECHECK job -> crew screen still renders RECHECK reasons normally
    const recheckDom = runCrewScriptInFakeDom({
      async fetchImpl() {
        return {
          status: 200,
          ok: true,
          async json() {
            return {
              job: {
                jobId: 'job-recheck-ui',
                status: 'OPEN',
                latestOutcome: 'RECHECK',
                canStartNewAttempt: true,
                activeAttempt: null,
                attempts: [
                  {
                    attemptId: 'att-1',
                    state: 'FINISHED',
                    outcome: 'RECHECK',
                    reasons: [
                      {
                        code: 'PHOTO_PROBLEM',
                        severity: 'RECHECK',
                        audience: 'crew',
                        message: 'Detector photo could not be verified. Retake a clear photo.',
                      },
                    ],
                  },
                ],
                stopReasons: [],
                updatedAt: '2026-12-28T20:02:00.000Z',
              },
            };
          },
        };
      },
    });

    await new Promise((r) => setImmediate(r));
    const renderedRecheckItems = recheckDom.elements
      .get('outcome-reasons')
      .children.map((c) => c.textContent);
    assert.deepEqual(renderedRecheckItems, [
      'Detector photo could not be verified. Retake a clear photo.',
    ]);
  });
});
