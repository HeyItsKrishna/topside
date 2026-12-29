'use strict';

(function initTopsideCrewModule(root) {
  function isStopJob(job) {
    return Boolean(job && (job.status === 'STOP' || job.latestOutcome === 'STOP'));
  }

  function parseTimestampMs(iso) {
    if (typeof iso !== 'string') {
      return null;
    }
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  }

  function shouldApplyCrewJobUpdate(current, incoming) {
    const incomingJob = incoming && incoming.job ? incoming.job : null;
    if (!incomingJob) {
      return false;
    }

    const currentJob = current && current.job ? current.job : null;

    // Once STOP is shown, no later response may replace it.
    if (isStopJob(currentJob)) {
      return false;
    }

    // Always apply an incoming STOP, even if older than the currently shown response.
    if (isStopJob(incomingJob)) {
      return true;
    }

    if (!currentJob) {
      return true;
    }

    // Ignore responses older than the one already shown (server timestamp or request sequence).
    const currentUpdatedMs = parseTimestampMs(currentJob.updatedAt);
    const incomingUpdatedMs = parseTimestampMs(incomingJob.updatedAt);
    if (
      currentUpdatedMs !== null &&
      incomingUpdatedMs !== null &&
      incomingUpdatedMs < currentUpdatedMs
    ) {
      return false;
    }

    const currentSeq =
      current && typeof current.requestSeq === 'number' ? current.requestSeq : null;
    const incomingSeq =
      incoming && typeof incoming.requestSeq === 'number' ? incoming.requestSeq : null;
    if (currentSeq !== null && incomingSeq !== null && incomingSeq < currentSeq) {
      return false;
    }

    return true;
  }

  const exportedApi = {
    shouldApplyCrewJobUpdate,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (root) {
    root.TopsideCrewState = exportedApi;
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }

  function initTopsideCrewDom() {
    const token = window.location.hash ? window.location.hash.slice(1).trim() : '';

    const jobStatusPill = document.getElementById('job-status-pill');
    const stepIndicator = document.getElementById('crew-step-indicator');
    const stepItems = [
      { key: 'type', el: document.getElementById('step-type') },
      { key: 'lock', el: document.getElementById('step-lock') },
      { key: 'photograph', el: document.getElementById('step-photograph') },
      { key: 'result', el: document.getElementById('step-result') },
    ];
    const authErrorSection = document.getElementById('auth-error-section');
    const authErrorMessage = document.getElementById('auth-error-message');
    const connectionErrorSection = document.getElementById('connection-error-section');
    const connectionErrorMessage = document.getElementById('connection-error-message');
    const connectionRetryBtn = document.getElementById('connection-retry-btn');
    const pollingWarning = document.getElementById('polling-warning');

    const outcomeSection = document.getElementById('outcome-section');
    const outcomeStopStripe = document.getElementById('outcome-stop-stripe');
    const outcomeBanner = document.getElementById('outcome-banner');
    const outcomeHeading = document.getElementById('outcome-heading');
    const outcomeSimLabel = document.getElementById('outcome-sim-label');
    const outcomeSummary = document.getElementById('outcome-summary');
    const outcomeReasons = document.getElementById('outcome-reasons');
    const outcomeActions = document.getElementById('outcome-actions');
    const startNewAttemptBtn = document.getElementById('start-new-attempt-btn');

    const readingSection = document.getElementById('reading-section');
    const refreshReadingBtn = document.getElementById('refresh-reading-btn');

    const entrySection = document.getElementById('entry-section');
    const readingsForm = document.getElementById('readings-form');
    const inputO2 = document.getElementById('input-o2');
    const inputCo = document.getElementById('input-co');
    const inputH2s = document.getElementById('input-h2s');
    const inputLel = document.getElementById('input-lel');
    const entryError = document.getElementById('entry-error');

    const reviewSection = document.getElementById('review-section');
    const reviewO2 = document.getElementById('review-o2');
    const reviewCo = document.getElementById('review-co');
    const reviewH2s = document.getElementById('review-h2s');
    const reviewLel = document.getElementById('review-lel');
    const lockError = document.getElementById('lock-error');
    const lockBtn = document.getElementById('lock-btn');
    const editBtn = document.getElementById('edit-btn');

    const lockedSection = document.getElementById('locked-section');
    const controlCodeValue = document.getElementById('control-code-value');
    const controlCodeExpiry = document.getElementById('control-code-expiry');
    const lockedO2 = document.getElementById('locked-o2');
    const lockedCo = document.getElementById('locked-co');
    const lockedH2s = document.getElementById('locked-h2s');
    const lockedLel = document.getElementById('locked-lel');
    const expiredCodeActions = document.getElementById('expired-code-actions');
    const expiredNewAttemptBtn = document.getElementById('expired-new-attempt-btn');
    const photoSubmitError = document.getElementById('photo-submit-error');
    const submitPhotoBtn = document.getElementById('submit-photo-btn');

    const noMonitorSection = document.getElementById('no-monitor-section');
    const noMonitorBtn = document.getElementById('no-monitor-btn');
    const noMonitorConfirm = document.getElementById('no-monitor-confirm');
    const noMonitorConfirmBtn = document.getElementById('no-monitor-confirm-btn');
    const noMonitorCancelBtn = document.getElementById('no-monitor-cancel-btn');

    let currentJob = null;
    let currentShownSeq = 0;
    let nextRequestSeq = 0;
    let draftTyped = null;
    let startingNewAttempt = false;
    let expiryTimerId = null;
    let readingPollId = null;
    let cameraActiveForAttemptId = null;

    const camera = window.TopsideCamera.createCameraController({
      onCapture() {
        photoSubmitError.hidden = true;
        submitPhotoBtn.disabled = false;
      },
      onRetake() {
        photoSubmitError.hidden = true;
      },
    });

    function clearTimers() {
      if (expiryTimerId) {
        window.clearInterval(expiryTimerId);
        expiryTimerId = null;
      }
      if (readingPollId) {
        window.clearInterval(readingPollId);
        readingPollId = null;
      }
    }

    function syncStopMode(active) {
      if (!document.body || !document.body.classList) {
        return;
      }
      if (isStopJob(currentJob)) {
        document.body.classList.add('is-stop-mode');
        return;
      }
      document.body.classList.toggle('is-stop-mode', Boolean(active));
    }

    function hideAllWorkSections() {
      outcomeSection.hidden = true;
      readingSection.hidden = true;
      entrySection.hidden = true;
      reviewSection.hidden = true;
      lockedSection.hidden = true;
      noMonitorSection.hidden = true;
      syncStopMode(false);
    }

    function updateStepIndicator(activeStage, outcome) {
      if (!stepIndicator) {
        return;
      }
      if (!activeStage) {
        stepIndicator.hidden = true;
        return;
      }

      stepIndicator.hidden = false;
      const activeIdx = stepItems.findIndex((item) => item.key === activeStage);
      for (let i = 0; i < stepItems.length; i += 1) {
        const el = stepItems[i].el;
        if (!el) continue;

        if (i < activeIdx) {
          el.className = 'step-item is-done';
        } else if (i === activeIdx) {
          if (activeStage === 'result' && outcome === 'STOP') {
            el.className = 'step-item is-active is-active-stop';
          } else if (activeStage === 'result' && outcome === 'RECHECK') {
            el.className = 'step-item is-active is-active-recheck';
          } else if (activeStage === 'result' && outcome === 'UNVERIFIED') {
            el.className = 'step-item is-active is-active-unverified';
          } else if (activeStage === 'result' && outcome === 'NO STOP FOUND') {
            el.className = 'step-item is-active is-active-no-stop';
          } else {
            el.className = 'step-item is-active';
          }
        } else {
          el.className = 'step-item';
        }
      }
    }

    function showAuthError(message) {
      clearTimers();
      camera.hideAll();
      cameraActiveForAttemptId = null;
      hideAllWorkSections();
      updateStepIndicator(null);
      if (connectionErrorSection) connectionErrorSection.hidden = true;
      if (pollingWarning) pollingWarning.hidden = true;
      jobStatusPill.textContent = 'Unavailable';
      jobStatusPill.className = 'status-pill status-error';
      authErrorMessage.textContent = message;
      authErrorSection.hidden = false;
    }

    function showTransientConnectionIssue(message) {
      // Keep the current screen, keep polling, and keep No Monitor available when a job is already shown.
      if (currentJob !== null) {
        if (pollingWarning) {
          pollingWarning.textContent = message;
          pollingWarning.hidden = false;
        }
        return;
      }

      // On initial load before any job is shown, show a retryable connection issue (NOT Access Error).
      clearTimers();
      camera.hideAll();
      cameraActiveForAttemptId = null;
      hideAllWorkSections();
      updateStepIndicator(null);
      authErrorSection.hidden = true;
      if (pollingWarning) pollingWarning.hidden = true;
      jobStatusPill.textContent = 'Connection issue';
      jobStatusPill.className = 'status-pill status-warn';
      if (connectionErrorMessage) connectionErrorMessage.textContent = message;
      if (connectionErrorSection) connectionErrorSection.hidden = false;
    }

    async function apiFetch(path, options = {}) {
      const headers = new Headers(options.headers || {});
      headers.set('Authorization', `Bearer ${token}`);
      const response = await fetch(path, { ...options, headers });
      let data = null;
      try {
        data = await response.json();
      } catch (_err) {
        data = null;
      }
      return { status: response.status, ok: response.ok, data };
    }

    function populateReasons(reasons, outcome) {
      outcomeReasons.textContent = '';
      if (!Array.isArray(reasons) || reasons.length === 0) {
        outcomeReasons.hidden = true;
        return;
      }
      for (const r of reasons) {
        if (!r || r.audience !== 'crew' || !r.message) continue;
        if (outcome === 'STOP' && r.severity !== 'STOP') continue;
        const li = document.createElement('li');
        li.textContent = r.message;
        outcomeReasons.appendChild(li);
      }
      outcomeReasons.hidden = outcomeReasons.childElementCount === 0;
    }

    function renderOutcomeBanner(outcome, reasons, showNewAttemptButton, outcomeLabel) {
      outcomeBanner.className = 'outcome-banner';
      if (outcomeStopStripe) outcomeStopStripe.hidden = true;
      if (outcomeSimLabel) outcomeSimLabel.hidden = true;

      if (outcome === 'STOP') {
        syncStopMode(true);
        outcomeSection.className = 'card outcome-card-fullscreen outcome-shell-stop';
        outcomeBanner.classList.add('outcome-stop');
        if (outcomeStopStripe) outcomeStopStripe.hidden = false;
        outcomeHeading.textContent = 'STOP';
        outcomeSummary.textContent = 'Do not enter. Tell your supervisor.';
      } else if (outcome === 'RECHECK') {
        syncStopMode(false);
        outcomeSection.className = 'card outcome-card-fullscreen outcome-shell-recheck';
        outcomeBanner.classList.add('outcome-recheck');
        outcomeHeading.textContent = 'RECHECK';
        outcomeSummary.textContent =
          'Do not enter. Check the detector and take a new reading.';
      } else if (outcome === 'UNVERIFIED') {
        syncStopMode(false);
        outcomeSection.className = 'card outcome-card-fullscreen outcome-shell-unverified';
        outcomeBanner.classList.add('outcome-unverified');
        outcomeHeading.textContent = 'UNVERIFIED';
        outcomeSummary.textContent =
          'Do not enter. The photo was not verified. Check again.';
      } else if (outcome === 'NO STOP FOUND') {
        syncStopMode(false);
        const label = outcomeLabel || 'TRAINING - SIMULATED CARD';
        outcomeSection.className = 'card outcome-card-fullscreen outcome-shell-no-stop';
        outcomeBanner.classList.add('outcome-no-stop');
        outcomeHeading.textContent = 'NO STOP FOUND';
        if (outcomeSimLabel) {
          outcomeSimLabel.textContent = label;
          outcomeSimLabel.hidden = false;
        }
        outcomeSummary.textContent =
          'Follow your site entry procedure. This app does not permit entry.';
      }

      updateStepIndicator('result', outcome);
      populateReasons(reasons, outcome);
      outcomeActions.hidden = !showNewAttemptButton;
      outcomeSection.hidden = false;
    }

    function updateCodeExpiryDisplay(attempt) {
      if (!attempt || !attempt.controlCodeExpiresAt) {
        controlCodeExpiry.textContent = '';
        expiredCodeActions.hidden = true;
        return;
      }

      const expiresMs = Date.parse(attempt.controlCodeExpiresAt);
      const remainingMs = expiresMs - Date.now();
      if (attempt.controlCodeExpired || remainingMs <= 0) {
        controlCodeExpiry.textContent = 'Control code expired';
        controlCodeExpiry.classList.add('control-code-expired');
        expiredCodeActions.hidden = false;
        return;
      }

      const totalSec = Math.ceil(remainingMs / 1000);
      const mins = Math.floor(totalSec / 60);
      const secs = String(totalSec % 60).padStart(2, '0');
      controlCodeExpiry.textContent = `Expires in ${mins}:${secs}`;
      controlCodeExpiry.classList.remove('control-code-expired');
      expiredCodeActions.hidden = true;
    }

    function resetNoMonitorPrompt() {
      noMonitorConfirm.hidden = true;
      noMonitorBtn.hidden = false;
    }

    function showEntryForm() {
      clearTimers();
      camera.hideAll();
      cameraActiveForAttemptId = null;
      hideAllWorkSections();
      updateStepIndicator('type');

      entryError.hidden = true;
      lockError.hidden = true;
      entrySection.hidden = false;
      noMonitorSection.hidden = false;
      resetNoMonitorPrompt();
    }

    function showReviewScreen() {
      hideAllWorkSections();
      updateStepIndicator('lock');
      reviewO2.textContent = draftTyped.o2;
      reviewCo.textContent = draftTyped.co;
      reviewH2s.textContent = draftTyped.h2s;
      reviewLel.textContent = draftTyped.lel;
      lockError.hidden = true;
      reviewSection.hidden = false;
      noMonitorSection.hidden = false;
      resetNoMonitorPrompt();
    }

    function applyJobUpdate(incomingJob, requestSeq) {
      if (
        !shouldApplyCrewJobUpdate(
          { job: currentJob, requestSeq: currentShownSeq },
          { job: incomingJob, requestSeq }
        )
      ) {
        return false;
      }

      currentJob = incomingJob;
      currentShownSeq = Math.max(currentShownSeq, requestSeq || 0);
      renderJob(incomingJob);
      return true;
    }

    function renderJob(job) {
      authErrorSection.hidden = true;
      if (connectionErrorSection) connectionErrorSection.hidden = true;
      if (pollingWarning) pollingWarning.hidden = true;
      clearTimers();

      if (isStopJob(job)) {
        syncStopMode(true);
        jobStatusPill.textContent = 'STOP';
        jobStatusPill.className = 'status-pill status-stop';
      } else if (job.activeAttempt && job.activeAttempt.state === 'LOCKED') {
        jobStatusPill.textContent = 'Locked: Capture Photo';
        jobStatusPill.className = 'status-pill status-ready';
      } else if (job.activeAttempt && job.activeAttempt.readingInProgress) {
        jobStatusPill.textContent = 'Reading Photo';
        jobStatusPill.className = 'status-pill status-unverified';
      } else if (job.latestOutcome) {
        jobStatusPill.textContent = job.latestOutcome;
        if (job.latestOutcome === 'NO STOP FOUND') {
          jobStatusPill.className = 'status-pill status-neutral';
        } else if (job.latestOutcome === 'UNVERIFIED') {
          jobStatusPill.className = 'status-pill status-unverified';
        } else {
          jobStatusPill.className = 'status-pill status-warn';
        }
      } else {
        jobStatusPill.textContent = 'Open';
        jobStatusPill.className = 'status-pill';
      }

      // 1. STOP is final for the entire job
      if (isStopJob(job)) {
        startingNewAttempt = false;
        draftTyped = null;
        camera.hideAll();
        cameraActiveForAttemptId = null;
        hideAllWorkSections();
        renderOutcomeBanner('STOP', job.stopReasons, false);
        return;
      }

      // 2. If user explicitly chose "Start New Check Attempt", show blind entry form
      if (startingNewAttempt && job.canStartNewAttempt) {
        if (draftTyped) {
          showReviewScreen();
        } else {
          showEntryForm();
        }
        return;
      }

      // 3. Active LOCKED attempt -> restore large 4-digit code & live rear camera
      if (job.activeAttempt && job.activeAttempt.state === 'LOCKED') {
        const attempt = job.activeAttempt;
        hideAllWorkSections();
        updateStepIndicator('photograph');
        controlCodeValue.textContent = attempt.controlCode || '----';
        lockedO2.textContent = attempt.typed ? `${attempt.typed.o2} %` : '—';
        lockedCo.textContent = attempt.typed ? `${attempt.typed.co} ppm` : '—';
        lockedH2s.textContent = attempt.typed ? `${attempt.typed.h2s} ppm` : '—';
        lockedLel.textContent = attempt.typed ? `${attempt.typed.lel} %LEL` : '—';
        photoSubmitError.hidden = true;
        lockedSection.hidden = false;
        noMonitorSection.hidden = false;
        resetNoMonitorPrompt();

        updateCodeExpiryDisplay(attempt);
        expiryTimerId = window.setInterval(() => updateCodeExpiryDisplay(attempt), 1000);

        if (cameraActiveForAttemptId !== attempt.attemptId) {
          cameraActiveForAttemptId = attempt.attemptId;
          camera.startCamera();
        }
        return;
      }

      // 4. Active READING attempt (not timed out)
      if (job.activeAttempt && job.activeAttempt.readingInProgress) {
        camera.hideAll();
        cameraActiveForAttemptId = null;
        hideAllWorkSections();
        updateStepIndicator('photograph');
        readingSection.hidden = false;
        noMonitorSection.hidden = false;
        resetNoMonitorPrompt();
        readingPollId = window.setInterval(() => {
          loadJob();
        }, 2500);
        return;
      }

      // 5. Latest outcome finished (RECHECK / UNVERIFIED / NO STOP FOUND / >90s timeout)
      camera.hideAll();
      cameraActiveForAttemptId = null;
      if (job.latestOutcome) {
        hideAllWorkSections();
        const latestAttempt =
          job.activeAttempt ||
          (Array.isArray(job.attempts) && job.attempts.length > 0
            ? job.attempts[job.attempts.length - 1]
            : null);
        renderOutcomeBanner(
          job.latestOutcome,
          latestAttempt ? latestAttempt.reasons : [],
          job.canStartNewAttempt,
          job.latestOutcomeLabel || (latestAttempt ? latestAttempt.outcomeLabel : null)
        );
        noMonitorSection.hidden = false;
        resetNoMonitorPrompt();
        return;
      }

      // 6. Fresh open job with no attempts yet -> blind entry form
      showEntryForm();
    }

    async function loadJob() {
      if (!token) {
        showAuthError('Missing crew access token in this link. Ask your supervisor for the crew link.');
        return;
      }

      const reqSeq = ++nextRequestSeq;
      try {
        const res = await apiFetch('/api/crew/job');
        if (res.status === 401 || res.status === 403) {
          showAuthError((res.data && res.data.error) || 'Access denied for this link.');
          return;
        }
        if (!res.ok || !res.data || !res.data.job) {
          showTransientConnectionIssue(
            'Temporary server error while checking status. Retrying automatically...'
          );
          return;
        }
        if (pollingWarning) pollingWarning.hidden = true;
        applyJobUpdate(res.data.job, reqSeq);
      } catch (_err) {
        showTransientConnectionIssue(
          'Connection interrupted while checking status. Retrying automatically...'
        );
      }
    }

    readingsForm.addEventListener('submit', (event) => {
      event.preventDefault();
      entryError.hidden = true;

      const typed = {
        o2: inputO2.value.trim(),
        co: inputCo.value.trim(),
        h2s: inputH2s.value.trim(),
        lel: inputLel.value.trim(),
      };

      if (!typed.o2 || !typed.co || !typed.h2s || !typed.lel) {
        entryError.textContent = 'Enter all four gas readings (O2, CO, H2S, LEL) before continuing.';
        entryError.hidden = false;
        return;
      }

      draftTyped = typed;
      showReviewScreen();
    });

    editBtn.addEventListener('click', () => {
      draftTyped = null;
      showEntryForm();
    });

    lockBtn.addEventListener('click', async () => {
      if (!draftTyped) return;
      lockBtn.disabled = true;
      editBtn.disabled = true;
      lockError.hidden = true;

      const reqSeq = ++nextRequestSeq;
      try {
        const res = await apiFetch('/api/crew/attempts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ typed: draftTyped }),
        });

        if (res.status === 401 || res.status === 403) {
          showAuthError((res.data && res.data.error) || 'Access denied for this link.');
          return;
        }

        if (res.status === 400) {
          const msg =
            (res.data && res.data.reasons && res.data.reasons[0] && res.data.reasons[0].message) ||
            (res.data && res.data.error) ||
            'One or more typed readings are blank or unreadable. Edit and try again.';
          lockError.textContent = msg;
          lockError.hidden = false;
          return;
        }

        if (res.data && res.data.job) {
          draftTyped = null;
          startingNewAttempt = false;
          readingsForm.reset();
          applyJobUpdate(res.data.job, reqSeq);
          return;
        }

        lockError.textContent = (res.data && res.data.error) || 'Could not lock readings. Try again.';
        lockError.hidden = false;
      } catch (_err) {
        lockError.textContent = 'Could not reach the server to lock readings.';
        lockError.hidden = false;
      } finally {
        lockBtn.disabled = false;
        editBtn.disabled = false;
      }
    });

    submitPhotoBtn.addEventListener('click', async () => {
      const blob = camera.getLastBlob();
      if (!blob || !currentJob || !currentJob.activeAttempt) {
        return;
      }

      submitPhotoBtn.disabled = true;
      photoSubmitError.hidden = true;

      const reqSeq = ++nextRequestSeq;
      try {
        const res = await apiFetch(
          `/api/crew/attempts/${encodeURIComponent(currentJob.activeAttempt.attemptId)}/photo`,
          {
            method: 'POST',
            headers: { 'Content-Type': blob.type || 'image/jpeg' },
            body: blob,
          }
        );

        if (res.status === 401 || res.status === 403) {
          showAuthError((res.data && res.data.error) || 'Access denied for this link.');
          return;
        }

        if (res.data && res.data.job) {
          cameraActiveForAttemptId = null;
          camera.hideAll();
          applyJobUpdate(res.data.job, reqSeq);
          return;
        }

        photoSubmitError.textContent =
          (res.data && res.data.error) || 'Photo submission did not complete. Try again.';
        photoSubmitError.hidden = false;
        submitPhotoBtn.disabled = false;
      } catch (_err) {
        photoSubmitError.textContent = 'Could not reach the server to submit the photo.';
        photoSubmitError.hidden = false;
        submitPhotoBtn.disabled = false;
      }
    });

    startNewAttemptBtn.addEventListener('click', () => {
      startingNewAttempt = true;
      draftTyped = null;
      readingsForm.reset();
      showEntryForm();
    });

    expiredNewAttemptBtn.addEventListener('click', () => {
      startingNewAttempt = true;
      draftTyped = null;
      readingsForm.reset();
      showEntryForm();
    });

    refreshReadingBtn.addEventListener('click', () => {
      loadJob();
    });

    if (connectionRetryBtn) {
      connectionRetryBtn.addEventListener('click', () => {
        loadJob();
      });
    }

    noMonitorBtn.addEventListener('click', () => {
      noMonitorBtn.hidden = true;
      noMonitorConfirm.hidden = false;
    });

    noMonitorCancelBtn.addEventListener('click', () => {
      resetNoMonitorPrompt();
    });

    noMonitorConfirmBtn.addEventListener('click', async () => {
      noMonitorConfirmBtn.disabled = true;
      const reqSeq = ++nextRequestSeq;
      try {
        const res = await apiFetch('/api/crew/no-monitor', { method: 'POST' });
        if (res.status === 401 || res.status === 403) {
          showAuthError((res.data && res.data.error) || 'Access denied for this link.');
          return;
        }
        if (res.data && res.data.job) {
          applyJobUpdate(res.data.job, reqSeq);
        }
      } finally {
        noMonitorConfirmBtn.disabled = false;
      }
    });

    loadJob();
  }

  initTopsideCrewDom();
})(typeof window !== 'undefined' ? window : globalThis);
