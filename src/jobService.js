'use strict';

const crypto = require('node:crypto');
const {
  OUTCOMES,
  AUDIENCES,
  evaluateGasCheck,
  evaluateTypedReadings,
} = require('./gasCheckRules');
const {
  createPhotoReader,
  TRAINING_SIMULATED_CARD_LABEL,
} = require('./photoReader');

const STATUS_UNVERIFIED = 'UNVERIFIED';
const CODE_TTL_MS = 5 * 60 * 1000;
const READING_TIMEOUT_MS = 90 * 1000;
const MAX_CODE_ATTEMPTS = 200;
const VALID_ATTEMPT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RESERVED_DOC_ID_RE = /^__.*__$/;

const LA_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function formatLosAngelesDateKey(ms) {
  const parts = LA_DATE_FORMATTER.formatToParts(new Date(ms));
  const year = parts.find((p) => p.type === 'year').value;
  const month = parts.find((p) => p.type === 'month').value;
  const day = parts.find((p) => p.type === 'day').value;
  return `${year}-${month}-${day}`;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidAttemptId(attemptId) {
  return (
    typeof attemptId === 'string' &&
    VALID_ATTEMPT_ID_RE.test(attemptId) &&
    !RESERVED_DOC_ID_RE.test(attemptId)
  );
}

function toNullIfUndefined(value) {
  return value === undefined ? null : value;
}

function sanitizeReadingEntryForStorage(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { value: null, unit: null };
  }
  return {
    value: toNullIfUndefined(entry.value),
    unit: toNullIfUndefined(entry.unit),
  };
}

function sanitizePhotoForStorage(photo) {
  if (!photo || typeof photo !== 'object' || Array.isArray(photo)) {
    return null;
  }
  const readings =
    photo.readings && typeof photo.readings === 'object' && !Array.isArray(photo.readings)
      ? photo.readings
      : null;

  return {
    readings: {
      o2: sanitizeReadingEntryForStorage(readings ? readings.o2 : null),
      co: sanitizeReadingEntryForStorage(readings ? readings.co : null),
      h2s: sanitizeReadingEntryForStorage(readings ? readings.h2s : null),
      lel: sanitizeReadingEntryForStorage(readings ? readings.lel : null),
    },
    controlCode: toNullIfUndefined(photo.controlCode),
    displayState: toNullIfUndefined(photo.displayState),
    photoProblem: toNullIfUndefined(photo.photoProblem),
    simulationMarker: toNullIfUndefined(photo.simulationMarker),
  };
}

function sanitizeReasonsForStorage(reasons) {
  if (!Array.isArray(reasons)) {
    return [];
  }
  const sanitized = [];
  for (const r of reasons) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      continue;
    }
    sanitized.push({
      code: toNullIfUndefined(r.code),
      severity: toNullIfUndefined(r.severity),
      audience: toNullIfUndefined(r.audience),
      message: toNullIfUndefined(r.message),
    });
  }
  return sanitized;
}

function makeDualReasons(code, severity, crewMessage, supervisorMessage) {
  return sanitizeReasonsForStorage([
    {
      code,
      severity,
      audience: AUDIENCES.CREW,
      message: crewMessage,
    },
    {
      code,
      severity,
      audience: AUDIENCES.SUPERVISOR,
      message: supervisorMessage,
    },
  ]);
}

function timeoutReasons() {
  return makeDualReasons(
    'READING_TIMED_OUT',
    STATUS_UNVERIFIED,
    'Photo reading timed out after 90 seconds. Start a new attempt to recheck.',
    'Photo reading exceeded the 90-second threshold and is treated as UNVERIFIED.'
  );
}

function expiredSupersededReasons() {
  return makeDualReasons(
    'CONTROL_CODE_EXPIRED_SUPERSEDED',
    STATUS_UNVERIFIED,
    'Previous attempt closed because its control code expired before photo submission.',
    'Previous LOCKED attempt closed as UNVERIFIED when crew started a new attempt after code expiry.'
  );
}

function noMonitorStopReasons() {
  return makeDualReasons(
    'NO_MONITOR_ON_SITE',
    OUTCOMES.STOP,
    'No gas monitor on site. Do not enter.',
    'Crew reported no gas monitor on site. Job marked STOP.'
  );
}

function closedByNoMonitorReasons() {
  return makeDualReasons(
    'CLOSED_BY_NO_MONITOR',
    STATUS_UNVERIFIED,
    'Attempt closed because no gas monitor on site was reported.',
    'Open attempt closed as UNVERIFIED when crew reported no gas monitor on site.'
  );
}

function filterCrewReasons(reasons, outcome = null) {
  if (!Array.isArray(reasons)) {
    return [];
  }
  return reasons
    .filter(
      (r) =>
        r &&
        r.audience === AUDIENCES.CREW &&
        (outcome !== OUTCOMES.STOP || r.severity === OUTCOMES.STOP)
    )
    .map((r) => ({
      code: toNullIfUndefined(r.code),
      severity: toNullIfUndefined(r.severity),
      audience: AUDIENCES.CREW,
      message: toNullIfUndefined(r.message),
    }));
}

function normalizeTypedSnapshot(typed) {
  return {
    o2: typeof typed.o2 === 'string' ? typed.o2.replace(/^ +| +$/g, '') : '',
    co: typeof typed.co === 'string' ? typed.co.replace(/^ +| +$/g, '') : '',
    h2s: typeof typed.h2s === 'string' ? typed.h2s.replace(/^ +| +$/g, '') : '',
    lel: typeof typed.lel === 'string' ? typed.lel.replace(/^ +| +$/g, '') : '',
  };
}

