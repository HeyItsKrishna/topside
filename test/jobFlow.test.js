'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApp } = require('../src/app');
const { createFakeFirestore } = require('./helpers/fakeFirestore');

const VALID_TYPED = Object.freeze({
  o2: '20.9',
  co: '0',
  h2s: '0',
  lel: '0',
});

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const PROHIBITED_WORD_RE = new RegExp(['s', 'a', 'f', 'e'].join(''), 'i');
const ENTRY_PERMISSION_RE = /\b(permit|permitted|cleared to enter|may enter|allowed to enter)\b/i;
const VALID_OUTCOMES = new Set(['STOP', 'RECHECK', 'NO STOP FOUND', 'UNVERIFIED']);

function createManualClock(initialIso = '2026-12-28T18:00:00.000Z') {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => currentMs,
    advance: (ms) => {
      currentMs += ms;
    },
    setIso: (iso) => {
      currentMs = Date.parse(iso);
    },
  };
}

function makeMatchingPhoto(controlCode, overrides = {}) {
  return {
    readings: {
      o2: { value: '20.9', unit: '%' },
      co: { value: '0', unit: 'ppm' },
      h2s: { value: '0', unit: 'ppm' },
      lel: { value: '0', unit: '%LEL' },
      ...(overrides.readings || {}),
    },
    controlCode,
    displayState: 'normal',
    photoProblem: 'none',
    simulationMarker: true,
    ...overrides,
  };
}

function extractTokenFromHashLink(link, expectedPath) {
  const url = new URL(link);
  assert.equal(url.pathname, expectedPath);
  assert.ok(url.hash.startsWith('#') && url.hash.length > 20, `Expected long token in hash: ${link}`);
  return url.hash.slice(1);
}

function assertCleanPayload(body) {
  const text = JSON.stringify(body);
  assert.equal(PROHIBITED_WORD_RE.test(text), false, `Prohibited wording found in payload: ${text}`);
  assert.equal(ENTRY_PERMISSION_RE.test(text), false, `Entry permission wording found in payload: ${text}`);
}

function assertCrewResponseSafety(body, forbiddenPhotoStrings = []) {
  assertCleanPayload(body);
  const text = JSON.stringify(body);

  assert.equal(text.includes('photoSummary'), false, 'Crew payload must not contain photoSummary');
  assert.equal(text.includes('crewTokenHash'), false, 'Crew payload must not contain token hashes');
  assert.equal(text.includes('supervisorTokenHash'), false, 'Crew payload must not contain token hashes');

  for (const forbidden of forbiddenPhotoStrings) {
    assert.equal(text.includes(forbidden), false, `Crew payload leaked photo-derived value: ${forbidden}`);
  }

  const checkReasons = (reasons) => {
    if (!Array.isArray(reasons)) return;
    for (const reason of reasons) {
      assert.equal(
        reason.audience,
        'crew',
        `Crew response must only include audience="crew" reasons, got: ${JSON.stringify(reason)}`
      );
    }
  };

  if (body.job) {
    if (body.job.latestOutcome !== null && body.job.latestOutcome !== undefined) {
      assert.ok(VALID_OUTCOMES.has(body.job.latestOutcome), `Invalid outcome: ${body.job.latestOutcome}`);
    }
    checkReasons(body.job.stopReasons);
    if (body.job.activeAttempt) {
      checkReasons(body.job.activeAttempt.reasons);
    }
    if (Array.isArray(body.job.attempts)) {
      for (const a of body.job.attempts) {
        if (a.outcome !== null && a.outcome !== undefined) {
          assert.ok(VALID_OUTCOMES.has(a.outcome), `Invalid attempt outcome: ${a.outcome}`);
        }
        checkReasons(a.reasons);
      }
    }
  }
  if (body.attempt) {
    if (body.attempt.outcome !== null && body.attempt.outcome !== undefined) {
      assert.ok(VALID_OUTCOMES.has(body.attempt.outcome), `Invalid attempt outcome: ${body.attempt.outcome}`);
    }
    checkReasons(body.attempt.reasons);
  }
  if (body.outcome !== null && body.outcome !== undefined) {
    assert.ok(VALID_OUTCOMES.has(body.outcome), `Invalid outcome: ${body.outcome}`);
  }
}

