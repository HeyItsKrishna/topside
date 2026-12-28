'use strict';

(function initTopsideSupervisor() {
  const token = window.location.hash ? window.location.hash.slice(1).trim() : '';

  const statusPill = document.getElementById('sup-status-pill');
  const errorSection = document.getElementById('sup-error-section');
  const errorMessage = document.getElementById('sup-error-message');

  const summarySection = document.getElementById('sup-summary-section');
  const refreshBtn = document.getElementById('sup-refresh-btn');
  const outcomeBanner = document.getElementById('sup-outcome-banner');
  const outcomeHeading = document.getElementById('sup-outcome-heading');
  const stopReasonsList = document.getElementById('sup-stop-reasons');

  const jobIdEl = document.getElementById('sup-job-id');
  const jobStatusEl = document.getElementById('sup-job-status');
  const latestOutcomeEl = document.getElementById('sup-latest-outcome');
  const attemptCountEl = document.getElementById('sup-attempt-count');
  const createdAtEl = document.getElementById('sup-created-at');
  const stoppedAtEl = document.getElementById('sup-stopped-at');

  const attemptsSection = document.getElementById('sup-attempts-section');
  const noAttemptsEl = document.getElementById('sup-no-attempts');
  const attemptsListEl = document.getElementById('sup-attempts-list');

  function showError(msg) {
    summarySection.hidden = true;
    attemptsSection.hidden = true;
    statusPill.textContent = 'Unavailable';
    statusPill.className = 'status-pill status-error';
    errorMessage.textContent = msg;
    errorSection.hidden = false;
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  }

  function pillClassForOutcome(outcome, state) {
    if (outcome === 'STOP') return 'status-pill status-stop';
    if (outcome === 'RECHECK' || outcome === 'UNVERIFIED') return 'status-pill status-warn';
    if (outcome === 'NO STOP FOUND') return 'status-pill status-neutral';
    if (state === 'LOCKED') return 'status-pill status-ready';
    return 'status-pill';
  }

  function createMetaItem(label, value) {
    const wrapper = document.createElement('div');
    wrapper.className = 'meta-item';
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    wrapper.appendChild(dt);
    wrapper.appendChild(dd);
    return wrapper;
  }

  function renderAttempts(attempts) {
    attemptsListEl.textContent = '';
    if (!Array.isArray(attempts) || attempts.length === 0) {
      noAttemptsEl.hidden = false;
      return;
    }

    noAttemptsEl.hidden = true;
    for (const attempt of attempts.slice().reverse()) {
      const card = document.createElement('article');
      card.className = 'attempt-card';

      const header = document.createElement('div');
      header.className = 'card-header';

      const title = document.createElement('h3');
      title.className = 'section-title';
      const kindLabel =
        attempt.kind === 'NO_MONITOR_ON_SITE' ? 'No Monitor on Site' : 'Gas Check';
      title.textContent = `Attempt #${attempt.attemptNumber} — ${kindLabel}`;

      const badge = document.createElement('span');
      badge.className = pillClassForOutcome(attempt.outcome, attempt.state);
      badge.textContent = attempt.outcome || attempt.state;

      header.appendChild(title);
      header.appendChild(badge);
      card.appendChild(header);

      const grid = document.createElement('dl');
      grid.className = 'meta-grid';
      grid.appendChild(createMetaItem('State', attempt.state));
      grid.appendChild(createMetaItem('Created', formatTimestamp(attempt.createdAt)));

      if (attempt.typed) {
        grid.appendChild(
          createMetaItem(
            'Typed Readings',
            `O2: ${attempt.typed.o2}%, CO: ${attempt.typed.co} ppm, H2S: ${attempt.typed.h2s} ppm, LEL: ${attempt.typed.lel}%`
          )
        );
      }

      if (attempt.controlCode) {
        const flags = [];
        flags.push(attempt.controlCodeUsed ? 'Used' : 'Unused');
        if (attempt.controlCodeExpiredAtSubmit === true) {
          flags.push('Expired at submit');
        } else if (attempt.controlCodeExpired) {
          flags.push('Expired');
        }
        grid.appendChild(
          createMetaItem('Control Code', `${attempt.controlCode} (${flags.join(', ')})`)
        );
      }

      if (attempt.timedOut) {
        grid.appendChild(createMetaItem('Timeout', 'Exceeded 90 seconds'));
      }

      if (attempt.lateStopRecorded) {
        grid.appendChild(createMetaItem('Late STOP', 'Recorded after threshold/subsequent attempt'));
      }

      if (attempt.outcome === 'NO STOP FOUND') {
        grid.appendChild(
          createMetaItem('Label', attempt.outcomeLabel || 'TRAINING - SIMULATED CARD')
        );
      }

      if (attempt.model) {
        grid.appendChild(createMetaItem('Reader Model', attempt.model));
      }

      if (attempt.photoSummary && attempt.photoSummary.readings) {
        const r = attempt.photoSummary.readings;
        grid.appendChild(
          createMetaItem(
            'Photo Readings',
            `O2: ${r.o2 && r.o2.value} ${r.o2 && r.o2.unit}, CO: ${r.co && r.co.value} ${r.co && r.co.unit}, H2S: ${r.h2s && r.h2s.value} ${r.h2s && r.h2s.unit}, LEL: ${r.lel && r.lel.value} ${r.lel && r.lel.unit}`
          )
        );
      }

      card.appendChild(grid);

      const supReasons = Array.isArray(attempt.reasons)
        ? attempt.reasons.filter((r) => r && r.audience === 'supervisor')
        : [];
      if (supReasons.length > 0) {
        const list = document.createElement('ul');
        list.className = 'reason-list';
        for (const r of supReasons) {
          const li = document.createElement('li');
          li.textContent = `[${r.severity}] ${r.message}`;
          list.appendChild(li);
        }
        card.appendChild(list);
      }

      attemptsListEl.appendChild(card);
    }
  }

  function renderJob(job) {
    errorSection.hidden = true;
    summarySection.hidden = false;
    attemptsSection.hidden = false;

    const currentResult = job.status === 'STOP' ? 'STOP' : job.latestOutcome || 'Pending';
    statusPill.textContent = currentResult;
    statusPill.className = pillClassForOutcome(currentResult, job.status);

    jobIdEl.textContent = job.jobId;
    jobStatusEl.textContent = job.status;
    latestOutcomeEl.textContent = currentResult;
    attemptCountEl.textContent = String(job.attemptCount || 0);
    createdAtEl.textContent = formatTimestamp(job.createdAt);
    stoppedAtEl.textContent = formatTimestamp(job.stoppedAt);

    if (job.status === 'STOP') {
      outcomeBanner.className = 'outcome-banner outcome-stop';
      outcomeHeading.textContent = 'JOB RESULT: STOP — DO NOT ENTER';
      stopReasonsList.textContent = '';
      const supStopReasons = Array.isArray(job.stopReasons)
        ? job.stopReasons.filter((r) => r && r.audience === 'supervisor')
        : [];
      for (const r of supStopReasons) {
        const li = document.createElement('li');
        li.textContent = r.message;
        stopReasonsList.appendChild(li);
      }
      stopReasonsList.hidden = stopReasonsList.childElementCount === 0;
      outcomeBanner.hidden = false;
    } else if (job.latestOutcome) {
      outcomeBanner.className =
        job.latestOutcome === 'NO STOP FOUND'
          ? 'outcome-banner outcome-no-stop'
          : 'outcome-banner outcome-recheck';
      outcomeHeading.textContent =
        job.latestOutcome === 'NO STOP FOUND'
          ? `CURRENT RESULT: NO STOP FOUND — ${job.latestOutcomeLabel || 'TRAINING - SIMULATED CARD'}`
          : `CURRENT RESULT: ${job.latestOutcome}`;
      stopReasonsList.hidden = true;
      outcomeBanner.hidden = false;
    } else {
      outcomeBanner.hidden = true;
    }

    renderAttempts(job.attempts);
  }

  async function loadJob() {
    if (!token) {
      showError('Missing supervisor access token in this link.');
      return;
    }

    refreshBtn.disabled = true;
    try {
      const response = await fetch('/api/supervisor/job', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json().catch(() => null);

      if (response.status === 401 || response.status === 403) {
        showError((data && data.error) || 'Access denied for this supervisor link.');
        return;
      }
      if (!response.ok || !data || !data.job) {
        showError('Could not load supervisor job view.');
        return;
      }
      renderJob(data.job);
    } catch (_err) {
      showError('Could not reach the server. Check your connection and try refreshing.');
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', loadJob);
  loadJob();
})();