function generateUniqueControlCode(usedCodes, randomIntFn) {
  const usedSet = new Set(Array.isArray(usedCodes) ? usedCodes : []);
  if (usedSet.size >= 10000) {
    throw new Error('All 4-digit control codes have been exhausted for this job.');
  }

  for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) {
    const candidate = String(randomIntFn(0, 10000)).padStart(4, '0');
    if (!usedSet.has(candidate)) {
      return candidate;
    }
  }

  const start = randomIntFn(0, 10000);
  for (let offset = 0; offset < 10000; offset += 1) {
    const candidate = String((start + offset) % 10000).padStart(4, '0');
    if (!usedSet.has(candidate)) {
      return candidate;
    }
  }

  throw new Error('Unable to generate a unique 4-digit control code.');
}

function projectAttemptForRead(attempt, nowMs) {
  const isReadingTimedOut =
    attempt.state === 'READING' &&
    typeof attempt.readingStartedAtMs === 'number' &&
    nowMs - attempt.readingStartedAtMs > READING_TIMEOUT_MS;

  const isCodeExpired =
    attempt.state === 'LOCKED' &&
    typeof attempt.controlCodeExpiresAtMs === 'number' &&
    nowMs > attempt.controlCodeExpiresAtMs;

  if (isReadingTimedOut) {
    return {
      ...attempt,
      effectiveState: 'FINISHED',
      effectiveOutcome: STATUS_UNVERIFIED,
      effectiveTimedOut: true,
      effectiveReasons:
        Array.isArray(attempt.reasons) && attempt.reasons.length > 0
          ? attempt.reasons
          : timeoutReasons(),
      readingInProgress: false,
      controlCodeExpired: false,
    };
  }

  return {
    ...attempt,
    effectiveState: attempt.state,
    effectiveOutcome: attempt.outcome || null,
    effectiveTimedOut: Boolean(attempt.timedOut),
    effectiveReasons: Array.isArray(attempt.reasons) ? attempt.reasons : [],
    readingInProgress: attempt.state === 'READING',
    controlCodeExpired: isCodeExpired,
  };
}

function serializeAttemptForCrew(attempt, nowMs) {
  const projected = projectAttemptForRead(attempt, nowMs);
  return {
    attemptId: projected.attemptId,
    attemptNumber: projected.attemptNumber,
    kind: projected.kind,
    state: projected.effectiveState,
    typed: projected.typed ? { ...projected.typed } : null,
    controlCode: projected.state === 'LOCKED' ? projected.controlCode : null,
    controlCodeExpiresAt:
      projected.state === 'LOCKED' && projected.controlCodeExpiresAtMs
        ? new Date(projected.controlCodeExpiresAtMs).toISOString()
        : null,
    controlCodeExpired: projected.controlCodeExpired,
    readingInProgress: projected.readingInProgress,
    timedOut: projected.effectiveTimedOut,
    outcome: projected.effectiveOutcome,
    outcomeLabel:
      projected.effectiveOutcome === OUTCOMES.NO_STOP_FOUND
        ? projected.outcomeLabel || TRAINING_SIMULATED_CARD_LABEL
        : null,
    reasons: filterCrewReasons(projected.effectiveReasons, projected.effectiveOutcome),
    createdAt: projected.createdAt,
    finishedAt: projected.finishedAt || null,
  };
}

function serializeAttemptForSupervisor(attempt, nowMs) {
  const projected = projectAttemptForRead(attempt, nowMs);
  return {
    attemptId: projected.attemptId,
    attemptNumber: projected.attemptNumber,
    kind: projected.kind,
    state: projected.effectiveState,
    typed: projected.typed ? { ...projected.typed } : null,
    controlCode: projected.controlCode || null,
    controlCodeIssuedAt: projected.controlCodeIssuedAtMs
      ? new Date(projected.controlCodeIssuedAtMs).toISOString()
      : null,
    controlCodeExpiresAt: projected.controlCodeExpiresAtMs
      ? new Date(projected.controlCodeExpiresAtMs).toISOString()
      : null,
    controlCodeUsed: Boolean(projected.controlCodeUsed),
    controlCodeExpired: projected.controlCodeExpired,
    controlCodeExpiredAtSubmit:
      projected.controlCodeExpiredAtSubmit === null ||
      projected.controlCodeExpiredAtSubmit === undefined
        ? null
        : Boolean(projected.controlCodeExpiredAtSubmit),
    readingStartedAt: projected.readingStartedAt || null,
    readingInProgress: projected.readingInProgress,
    timedOut: projected.effectiveTimedOut,
    lateStopRecorded: Boolean(projected.lateStopRecorded),
    model: projected.model || null,
    outcome: projected.effectiveOutcome,
    outcomeLabel:
      projected.effectiveOutcome === OUTCOMES.NO_STOP_FOUND
        ? projected.outcomeLabel || TRAINING_SIMULATED_CARD_LABEL
        : null,
    reasons: projected.effectiveReasons,
    photoSummary: projected.photoSummary || null,
    createdAt: projected.createdAt,
    finishedAt: projected.finishedAt || null,
  };
}