async function startTestServer({ db, clock, photoReader, randomInt } = {}) {
  const fakeDb = db || createFakeFirestore();
  const testClock = clock || createManualClock();
  const app = createApp({
    db: fakeDb,
    clock: testClock,
    photoReader,
    photoReaderOptions: photoReader ? undefined : { env: {} },
    randomInt,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function close() {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }

  return { db: fakeDb, clock: testClock, baseUrl, close };
}

async function apiJson(baseUrl, path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

async function apiPhoto(baseUrl, attemptId, token, imageBuffer = SAMPLE_JPEG, contentType = 'image/jpeg') {
  const headers = { 'Content-Type': contentType };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}/api/crew/attempts/${attemptId}/photo`, {
    method: 'POST',
    headers,
    body: imageBuffer,
  });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

describe('Task 3 — Job creation, tokens & role authorization', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await startTestServer();
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('creates a job with hash-fragment crew & supervisor links, stores only token hashes, and enforces roles', async () => {
    const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
    assert.equal(created.status, 201);
    assertCleanPayload(created.data);
    assert.equal(typeof created.data.jobId, 'string');
    assert.match(created.headers.get('cache-control') || '', /no-store/i);

    const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
    const supervisorToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');
    assert.notEqual(crewToken, supervisorToken);

    // Persistence must NEVER contain plaintext tokens
    const rawDump = JSON.stringify(ctx.db._dumpAll());
    assert.equal(rawDump.includes(crewToken), false, 'Plaintext crew token must never be persisted');
    assert.equal(rawDump.includes(supervisorToken), false, 'Plaintext supervisor token must never be persisted');

    // Missing or invalid token -> 401
    assert.equal((await apiJson(ctx.baseUrl, '/api/crew/job')).status, 401);
    assert.equal((await apiJson(ctx.baseUrl, '/api/crew/job', { token: 'invalid-token' })).status, 401);
    assert.equal((await apiJson(ctx.baseUrl, '/api/supervisor/job')).status, 401);
    assert.equal((await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: 'invalid-token' })).status, 401);

    // Role isolation -> 403 when wrong role token is presented
    assert.equal((await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: crewToken })).status, 403);
    assert.equal((await apiJson(ctx.baseUrl, '/api/crew/job', { token: supervisorToken })).status, 403);
    assert.equal(
      (await apiJson(ctx.baseUrl, '/api/crew/attempts', { method: 'POST', token: supervisorToken, body: { typed: VALID_TYPED } })).status,
      403
    );
    assert.equal(
      (await apiJson(ctx.baseUrl, '/api/crew/no-monitor', { method: 'POST', token: supervisorToken })).status,
      403
    );

    // Authorized crew & supervisor reads succeed and never return tokens or hashes
    const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
    assert.equal(crewView.status, 200);
    assertCrewResponseSafety(crewView.data, [crewToken, supervisorToken]);
    assert.equal(crewView.data.job.status, 'OPEN');

    const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supervisorToken });
    assert.equal(supView.status, 200);
    assertCleanPayload(supView.data);
    assert.equal(JSON.stringify(supView.data).includes(crewToken), false);
    assert.equal(JSON.stringify(supView.data).includes(supervisorToken), false);
    assert.equal(JSON.stringify(supView.data).includes('TokenHash'), false);
    assert.equal(supView.data.job.status, 'OPEN');
  });
});

describe('Task 3 — Crew blind entry, server lock, 4-digit codes, and page refresh restore', () => {
  it('rejects blank/unreadable values without locking; handles typed STOP, typed RECHECK, unique codes, and refresh restore', async () => {
    // Deterministic sequence that attempts a repeat first on second code generation
    const codeSequence = [427, 427, 8192];
    let codeIndex = 0;
    const ctx = await startTestServer({
      randomInt: () => codeSequence[Math.min(codeIndex++, codeSequence.length - 1)],
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');

      // Blank/unreadable rejected (400) and cannot lock
      const invalidRes = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: { o2: '20.9', co: '', h2s: '0', lel: '0' } },
      });
      assert.equal(invalidRes.status, 400);
      assertCrewResponseSafety(invalidRes.data);

      const afterInvalid = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(afterInvalid.data.job.activeAttempt, null);
      assert.equal(afterInvalid.data.job.attempts.length, 0);

      // Typed negative CO -> RECHECK, no code issued, allows starting a new attempt
      const negRes = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: { o2: '20.9', co: '-1', h2s: '0', lel: '0' } },
      });
      assert.equal(negRes.status, 201);
      assert.equal(negRes.data.outcome, 'RECHECK');
      assert.equal(negRes.data.attempt.controlCode, null);
      assertCrewResponseSafety(negRes.data);

      // Valid in-range -> locks attempt, issues 4-digit code "0427" with 5-minute expiry
      const locked1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(locked1.status, 201);
      assert.equal(locked1.data.attempt.state, 'LOCKED');
      assert.equal(locked1.data.attempt.controlCode, '0427');
      assert.equal(locked1.data.attempt.controlCodeExpired, false);
      assertCrewResponseSafety(locked1.data);

      // At most one open attempt while active LOCKED code is not expired
      const duplicateOpen = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(duplicateOpen.status, 409);

      // Requirement #4: After a page refresh, GET /api/crew/job restores the open attempt and its 4-digit code
      const refreshed = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(refreshed.status, 200);
      assert.equal(refreshed.data.job.activeAttempt.attemptId, locked1.data.attempt.attemptId);
      assert.equal(refreshed.data.job.activeAttempt.state, 'LOCKED');
      assert.equal(refreshed.data.job.activeAttempt.controlCode, '0427');
      assert.deepEqual(refreshed.data.job.activeAttempt.typed, VALID_TYPED);

      // Submit photo with default stub reader -> UNVERIFIED ("reader not connected")
      const photoRes = await apiPhoto(ctx.baseUrl, locked1.data.attempt.attemptId, crewToken);
      assert.equal(photoRes.status, 200);
      assert.equal(photoRes.data.outcome, 'UNVERIFIED');
      assert.ok(
        photoRes.data.attempt.reasons.some((r) => r.audience === 'crew' && r.message.includes('reader not connected'))
      );
      assertCrewResponseSafety(photoRes.data);

      // Photos must NEVER be stored in persistence
      const dumpAfterPhoto = JSON.stringify(ctx.db._dumpAll());
      assert.equal(dumpAfterPhoto.includes(SAMPLE_JPEG.toString('base64')), false);
      assert.equal(dumpAfterPhoto.includes('JFIF'), false);

      // UNVERIFIED allows starting a new attempt, and code must NOT repeat "0427" -> gets "8192"
      const locked2 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(locked2.status, 201);
      assert.equal(locked2.data.attempt.controlCode, '8192');
      assert.notEqual(locked2.data.attempt.controlCode, '0427');
    } finally {
      await ctx.close();
    }
  });

  it('typed out-of-range or OL/OVER triggers final STOP with no code and blocks all future attempts', async () => {
    const ctx = await startTestServer();
    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const stopRes = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: { o2: '20.9', co: 'OL', h2s: '0', lel: '0' } },
      });
      assert.equal(stopRes.status, 201);
      assert.equal(stopRes.data.outcome, 'STOP');
      assert.equal(stopRes.data.attempt.controlCode, null);
      assert.equal(stopRes.data.job.status, 'STOP');
      assert.equal(stopRes.data.job.latestOutcome, 'STOP');
      assertCrewResponseSafety(stopRes.data);

      // Further attempts blocked
      const blocked = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.data.outcome, 'STOP');
      assert.equal(blocked.data.job.status, 'STOP');

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.status, 'STOP');
      assert.equal(supView.data.job.latestOutcome, 'STOP');
    } finally {
      await ctx.close();
    }
  });
});

describe('Task 3 — Requirement #2 (NO STOP FOUND -> new check clears latestOutcome) & #5 (expired LOCKED attempt)', () => {
  it('allows starting a new check after NO STOP FOUND and clears latestOutcome when the new attempt starts', async () => {
    let readerCode = null;
    const ctx = await startTestServer({
      photoReader: {
        async readDetectorPhoto() {
          return { status: 'OK', photo: makeMatchingPhoto(readerCode) };
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      readerCode = a1.data.attempt.controlCode;

      const p1 = await apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);
      assert.equal(p1.status, 200);
      assert.equal(p1.data.outcome, 'NO STOP FOUND');
      assert.equal(p1.data.job.latestOutcome, 'NO STOP FOUND');

      // Start a second check after NO STOP FOUND
      const a2 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(a2.status, 201);
      assert.equal(a2.data.attempt.state, 'LOCKED');
      assert.equal(a2.data.job.latestOutcome, null, 'Starting a new check must clear old NO STOP FOUND latestOutcome');

      // Both crew and supervisor views must NOT show old NO STOP FOUND as current
      const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(crewView.data.job.latestOutcome, null);

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.latestOutcome, null);
    } finally {
      await ctx.close();
    }
  });

  it('expired LOCKED attempt can still submit a photo (and dangerous photo still yields STOP)', async () => {
    let readerCalled = false;
    let readerCode = null;
    const ctx = await startTestServer({
      photoReader: {
        async readDetectorPhoto() {
          readerCalled = true;
          return {
            status: 'OK',
            photo: makeMatchingPhoto(readerCode, {
              readings: {
                o2: { value: '20.9', unit: '%' },
                co: { value: '0', unit: 'ppm' },
                h2s: { value: '15.75', unit: 'ppm' },
                lel: { value: '0', unit: '%LEL' },
              },
            }),
          };
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      readerCode = a1.data.attempt.controlCode;

      // Advance past 5-minute expiry
      ctx.clock.advance(5 * 60 * 1000 + 1);

      const p1 = await apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);
      assert.equal(readerCalled, true, 'Expired control code must still proceed to photo read');
      assert.equal(p1.status, 200);
      assert.equal(p1.data.outcome, 'STOP', 'Dangerous photo with expired code must still STOP');
      assert.equal(p1.data.job.status, 'STOP');
      assertCrewResponseSafety(p1.data, ['15.75']);

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.attempts[0].controlCodeExpiredAtSubmit, true);
      assert.equal(supView.data.job.attempts[0].controlCodeUsed, true);
    } finally {
      await ctx.close();
    }
  });

  it('expired LOCKED attempt allows crew to start a new attempt, closing the old LOCKED attempt as UNVERIFIED', async () => {
    const ctx = await startTestServer();
    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      const oldAttemptId = a1.data.attempt.attemptId;
      const oldCode = a1.data.attempt.controlCode;

      // Still before expiry -> cannot start a new attempt
      ctx.clock.advance(5 * 60 * 1000);
      const stillOpen = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(stillOpen.status, 409);

      // Advance 1ms past 5-minute expiry -> refresh shows expired & canStartNewAttempt=true
      ctx.clock.advance(1);
      const refreshed = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(refreshed.data.job.activeAttempt.attemptId, oldAttemptId);
      assert.equal(refreshed.data.job.activeAttempt.controlCodeExpired, true);
      assert.equal(refreshed.data.job.canStartNewAttempt, true);

      // Crew starts a new attempt -> closes old LOCKED attempt as UNVERIFIED
      const a2 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(a2.status, 201);
      assert.notEqual(a2.data.attempt.attemptId, oldAttemptId);
      assert.notEqual(a2.data.attempt.controlCode, oldCode);
      assert.equal(a2.data.attempt.state, 'LOCKED');

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      const closedOld = supView.data.job.attempts.find((a) => a.attemptId === oldAttemptId);
      assert.equal(closedOld.state, 'FINISHED');
      assert.equal(closedOld.outcome, 'UNVERIFIED');
    } finally {
      await ctx.close();
    }
  });
});

describe('Task 3 — Requirement #3 (STOP everywhere + No Monitor closes open attempts) & #6 (America/Los_Angeles daily_counts)', () => {
  it('No monitor on site logs immediate STOP and closes an open LOCKED attempt', async () => {
    const ctx = await startTestServer();
    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const locked = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      const openAttemptId = locked.data.attempt.attemptId;

      const noMon = await apiJson(ctx.baseUrl, '/api/crew/no-monitor', {
        method: 'POST',
        token: crewToken,
      });
      assert.equal(noMon.status, 200);
      assert.equal(noMon.data.outcome, 'STOP');
      assert.equal(noMon.data.job.status, 'STOP');
      assert.equal(noMon.data.job.latestOutcome, 'STOP');
      assert.equal(noMon.data.job.activeAttempt, null);
      assertCrewResponseSafety(noMon.data);

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.status, 'STOP');
      assert.equal(supView.data.job.latestOutcome, 'STOP');
      const closedAttempt = supView.data.job.attempts.find((a) => a.attemptId === openAttemptId);
      assert.equal(closedAttempt.state, 'FINISHED');
      assert.notEqual(closedAttempt.state, 'LOCKED');

      // Submitting a photo for that attempt afterwards still shows STOP and never runs reader
      const latePhoto = await apiPhoto(ctx.baseUrl, openAttemptId, crewToken);
      assert.equal(latePhoto.data.job.status, 'STOP');
      assert.equal(latePhoto.data.job.latestOutcome, 'STOP');
      assert.equal(latePhoto.data.outcome, 'STOP');
    } finally {
      await ctx.close();
    }
  });

  it('if No monitor marks job STOP during an in-flight read that returns NO STOP FOUND, every response (including photo submit) shows STOP', async () => {
    let resolveReader;
    const readerStarted = new Promise((resolve) => {
      resolveReader = { signalStarted: resolve };
    });
    const readerDone = new Promise((resolve) => {
      resolveReader.finish = resolve;
    });

    let activeCode = null;
    const ctx = await startTestServer({
      photoReader: {
        async readDetectorPhoto() {
          resolveReader.signalStarted();
          return readerDone;
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      activeCode = a1.data.attempt.controlCode;

      // Start in-flight photo submission
      const photoPromise = apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);
      await readerStarted;

      // Crew hits "No monitor on site" while photo read is in-flight
      const noMon = await apiJson(ctx.baseUrl, '/api/crew/no-monitor', {
        method: 'POST',
        token: crewToken,
      });
      assert.equal(noMon.status, 200);
      assert.equal(noMon.data.job.status, 'STOP');
      assert.equal(noMon.data.job.latestOutcome, 'STOP');
      assert.equal(noMon.data.job.activeAttempt, null);

      // Now in-flight read finishes with NO STOP FOUND
      resolveReader.finish({ status: 'OK', photo: makeMatchingPhoto(activeCode) });
      const photoRes = await photoPromise;

      // Photo submit response MUST show STOP as the job result, NOT NO STOP FOUND
      assert.equal(photoRes.data.job.status, 'STOP');
      assert.equal(photoRes.data.job.latestOutcome, 'STOP');
      assert.equal(photoRes.data.jobOutcome, 'STOP');
      assert.equal(photoRes.data.outcome, 'STOP');
      assertCrewResponseSafety(photoRes.data);

      // Subsequent crew & supervisor views both show STOP
      const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(crewView.data.job.status, 'STOP');
      assert.equal(crewView.data.job.latestOutcome, 'STOP');

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.status, 'STOP');
      assert.equal(supView.data.job.latestOutcome, 'STOP');
      const attempt1 = supView.data.job.attempts.find((a) => a.attemptId === a1.data.attempt.attemptId);
      assert.equal(attempt1.state, 'FINISHED');
      assert.notEqual(attempt1.outcome, 'NO STOP FOUND');
    } finally {
      await ctx.close();
    }
  });

  it('keys daily_counts by America/Los_Angeles date (PST/PDT) instead of UTC', async () => {
    // 2026-12-29T03:30:00.000Z is 2026-12-28 19:30:00 PST in America/Los_Angeles
    const clock = createManualClock('2026-12-29T03:30:00.000Z');
    const ctx = await startTestServer({ clock });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      await apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);

      assert.equal(ctx.db._getRaw('daily_counts/2026-12-28')?.count, 1);
      assert.equal(ctx.db._getRaw('daily_counts/2026-12-29'), null);

      // Move to summer PDT: 2026-07-01T06:30:00.000Z is 2026-06-30 23:30:00 PDT in America/Los_Angeles
      clock.setIso('2026-07-01T06:30:00.000Z');
      const a2 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      await apiPhoto(ctx.baseUrl, a2.data.attempt.attemptId, crewToken);

      assert.equal(ctx.db._getRaw('daily_counts/2026-06-30')?.count, 1);
      assert.equal(ctx.db._getRaw('daily_counts/2026-07-01'), null);
    } finally {
      await ctx.close();
    }
  });
});

describe('Task 3 — Two-transaction flow, concurrency, 90-second timeout, late STOP, and crew isolation', () => {
  it('runs reader outside any DB transaction, handles duplicate submit ("reading in progress" and finished), and increments daily count once', async () => {
    let readerActiveTxCount = -1;
    let releaseReader;
    let signalReaderStarted;
    const readerStarted = new Promise((r) => {
      signalReaderStarted = r;
    });
    const readerGate = new Promise((r) => {
      releaseReader = r;
    });

    const db = createFakeFirestore();
    const clock = createManualClock('2026-12-28T20:00:00.000Z');
    let readerCallCount = 0;

    const ctx = await startTestServer({
      db,
      clock,
      photoReader: {
        async readDetectorPhoto() {
          readerCallCount += 1;
          readerActiveTxCount = db._getActiveTransactionCount();
          signalReaderStarted();
          return readerGate;
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      const attemptId = a1.data.attempt.attemptId;
      const code = a1.data.attempt.controlCode;

      // Start first photo submit
      const firstSubmitPromise = apiPhoto(ctx.baseUrl, attemptId, crewToken);
      await readerStarted;

      // Reader MUST run outside any database transaction
      assert.equal(readerActiveTxCount, 0, 'Photo reader must run outside database transactions');

      // Duplicate/second submit while first is still READING -> "reading in progress"
      const secondSubmit = await apiPhoto(ctx.baseUrl, attemptId, crewToken);
      assert.equal(secondSubmit.status, 202);
      assert.equal(secondSubmit.data.message, 'reading in progress');
      assertCrewResponseSafety(secondSubmit.data);

      // Finish first read -> NO STOP FOUND
      releaseReader({ status: 'OK', photo: makeMatchingPhoto(code) });
      const firstSubmit = await firstSubmitPromise;
      assert.equal(firstSubmit.status, 200);
      assert.equal(firstSubmit.data.outcome, 'NO STOP FOUND');

      // Third submit after finished -> returns stored finished result without re-reading
      const thirdSubmit = await apiPhoto(ctx.baseUrl, attemptId, crewToken);
      assert.equal(thirdSubmit.status, 200);
      assert.equal(thirdSubmit.data.outcome, 'NO STOP FOUND');

      assert.equal(readerCallCount, 1, 'Reader must only run once');
      assert.equal(db._getRaw('daily_counts/2026-12-28')?.count, 1, 'Daily count must increment only once');
    } finally {
      await ctx.close();
    }
  });

  it('treats READING > 90s as UNVERIFIED, allows a new attempt, and still applies a late STOP after a subsequent NO STOP FOUND attempt', async () => {
    let finishAttempt1Read;
    let signalAttempt1Started;
    const attempt1Started = new Promise((r) => {
      signalAttempt1Started = r;
    });
    const attempt1Gate = new Promise((r) => {
      finishAttempt1Read = r;
    });

    let callNum = 0;
    let code2 = null;
    const clock = createManualClock('2026-12-28T20:00:00.000Z');

    const ctx = await startTestServer({
      clock,
      photoReader: {
        async readDetectorPhoto() {
          callNum += 1;
          if (callNum === 1) {
            signalAttempt1Started();
            return attempt1Gate;
          }
          return { status: 'OK', photo: makeMatchingPhoto(code2) };
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      const attempt1Id = a1.data.attempt.attemptId;
      const code1 = a1.data.attempt.controlCode;

      const photo1Promise = apiPhoto(ctx.baseUrl, attempt1Id, crewToken);
      await attempt1Started;

      // At exactly 90s -> still reading, cannot start new attempt
      clock.advance(90 * 1000);
      const at90 = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(at90.data.job.activeAttempt.state, 'READING');
      assert.equal(at90.data.job.canStartNewAttempt, false);

      // At 90s + 1ms -> treated/displayed as UNVERIFIED and allows starting a new attempt
      clock.advance(1);
      const after90 = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(after90.data.job.activeAttempt.outcome, 'UNVERIFIED');
      assert.equal(after90.data.job.activeAttempt.timedOut, true);
      assert.equal(after90.data.job.canStartNewAttempt, true);

      // Crew starts attempt 2 and attempt 2 finishes NO STOP FOUND
      const a2 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });
      assert.equal(a2.status, 201);
      code2 = a2.data.attempt.controlCode;

      const p2 = await apiPhoto(ctx.baseUrl, a2.data.attempt.attemptId, crewToken);
      assert.equal(p2.status, 200);
      assert.equal(p2.data.outcome, 'NO STOP FOUND');

      // NOW attempt 1's late read returns STOP (O2 = 18.0) -> MUST mark attempt 1 & job as STOP!
      finishAttempt1Read({
        status: 'OK',
        photo: makeMatchingPhoto(code1, {
          readings: {
            o2: { value: '18.0', unit: '%' },
            co: { value: '0', unit: 'ppm' },
            h2s: { value: '0', unit: 'ppm' },
            lel: { value: '0', unit: '%LEL' },
          },
        }),
      });
      const photo1Res = await photo1Promise;
      assert.equal(photo1Res.data.outcome, 'STOP');
      assert.equal(photo1Res.data.job.status, 'STOP');
      assert.equal(photo1Res.data.job.latestOutcome, 'STOP');
      assertCrewResponseSafety(photo1Res.data, ['18.0']);

      // Both crew and supervisor now see job as STOP
      const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assert.equal(crewView.data.job.status, 'STOP');
      assert.equal(crewView.data.job.latestOutcome, 'STOP');

      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      assert.equal(supView.data.job.status, 'STOP');
      assert.equal(supView.data.job.latestOutcome, 'STOP');
      const supA1 = supView.data.job.attempts.find((a) => a.attemptId === attempt1Id);
      assert.equal(supA1.outcome, 'STOP');
      assert.equal(supA1.lateStopRecorded, true);
    } finally {
      await ctx.close();
    }
  });

  it('does NOT allow a late NO STOP FOUND (>90s) to overwrite timed-out UNVERIFIED', async () => {
    let finishRead;
    let signalStarted;
    const started = new Promise((r) => {
      signalStarted = r;
    });
    const gate = new Promise((r) => {
      finishRead = r;
    });

    const clock = createManualClock('2026-12-28T20:00:00.000Z');
    const ctx = await startTestServer({
      clock,
      photoReader: {
        async readDetectorPhoto() {
          signalStarted();
          return gate;
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');

      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: VALID_TYPED },
      });

      const photoPromise = apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);
      await started;

      // Advance past 90s before reader finishes
      clock.advance(91 * 1000);
      finishRead({ status: 'OK', photo: makeMatchingPhoto(a1.data.attempt.controlCode) });

      const photoRes = await photoPromise;
      assert.equal(photoRes.data.outcome, 'UNVERIFIED');
      assert.equal(photoRes.data.job.latestOutcome, 'UNVERIFIED');
    } finally {
      await ctx.close();
    }
  });

  it('enforces readId match in Transaction 2 and never leaks photo-derived values or supervisor reasons to crew', async () => {
    let finishRead;
    let signalStarted;
    const started = new Promise((r) => {
      signalStarted = r;
    });
    const gate = new Promise((r) => {
      finishRead = r;
    });

    const db = createFakeFirestore();
    const ctx = await startTestServer({
      db,
      photoReader: {
        async readDetectorPhoto() {
          signalStarted();
          return gate;
        },
      },
    });

    try {
      const created = await apiJson(ctx.baseUrl, '/api/jobs', { method: 'POST' });
      const crewToken = extractTokenFromHashLink(created.data.crewLink, '/crew');
      const supToken = extractTokenFromHashLink(created.data.supervisorLink, '/supervisor');

      // Test 1: Photo mismatch returns RECHECK; crew NEVER sees photo value "27.45" or wrong code "9999"
      const a1 = await apiJson(ctx.baseUrl, '/api/crew/attempts', {
        method: 'POST',
        token: crewToken,
        body: { typed: { o2: '20.9', co: '12', h2s: '0', lel: '0' } },
      });

      const p1Promise = apiPhoto(ctx.baseUrl, a1.data.attempt.attemptId, crewToken);
      await started;
      finishRead({
        status: 'OK',
        photo: {
          readings: {
            o2: { value: '20.9', unit: '%' },
            co: { value: '27.45', unit: 'ppm' },
            h2s: { value: '0', unit: 'ppm' },
            lel: { value: '0', unit: '%LEL' },
          },
          controlCode: '9999',
          displayState: 'normal',
          photoProblem: 'none',
          simulationMarker: true,
        },
      });

      const p1 = await p1Promise;
      assert.equal(p1.status, 200);
      assert.equal(p1.data.outcome, 'RECHECK');
      assertCrewResponseSafety(p1.data, ['27.45', '9999']);

      const crewView = await apiJson(ctx.baseUrl, '/api/crew/job', { token: crewToken });
      assertCrewResponseSafety(crewView.data, ['27.45', '9999']);

      // Supervisor DOES see full detail & photoSummary
      const supView = await apiJson(ctx.baseUrl, '/api/supervisor/job', { token: supToken });
      const supAttempt = supView.data.job.attempts[0];
      assert.equal(supAttempt.photoSummary.readings.co.value, '27.45');
      assert.ok(supAttempt.reasons.some((r) => r.audience === 'supervisor' && r.message.includes('27.45')));

      // Test 2: readId mismatch prevents Transaction 2 from overwriting attempt
      let finishRead2;
      let signalStarted2;
      const started2 = new Promise((r) => {
        signalStarted2 = r;
      });
      const gate2 = new Promise((r) => {
        finishRead2 = r;
      });
      const ctx2 = await startTestServer({
        db,
        photoReader: {
          async readDetectorPhoto() {
            signalStarted2();
            return gate2;
          },
        },
      });

      try {
        const a2 = await apiJson(ctx2.baseUrl, '/api/crew/attempts', {
          method: 'POST',
          token: crewToken,
          body: { typed: VALID_TYPED },
        });
        const attempt2Id = a2.data.attempt.attemptId;
        const p2Promise = apiPhoto(ctx2.baseUrl, attempt2Id, crewToken);
        await started2;

        // Tamper readId in store to simulate a stale readId arriving at Transaction 2
        const attemptDocRef = db
          .collection('jobs')
          .doc(created.data.jobId)
          .collection('attempts')
          .doc(attempt2Id);
        await attemptDocRef.update({ readId: 'different-read-id' });

        finishRead2({ status: 'OK', photo: makeMatchingPhoto(a2.data.attempt.controlCode) });
        await p2Promise;

        const storedAfter = (await attemptDocRef.get()).data();
        assert.equal(storedAfter.state, 'READING', 'Transaction 2 must not write when readId does not match');
        assert.equal(storedAfter.outcome, null);
      } finally {
        await ctx2.close();
      }
    } finally {
      await ctx.close();
    }
  });
});