function buildJobView(job, attempts, nowMs, audience) {
  const isSupervisor = audience === AUDIENCES.SUPERVISOR;
  const serializedAttempts = attempts.map((a) =>
    isSupervisor ? serializeAttemptForSupervisor(a, nowMs) : serializeAttemptForCrew(a, nowMs)
  );

  const rawStopAttempt =
    attempts.find((a) => a && a.outcome === OUTCOMES.STOP) || null;
  const effectiveIsStop = job.status === OUTCOMES.STOP || rawStopAttempt !== null;
  const effectiveStatus = effectiveIsStop ? OUTCOMES.STOP : job.status;

  let activeAttempt = null;
  if (!effectiveIsStop && job.activeAttemptId) {
    activeAttempt =
      serializedAttempts.find((a) => a.attemptId === job.activeAttemptId) || null;
  }

  let effectiveLatestOutcome = job.latestOutcome || null;
  if (effectiveIsStop) {
    effectiveLatestOutcome = OUTCOMES.STOP;
  } else if (activeAttempt && activeAttempt.timedOut) {
    effectiveLatestOutcome = STATUS_UNVERIFIED;
  }

  const canStartNewAttempt =
    !effectiveIsStop &&
    (!activeAttempt ||
      activeAttempt.timedOut === true ||
      (activeAttempt.state === 'LOCKED' && activeAttempt.controlCodeExpired === true));

  const effectiveStopReasons =
    Array.isArray(job.stopReasons) && job.stopReasons.length > 0
      ? job.stopReasons
      : rawStopAttempt && Array.isArray(rawStopAttempt.reasons)
        ? rawStopAttempt.reasons
        : [];

  const effectiveStopAttemptId =
    job.stopAttemptId || (rawStopAttempt ? rawStopAttempt.attemptId : null);
  const effectiveStoppedAt =
    job.stoppedAt ||
    (rawStopAttempt ? rawStopAttempt.finishedAt || rawStopAttempt.createdAt || null : null);

  const effectiveLatestOutcomeLabel =
    effectiveLatestOutcome === OUTCOMES.NO_STOP_FOUND
      ? TRAINING_SIMULATED_CARD_LABEL
      : null;

  if (isSupervisor) {
    return {
      jobId: job.jobId,
      status: effectiveStatus,
      latestOutcome: effectiveLatestOutcome,
      latestOutcomeLabel: effectiveLatestOutcomeLabel,
      attemptCount: job.attemptCount || serializedAttempts.length,
      activeAttempt,
      attempts: serializedAttempts,
      stopAttemptId: effectiveStopAttemptId,
      stopReasons: effectiveStopReasons,
      createdAt: job.createdAt,
      stoppedAt: effectiveStoppedAt,
      updatedAt: job.updatedAt,
    };
  }

  return {
    jobId: job.jobId,
    status: effectiveStatus,
    latestOutcome: effectiveLatestOutcome,
    latestOutcomeLabel: effectiveLatestOutcomeLabel,
    canStartNewAttempt,
    activeAttempt,
    attempts: serializedAttempts,
    stopReasons: filterCrewReasons(effectiveStopReasons, OUTCOMES.STOP),
    createdAt: job.createdAt,
    stoppedAt: effectiveStoppedAt,
    updatedAt: job.updatedAt,
  };
}

function createJobService(options = {}) {
  const getDb =
    typeof options.getDb === 'function'
      ? options.getDb
      : () => options.db;
  const clock = options.clock || { now: () => Date.now() };
  const photoReader =
    options.photoReader ||
    createPhotoReader({
      getDb,
      clock,
      ...(options.photoReaderOptions || {}),
    });
  const randomBytesFn = options.randomBytes || crypto.randomBytes;
  const randomIntFn = options.randomInt || crypto.randomInt;
  const randomUUIDFn = options.randomUUID || crypto.randomUUID;

  async function loadJobAndAttempts(jobId) {
    const db = getDb();
    const jobRef = db.collection('jobs').doc(jobId);
    const [jobSnap, attemptsSnap] = await Promise.all([
      jobRef.get(),
      jobRef.collection('attempts').orderBy('attemptNumber', 'asc').get(),
    ]);
    if (!jobSnap.exists) {
      return null;
    }
    return {
      job: jobSnap.data(),
      attempts: attemptsSnap.docs.map((d) => d.data()),
    };
  }

  async function createJob({ origin }) {
    const db = getDb();
    const nowMs = clock.now();
    const nowIso = new Date(nowMs).toISOString();
    const jobId = randomUUIDFn();
    const crewToken = randomBytesFn(32).toString('base64url');
    const supervisorToken = randomBytesFn(32).toString('base64url');
    const crewTokenHash = hashToken(crewToken);
    const supervisorTokenHash = hashToken(supervisorToken);

    const jobRef = db.collection('jobs').doc(jobId);
    const crewHashRef = db.collection('token_hashes').doc(crewTokenHash);
    const supHashRef = db.collection('token_hashes').doc(supervisorTokenHash);

    await db.runTransaction(async (tx) => {
      tx.create(jobRef, {
        jobId,
        crewTokenHash,
        supervisorTokenHash,
        status: 'OPEN',
        latestOutcome: null,
        activeAttemptId: null,
        attemptCount: 0,
        usedControlCodes: [],
        stopAttemptId: null,
        stopReasons: [],
        createdAt: nowIso,
        stoppedAt: null,
        updatedAt: nowIso,
      });
      tx.create(crewHashRef, {
        jobId,
        role: AUDIENCES.CREW,
        createdAt: nowIso,
      });
      tx.create(supHashRef, {
        jobId,
        role: AUDIENCES.SUPERVISOR,
        createdAt: nowIso,
      });
    });

    const baseOrigin = String(origin || '').replace(/\/+$/, '');
    return {
      jobId,
      crewLink: `${baseOrigin}/crew#${crewToken}`,
      supervisorLink: `${baseOrigin}/supervisor#${supervisorToken}`,
      createdAt: nowIso,
    };
  }

  async function authenticateToken(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.trim().length < 16) {
      return null;
    }

    const db = getDb();
    const tokenHash = hashToken(rawToken.trim());
    const hashSnap = await db.collection('token_hashes').doc(tokenHash).get();
    if (!hashSnap.exists) {
      return null;
    }

    const tokenDoc = hashSnap.data();
    if (!tokenDoc || !tokenDoc.jobId || !tokenDoc.role) {
      return null;
    }

    const jobSnap = await db.collection('jobs').doc(tokenDoc.jobId).get();
    if (!jobSnap.exists) {
      return null;
    }

    const job = jobSnap.data();
    const expectedHash =
      tokenDoc.role === AUDIENCES.CREW
        ? job.crewTokenHash
        : tokenDoc.role === AUDIENCES.SUPERVISOR
          ? job.supervisorTokenHash
          : null;

    if (!timingSafeEqualHex(tokenHash, expectedHash)) {
      return null;
    }

    return {
      jobId: tokenDoc.jobId,
      role: tokenDoc.role,
    };
  }

  async function getJobForCrew(jobId) {
    const loaded = await loadJobAndAttempts(jobId);
    if (!loaded) {
      return null;
    }
    return buildJobView(loaded.job, loaded.attempts, clock.now(), AUDIENCES.CREW);
  }

  async function getJobForSupervisor(jobId) {
    const loaded = await loadJobAndAttempts(jobId);
    if (!loaded) {
      return null;
    }
    return buildJobView(loaded.job, loaded.attempts, clock.now(), AUDIENCES.SUPERVISOR);
  }

  async function lockTypedAttempt(jobId, typedInput) {
    const db = getDb();
    const jobRef = db.collection('jobs').doc(jobId);
    const typedEval = evaluateTypedReadings(typedInput);
    const sanitizedTypedReasons = sanitizeReasonsForStorage(typedEval.reasons);

    const txOutcome = await db.runTransaction(async (tx) => {
      const nowMs = clock.now();
      const nowIso = new Date(nowMs).toISOString();

      const jobSnap = await tx.get(jobRef);
      if (!jobSnap.exists) {
        return { kind: 'NOT_FOUND' };
      }

      const job = jobSnap.data();
      if (job.status === OUTCOMES.STOP) {
        return { kind: 'JOB_STOPPED' };
      }

      let activeAttemptRef = null;
      let activeAttempt = null;
      if (job.activeAttemptId) {
        activeAttemptRef = jobRef.collection('attempts').doc(job.activeAttemptId);
        const activeSnap = await tx.get(activeAttemptRef);
        if (activeSnap.exists) {
          activeAttempt = activeSnap.data();
        }
      }

      let closeActiveAs = null;
      if (activeAttempt && activeAttempt.state !== 'FINISHED') {
        if (activeAttempt.state === 'LOCKED') {
          const isExpired =
            typeof activeAttempt.controlCodeExpiresAtMs === 'number' &&
            nowMs > activeAttempt.controlCodeExpiresAtMs;
          if (!isExpired) {
            return { kind: 'OPEN_ATTEMPT_EXISTS' };
          }
          closeActiveAs = 'EXPIRED_LOCKED';
        } else if (activeAttempt.state === 'READING') {
          const isTimedOut =
            typeof activeAttempt.readingStartedAtMs === 'number' &&
            nowMs - activeAttempt.readingStartedAtMs > READING_TIMEOUT_MS;
          if (!isTimedOut) {
            return { kind: 'OPEN_ATTEMPT_EXISTS' };
          }
          closeActiveAs = 'TIMED_OUT_READING';
        }
      }

      if (!typedEval.canLock) {
        return {
          kind: 'INVALID_TYPED',
          reasons: filterCrewReasons(sanitizedTypedReasons),
        };
      }

      if (closeActiveAs === 'EXPIRED_LOCKED') {
        tx.update(activeAttemptRef, {
          state: 'FINISHED',
          outcome: STATUS_UNVERIFIED,
          reasons: expiredSupersededReasons(),
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
      } else if (closeActiveAs === 'TIMED_OUT_READING') {
        tx.update(activeAttemptRef, {
          state: 'FINISHED',
          outcome: STATUS_UNVERIFIED,
          timedOut: true,
          reasons: timeoutReasons(),
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
      }

      const attemptId = randomUUIDFn();
      const attemptNumber = (job.attemptCount || 0) + 1;
      const attemptRef = jobRef.collection('attempts').doc(attemptId);
      const normalizedTyped = normalizeTypedSnapshot(typedInput);

      if (typedEval.status === OUTCOMES.STOP) {
        const attemptDoc = {
          attemptId,
          attemptNumber,
          jobId,
          kind: 'GAS_CHECK',
          state: 'FINISHED',
          typed: normalizedTyped,
          controlCode: null,
          controlCodeIssuedAtMs: null,
          controlCodeExpiresAtMs: null,
          controlCodeUsed: false,
          controlCodeExpiredAtSubmit: null,
          readId: null,
          readingStartedAtMs: null,
          readingStartedAt: null,
          model: null,
          outcome: OUTCOMES.STOP,
          outcomeLabel: null,
          reasons: sanitizedTypedReasons,
          photoSummary: null,
          timedOut: false,
          lateStopRecorded: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          finishedAt: nowIso,
        };
        tx.create(attemptRef, attemptDoc);
        tx.update(jobRef, {
          status: OUTCOMES.STOP,
          latestOutcome: OUTCOMES.STOP,
          activeAttemptId: null,
          attemptCount: attemptNumber,
          stopAttemptId: attemptId,
          stopReasons: sanitizedTypedReasons,
          stoppedAt: nowIso,
          updatedAt: nowIso,
        });
        return { kind: 'CREATED', attemptId };
      }

      if (typedEval.status === OUTCOMES.RECHECK) {
        const attemptDoc = {
          attemptId,
          attemptNumber,
          jobId,
          kind: 'GAS_CHECK',
          state: 'FINISHED',
          typed: normalizedTyped,
          controlCode: null,
          controlCodeIssuedAtMs: null,
          controlCodeExpiresAtMs: null,
          controlCodeUsed: false,
          controlCodeExpiredAtSubmit: null,
          readId: null,
          readingStartedAtMs: null,
          readingStartedAt: null,
          model: null,
          outcome: OUTCOMES.RECHECK,
          outcomeLabel: null,
          reasons: sanitizedTypedReasons,
          photoSummary: null,
          timedOut: false,
          lateStopRecorded: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          finishedAt: nowIso,
        };
        tx.create(attemptRef, attemptDoc);
        tx.update(jobRef, {
          latestOutcome: OUTCOMES.RECHECK,
          activeAttemptId: null,
          attemptCount: attemptNumber,
          updatedAt: nowIso,
        });
        return { kind: 'CREATED', attemptId };
      }

      const usedCodes = Array.isArray(job.usedControlCodes) ? job.usedControlCodes : [];
      const controlCode = generateUniqueControlCode(usedCodes, randomIntFn);
      const attemptDoc = {
        attemptId,
        attemptNumber,
        jobId,
        kind: 'GAS_CHECK',
        state: 'LOCKED',
        typed: normalizedTyped,
        controlCode,
        controlCodeIssuedAtMs: nowMs,
        controlCodeExpiresAtMs: nowMs + CODE_TTL_MS,
        controlCodeUsed: false,
        controlCodeExpiredAtSubmit: null,
        readId: null,
        readingStartedAtMs: null,
        readingStartedAt: null,
        model: null,
        outcome: null,
        outcomeLabel: null,
        reasons: [],
        photoSummary: null,
        timedOut: false,
        lateStopRecorded: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        finishedAt: null,
      };
      tx.create(attemptRef, attemptDoc);
      tx.update(jobRef, {
        latestOutcome: null,
        activeAttemptId: attemptId,
        attemptCount: attemptNumber,
        usedControlCodes: [...usedCodes, controlCode],
        updatedAt: nowIso,
      });
      return { kind: 'CREATED', attemptId };
    });

    if (txOutcome.kind === 'NOT_FOUND') {
      return { statusCode: 404, body: { error: 'Job not found.' } };
    }

    const crewJob = await getJobForCrew(jobId);

    if (txOutcome.kind === 'JOB_STOPPED') {
      return {
        statusCode: 409,
        body: {
          error: 'Job is STOP. No further checks are allowed.',
          outcome: OUTCOMES.STOP,
          jobOutcome: OUTCOMES.STOP,
          job: crewJob,
        },
      };
    }

    if (txOutcome.kind === 'OPEN_ATTEMPT_EXISTS') {
      return {
        statusCode: 409,
        body: {
          error: 'An open attempt already exists for this job.',
          job: crewJob,
        },
      };
    }

    if (txOutcome.kind === 'INVALID_TYPED') {
      return {
        statusCode: 400,
        body: {
          error: 'Enter valid numbers for all four gas readings before locking.',
          reasons: txOutcome.reasons,
          job: crewJob,
        },
      };
    }

    const createdAttempt = crewJob.attempts.find(
      (a) => a.attemptId === txOutcome.attemptId
    );
    const effectiveOutcome =
      crewJob.status === OUTCOMES.STOP ? OUTCOMES.STOP : createdAttempt.outcome;

    return {
      statusCode: 201,
      body: {
        attempt: createdAttempt,
        outcome: effectiveOutcome,
        jobOutcome: crewJob.latestOutcome,
        job: crewJob,
      },
    };
  }

  async function recordNoMonitorStop(jobId) {
    const db = getDb();
    const jobRef = db.collection('jobs').doc(jobId);

    const txResult = await db.runTransaction(async (tx) => {
      const nowMs = clock.now();
      const nowIso = new Date(nowMs).toISOString();

      const jobSnap = await tx.get(jobRef);
      if (!jobSnap.exists) {
        return { kind: 'NOT_FOUND' };
      }

      const job = jobSnap.data();
      if (job.status === OUTCOMES.STOP) {
        return { kind: 'ALREADY_STOPPED' };
      }

      let activeAttemptRef = null;
      let activeAttempt = null;
      if (job.activeAttemptId) {
        activeAttemptRef = jobRef.collection('attempts').doc(job.activeAttemptId);
        const activeSnap = await tx.get(activeAttemptRef);
        if (activeSnap.exists) {
          activeAttempt = activeSnap.data();
        }
      }

      if (activeAttempt && activeAttempt.state !== 'FINISHED') {
        tx.update(activeAttemptRef, {
          state: 'FINISHED',
          outcome: STATUS_UNVERIFIED,
          closedByNoMonitor: true,
          reasons: closedByNoMonitorReasons(),
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
      }

      const attemptId = randomUUIDFn();
      const attemptNumber = (job.attemptCount || 0) + 1;
      const attemptRef = jobRef.collection('attempts').doc(attemptId);
      const reasons = noMonitorStopReasons();

      tx.create(attemptRef, {
        attemptId,
        attemptNumber,
        jobId,
        kind: 'NO_MONITOR_ON_SITE',
        state: 'FINISHED',
        typed: null,
        controlCode: null,
        controlCodeIssuedAtMs: null,
        controlCodeExpiresAtMs: null,
        controlCodeUsed: false,
        controlCodeExpiredAtSubmit: null,
        readId: null,
        readingStartedAtMs: null,
        readingStartedAt: null,
        model: null,
        outcome: OUTCOMES.STOP,
        outcomeLabel: null,
        reasons,
        photoSummary: null,
        timedOut: false,
        lateStopRecorded: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        finishedAt: nowIso,
      });

      tx.update(jobRef, {
        status: OUTCOMES.STOP,
        latestOutcome: OUTCOMES.STOP,
        activeAttemptId: null,
        attemptCount: attemptNumber,
        stopAttemptId: attemptId,
        stopReasons: reasons,
        stoppedAt: nowIso,
        updatedAt: nowIso,
      });

      return { kind: 'STOPPED', attemptId };
    });

    if (txResult.kind === 'NOT_FOUND') {
      return { statusCode: 404, body: { error: 'Job not found.' } };
    }

    const crewJob = await getJobForCrew(jobId);
    const attempt = txResult.attemptId
      ? crewJob.attempts.find((a) => a.attemptId === txResult.attemptId) || null
      : null;

    return {
      statusCode: 200,
      body: {
        attempt,
        outcome: OUTCOMES.STOP,
        jobOutcome: OUTCOMES.STOP,
        job: crewJob,
      },
    };
  }

  function evaluateReaderOutput(readerResult, attemptSnapshot) {
    const resolvedModel =
      readerResult && typeof readerResult.model === 'string' && readerResult.model.trim() !== ''
        ? readerResult.model.trim()
        : typeof photoReader.model === 'string' && photoReader.model.trim() !== ''
          ? photoReader.model.trim()
          : null;

    if (readerResult && readerResult.status === 'OK' && readerResult.photo) {
      const evaluated = evaluateGasCheck({
        typed: attemptSnapshot.typed,
        photo: readerResult.photo,
        controlCode: {
          expected: attemptSnapshot.controlCode,
          expired: attemptSnapshot.controlCodeExpiredAtSubmit,
          used: false,
        },
      });
      return {
        outcome: evaluated.outcome,
        outcomeLabel:
          evaluated.outcome === OUTCOMES.NO_STOP_FOUND
            ? TRAINING_SIMULATED_CARD_LABEL
            : null,
        reasons: sanitizeReasonsForStorage(evaluated.reasons),
        photoSummary: sanitizePhotoForStorage(readerResult.photo),
        model: resolvedModel,
      };
    }

    if (readerResult && readerResult.status === OUTCOMES.RECHECK) {
      const typedCheck = evaluateTypedReadings(attemptSnapshot.typed);
      if (typedCheck.status === OUTCOMES.STOP) {
        return {
          outcome: OUTCOMES.STOP,
          outcomeLabel: null,
          reasons: sanitizeReasonsForStorage(typedCheck.reasons),
          photoSummary: null,
          model: resolvedModel,
        };
      }
      const reasonText =
        typeof readerResult.reason === 'string' && readerResult.reason.trim() !== ''
          ? readerResult.reason.trim()
          : 'Detector photo could not be read reliably. Recheck required.';
      const reasons =
        Array.isArray(readerResult.reasons) && readerResult.reasons.length > 0
          ? sanitizeReasonsForStorage(readerResult.reasons)
          : makeDualReasons('READER_RECHECK', OUTCOMES.RECHECK, reasonText, reasonText);
      return {
        outcome: OUTCOMES.RECHECK,
        outcomeLabel: null,
        reasons,
        photoSummary: null,
        model: resolvedModel,
      };
    }

    if (readerResult && readerResult.status === STATUS_UNVERIFIED) {
      const reasonText =
        typeof readerResult.reason === 'string' && readerResult.reason.trim() !== ''
          ? readerResult.reason.trim()
          : 'reader not connected';
      const reasons =
        Array.isArray(readerResult.reasons) && readerResult.reasons.length > 0
          ? sanitizeReasonsForStorage(readerResult.reasons)
          : makeDualReasons('READER_UNVERIFIED', STATUS_UNVERIFIED, reasonText, reasonText);
      return {
        outcome: STATUS_UNVERIFIED,
        outcomeLabel: null,
        reasons,
        photoSummary: null,
        model: resolvedModel,
      };
    }

    return {
      outcome: STATUS_UNVERIFIED,
      outcomeLabel: null,
      reasons: makeDualReasons(
        'READER_FAILED',
        STATUS_UNVERIFIED,
        'Photo reader did not complete. Start a new attempt to recheck.',
        'Photo reader returned an unexpected response or threw an error.'
      ),
      photoSummary: null,
      model: resolvedModel,
    };
  }

  async function submitAttemptPhoto(jobId, attemptId, { imageBuffer, mimeType }) {
    if (!isValidAttemptId(attemptId)) {
      return {
        statusCode: 404,
        body: { error: 'Attempt not found.' },
      };
    }

    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
      return {
        statusCode: 400,
        body: { error: 'A captured detector photo is required.' },
      };
    }

    const db = getDb();
    const jobRef = db.collection('jobs').doc(jobId);
    const attemptRef = jobRef.collection('attempts').doc(attemptId);

    const tx1 = await db.runTransaction(async (tx) => {
      const nowMs = clock.now();
      const nowIso = new Date(nowMs).toISOString();
      const dateKey = formatLosAngelesDateKey(nowMs);
      const dailyRef = db.collection('daily_counts').doc(dateKey);

      const [jobSnap, attemptSnap, dailySnap] = await Promise.all([
        tx.get(jobRef),
        tx.get(attemptRef),
        tx.get(dailyRef),
      ]);

      if (!jobSnap.exists) {
        return { action: 'JOB_NOT_FOUND' };
      }
      if (!attemptSnap.exists) {
        return { action: 'ATTEMPT_NOT_FOUND' };
      }

      const job = jobSnap.data();
      const attempt = attemptSnap.data();

      if (attempt.state === 'FINISHED') {
        return { action: 'RETURN_FINISHED' };
      }

      if (job.status === OUTCOMES.STOP) {
        return { action: 'JOB_STOPPED' };
      }

      if (attempt.state === 'READING') {
        const isTimedOut =
          typeof attempt.readingStartedAtMs === 'number' &&
          nowMs - attempt.readingStartedAtMs > READING_TIMEOUT_MS;
        if (isTimedOut) {
          return { action: 'READING_TIMED_OUT' };
        }
        return { action: 'READING_IN_PROGRESS' };
      }

      if (attempt.state !== 'LOCKED' || attempt.controlCodeUsed === true) {
        return { action: 'NOT_WAITING' };
      }

      const isExpired =
        typeof attempt.controlCodeExpiresAtMs === 'number' &&
        nowMs > attempt.controlCodeExpiresAtMs;
      const readId = randomUUIDFn();
      const prevCount =
        dailySnap.exists && typeof dailySnap.data().count === 'number'
          ? dailySnap.data().count
          : 0;

      tx.set(
        dailyRef,
        {
          dateKey,
          count: prevCount + 1,
          updatedAt: nowIso,
        },
        { merge: true }
      );

      tx.update(attemptRef, {
        state: 'READING',
        controlCodeUsed: true,
        controlCodeExpiredAtSubmit: isExpired,
        readId,
        readingStartedAtMs: nowMs,
        readingStartedAt: nowIso,
        model:
          typeof photoReader.model === 'string' && photoReader.model.trim() !== ''
            ? photoReader.model.trim()
            : null,
        updatedAt: nowIso,
      });

      tx.update(jobRef, {
        updatedAt: nowIso,
      });

      return {
        action: 'PROCEED_TO_READ',
        readId,
        attemptSnapshot: {
          typed: attempt.typed,
          controlCode: attempt.controlCode,
          controlCodeExpiredAtSubmit: isExpired,
        },
      };
    });

    if (tx1.action === 'JOB_NOT_FOUND') {
      return { statusCode: 404, body: { error: 'Job not found.' } };
    }
    if (tx1.action === 'ATTEMPT_NOT_FOUND') {
      return { statusCode: 404, body: { error: 'Attempt not found.' } };
    }

    if (tx1.action !== 'PROCEED_TO_READ') {
      const crewJob = await getJobForCrew(jobId);
      const attemptView =
        crewJob.attempts.find((a) => a.attemptId === attemptId) || null;
      const jobIsStopped = crewJob.status === OUTCOMES.STOP;

      if (tx1.action === 'RETURN_FINISHED') {
        const finishedOutcome = jobIsStopped ? OUTCOMES.STOP : attemptView.outcome;
        return {
          statusCode: 200,
          body: {
            status: 'FINISHED',
            outcome: finishedOutcome,
            outcomeLabel:
              finishedOutcome === OUTCOMES.NO_STOP_FOUND
                ? attemptView.outcomeLabel || TRAINING_SIMULATED_CARD_LABEL
                : null,
            jobOutcome: jobIsStopped ? OUTCOMES.STOP : crewJob.latestOutcome,
            attempt: attemptView,
            job: crewJob,
          },
        };
      }

      if (tx1.action === 'JOB_STOPPED') {
        return {
          statusCode: 409,
          body: {
            error: 'Job is STOP. No further checks are allowed.',
            outcome: OUTCOMES.STOP,
            jobOutcome: OUTCOMES.STOP,
            attempt: attemptView,
            job: crewJob,
          },
        };
      }

      if (tx1.action === 'READING_IN_PROGRESS') {
        return {
          statusCode: 202,
          body: {
            status: 'READING',
            message: 'reading in progress',
            outcome: jobIsStopped ? OUTCOMES.STOP : null,
            jobOutcome: jobIsStopped ? OUTCOMES.STOP : crewJob.latestOutcome,
            attempt: attemptView,
            job: crewJob,
          },
        };
      }

      if (tx1.action === 'READING_TIMED_OUT') {
        return {
          statusCode: 200,
          body: {
            status: 'FINISHED',
            outcome: jobIsStopped ? OUTCOMES.STOP : STATUS_UNVERIFIED,
            jobOutcome: jobIsStopped ? OUTCOMES.STOP : STATUS_UNVERIFIED,
            attempt: attemptView,
            job: crewJob,
          },
        };
      }

      return {
        statusCode: 409,
        body: {
          error: 'Attempt is not waiting for a photo.',
          outcome: jobIsStopped ? OUTCOMES.STOP : attemptView ? attemptView.outcome : null,
          jobOutcome: jobIsStopped ? OUTCOMES.STOP : crewJob.latestOutcome,
          attempt: attemptView,
          job: crewJob,
        },
      };
    }

    // Photo read executes strictly OUTSIDE any database transaction.
    let readerResult;
    try {
      readerResult = await photoReader.readDetectorPhoto({
        imageBuffer,
        mimeType,
        typed: tx1.attemptSnapshot.typed,
        controlCode: {
          expected: tx1.attemptSnapshot.controlCode,
          expired: tx1.attemptSnapshot.controlCodeExpiredAtSubmit,
          used: false,
        },
        jobId,
        attemptId,
        readId: tx1.readId,
      });
    } catch (_err) {
      readerResult = null;
    }

    const evaluated = evaluateReaderOutput(readerResult, tx1.attemptSnapshot);

    // Transaction 2: save read result only if readId matches, never overwrite STOP,
    // honor 90-second timeout and late STOP rule.
    await db.runTransaction(async (tx) => {
      const nowMs = clock.now();
      const nowIso = new Date(nowMs).toISOString();

      const [jobSnap, attemptSnap] = await Promise.all([
        tx.get(jobRef),
        tx.get(attemptRef),
      ]);

      if (!jobSnap.exists || !attemptSnap.exists) {
        return;
      }

      const job = jobSnap.data();
      const attempt = attemptSnap.data();

      if (attempt.readId !== tx1.readId) {
        return;
      }

      if (attempt.outcome === OUTCOMES.STOP) {
        if (job.status !== OUTCOMES.STOP) {
          tx.update(jobRef, {
            status: OUTCOMES.STOP,
            latestOutcome: OUTCOMES.STOP,
            activeAttemptId: null,
            stopAttemptId: attemptId,
            stopReasons: sanitizeReasonsForStorage(attempt.reasons || evaluated.reasons),
            stoppedAt: nowIso,
            updatedAt: nowIso,
          });
        }
        return;
      }

      const isTimedOut =
        (typeof attempt.readingStartedAtMs === 'number' &&
          nowMs - attempt.readingStartedAtMs > READING_TIMEOUT_MS) ||
        (attempt.state === 'FINISHED' && attempt.timedOut === true);

      if (evaluated.outcome === OUTCOMES.STOP) {
        const isLateStop = isTimedOut || attempt.state === 'FINISHED';
        tx.update(attemptRef, {
          state: 'FINISHED',
          outcome: OUTCOMES.STOP,
          outcomeLabel: null,
          model: evaluated.model,
          reasons: evaluated.reasons,
          photoSummary: evaluated.photoSummary,
          lateStopRecorded: isLateStop,
          finishedAt: nowIso,
          updatedAt: nowIso,
        });

        if (job.status !== OUTCOMES.STOP) {
          tx.update(jobRef, {
            status: OUTCOMES.STOP,
            latestOutcome: OUTCOMES.STOP,
            activeAttemptId: null,
            stopAttemptId: attemptId,
            stopReasons: evaluated.reasons,
            stoppedAt: nowIso,
            updatedAt: nowIso,
          });
        }
        return;
      }

      if (attempt.state === 'FINISHED') {
        return;
      }

      if (isTimedOut) {
        tx.update(attemptRef, {
          state: 'FINISHED',
          outcome: STATUS_UNVERIFIED,
          outcomeLabel: null,
          model: evaluated.model,
          timedOut: true,
          reasons: timeoutReasons(),
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
        if (job.status !== OUTCOMES.STOP && job.activeAttemptId === attemptId) {
          tx.update(jobRef, {
            latestOutcome: STATUS_UNVERIFIED,
            activeAttemptId: null,
            updatedAt: nowIso,
          });
        }
        return;
      }

      if (job.status === OUTCOMES.STOP) {
        tx.update(attemptRef, {
          state: 'FINISHED',
          outcome: STATUS_UNVERIFIED,
          outcomeLabel: null,
          model: evaluated.model,
          reasons: makeDualReasons(
            'JOB_ALREADY_STOPPED',
            STATUS_UNVERIFIED,
            'Job is STOP. Do not enter.',
            'Read completed after job was already marked STOP; job STOP preserved.'
          ),
          photoSummary: evaluated.photoSummary,
          finishedAt: nowIso,
          updatedAt: nowIso,
        });
        return;
      }

      tx.update(attemptRef, {
        state: 'FINISHED',
        outcome: evaluated.outcome,
        outcomeLabel: evaluated.outcomeLabel,
        model: evaluated.model,
        reasons: evaluated.reasons,
        photoSummary: evaluated.photoSummary,
        finishedAt: nowIso,
        updatedAt: nowIso,
      });

      if (job.activeAttemptId === attemptId) {
        tx.update(jobRef, {
          latestOutcome: evaluated.outcome,
          activeAttemptId: null,
          updatedAt: nowIso,
        });
      }
    });

    const crewJob = await getJobForCrew(jobId);
    const attemptView =
      crewJob.attempts.find((a) => a.attemptId === attemptId) || null;
    const jobIsStopped = crewJob.status === OUTCOMES.STOP;

    const finalOutcome = jobIsStopped
      ? OUTCOMES.STOP
      : attemptView
        ? attemptView.outcome
        : STATUS_UNVERIFIED;

    return {
      statusCode: 200,
      body: {
        status: attemptView ? attemptView.state : 'FINISHED',
        outcome: finalOutcome,
        outcomeLabel:
          finalOutcome === OUTCOMES.NO_STOP_FOUND
            ? (attemptView && attemptView.outcomeLabel) || TRAINING_SIMULATED_CARD_LABEL
            : null,
        jobOutcome: jobIsStopped ? OUTCOMES.STOP : crewJob.latestOutcome,
        attempt: attemptView,
        job: crewJob,
      },
    };
  }

  return {
    createJob,
    authenticateToken,
    getJobForCrew,
    getJobForSupervisor,
    lockTypedAttempt,
    recordNoMonitorStop,
    submitAttemptPhoto,
  };
}

module.exports = {
  STATUS_UNVERIFIED,
  CODE_TTL_MS,
  READING_TIMEOUT_MS,
  formatLosAngelesDateKey,
  hashToken,
  isValidAttemptId,
  sanitizePhotoForStorage,
  sanitizeReasonsForStorage,
  buildJobView,
  createJobService,
};
