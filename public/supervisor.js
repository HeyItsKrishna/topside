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
  const simLabelEl = document.getElementById('sup-sim-label');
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

  let jobIsStop = false;

  function syncStopMode(active) {
    if (!document.body || !document.body.classList) {
      return;
    }
    if (jobIsStop) {
      document.body.classList.add('is-stop-mode');
      return;
    }
    document.body.classList.toggle('is-stop-mode', Boolean(active));
  }

  const PLAIN_DECIMAL_RE = /^-?\d{1,6}(?:\.\d{1,6})?$/;

  const GAS_CHANNELS = [
    { key: 'o2', label: 'O2', typedUnit: '%' },
    { key: 'co', label: 'CO', typedUnit: 'ppm' },
    { key: 'h2s', label: 'H2S', typedUnit: 'ppm' },
    { key: 'lel', label: 'LEL', typedUnit: '%LEL' },
  ];

  function showError(msg) {
    summarySection.hidden = true;
    attemptsSection.hidden = true;
    statusPill.textContent = 'Unavailable';
    statusPill.className = 'status-pill status-error';
    errorMessage.textContent = msg;
    errorSection.hidden = false;
  }

  function parseTimestampMs(iso) {
    if (typeof iso !== 'string') return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  }

  function pillClassForOutcome(outcome, state) {
    if (outcome === 'STOP') return 'status-pill status-stop';
    if (outcome === 'RECHECK') return 'status-pill status-warn';
    if (outcome === 'UNVERIFIED') return 'status-pill status-unverified';
    if (outcome === 'NO STOP FOUND') return 'status-pill status-neutral';
    if (state === 'LOCKED') return 'status-pill status-ready';
    if (state === 'READING') return 'status-pill status-unverified';
    return 'status-pill';
  }

  function nodeClassForOutcome(outcome) {
    if (outcome === 'STOP') return 'attempt-node attempt-node-stop';
    if (outcome === 'RECHECK') return 'attempt-node attempt-node-recheck';
    if (outcome === 'UNVERIFIED') return 'attempt-node attempt-node-unverified';
    if (outcome === 'NO STOP FOUND') return 'attempt-node attempt-node-no-stop';
    return 'attempt-node';
  }

  function bannerClassForOutcome(outcome) {
    if (outcome === 'STOP') return 'outcome-banner outcome-stop';
    if (outcome === 'RECHECK') return 'outcome-banner outcome-recheck';
    if (outcome === 'UNVERIFIED') return 'outcome-banner outcome-unverified';
    if (outcome === 'NO STOP FOUND') return 'outcome-banner outcome-no-stop';
    return 'outcome-banner';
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

  function sortAttemptsNewestFirst(attempts) {
    return attempts.slice().sort((a, b) => {
      const aMs = parseTimestampMs(a && a.createdAt);
      const bMs = parseTimestampMs(b && b.createdAt);
      if (aMs !== null && bMs !== null && bMs !== aMs) {
        return bMs - aMs;
      }
      const aNum = typeof (a && a.attemptNumber) === 'number' ? a.attemptNumber : 0;
      const bNum = typeof (b && b.attemptNumber) === 'number' ? b.attemptNumber : 0;
      return bNum - aNum;
    });
  }

  // Display-only comparison: never judges, never shows "Matched".
  // Only flags "DIFFERENT" or "NOT READ". Server outcome and reasons stay authoritative.
  function classifyReadingRow(typedRaw, photoEntry, hasPhotoSummary, attemptState) {
    const typedStr = typeof typedRaw === 'string' ? typedRaw.trim() : '';
    const photoVal =
      photoEntry && typeof photoEntry.value === 'string' ? photoEntry.value.trim() : '';
    const photoUnit =
      photoEntry && typeof photoEntry.unit === 'string' ? photoEntry.unit.trim() : '';

    if (!hasPhotoSummary || photoVal === '') {
      if (!hasPhotoSummary && attemptState !== 'FINISHED') {
        return {
          typedStr,
          photoDisplay: 'Pending',
          photoUnit: '',
          flag: null,
        };
      }
      return {
        typedStr,
        photoDisplay: '—',
        photoUnit: '',
        flag: 'NOT READ',
      };
    }

    if (typedStr === '') {
      return {
        typedStr,
        photoDisplay: photoVal,
        photoUnit,
        flag: 'DIFFERENT',
      };
    }

    let isDifferent = false;
    if (PLAIN_DECIMAL_RE.test(typedStr) && PLAIN_DECIMAL_RE.test(photoVal)) {
      const typedNeg = typedStr.startsWith('-');
      const photoNeg = photoVal.startsWith('-');
      isDifferent = typedNeg !== photoNeg || Number(typedStr) !== Number(photoVal);
    } else {
      isDifferent = typedStr.toUpperCase() !== photoVal.toUpperCase();
    }

    return {
      typedStr,
      photoDisplay: photoVal,
      photoUnit,
      flag: isDifferent ? 'DIFFERENT' : null,
    };
  }

  function createComparisonTable(attempt) {
    const hasPhotoSummary = Boolean(attempt.photoSummary && attempt.photoSummary.readings);
    const photoReadings = hasPhotoSummary ? attempt.photoSummary.readings : null;

    const wrap = document.createElement('div');
    wrap.className = 'comparison-wrap';

    const table = document.createElement('table');
    table.className = 'comparison-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const headers = [
      { text: 'Gas', cls: 'comparison-col-gas' },
      { text: 'Typed', cls: 'comparison-col-val' },
      { text: 'Photo', cls: 'comparison-col-val' },
      { text: 'Note', cls: 'comparison-col-flag' },
    ];
    for (const h of headers) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.className = h.cls;
      th.textContent = h.text;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const ch of GAS_CHANNELS) {
      const typedRaw = attempt.typed ? attempt.typed[ch.key] : null;
      const photoEntry = photoReadings ? photoReadings[ch.key] : null;
      const rowInfo = classifyReadingRow(typedRaw, photoEntry, hasPhotoSummary, attempt.state);

      const tr = document.createElement('tr');
      if (rowInfo.flag === 'DIFFERENT') {
        tr.className = 'comparison-row-different';
      } else if (rowInfo.flag === 'NOT READ') {
        tr.className = 'comparison-row-not-read';
      }

      const tdGas = document.createElement('td');
      tdGas.className = 'comparison-gas';
      tdGas.textContent = ch.label;
      tr.appendChild(tdGas);

      const tdTyped = document.createElement('td');
      tdTyped.className = 'comparison-value';
      if (rowInfo.typedStr !== '') {
        tdTyped.appendChild(document.createTextNode(rowInfo.typedStr));
        const unitSpan = document.createElement('span');
        unitSpan.className = 'comparison-unit';
        unitSpan.textContent = ch.typedUnit;
        tdTyped.appendChild(unitSpan);
      } else {
        tdTyped.textContent = '—';
      }
      tr.appendChild(tdTyped);

      const tdPhoto = document.createElement('td');
      tdPhoto.className = 'comparison-value';
      tdPhoto.appendChild(document.createTextNode(rowInfo.photoDisplay));
      if (rowInfo.photoUnit) {
        const photoUnitSpan = document.createElement('span');
        photoUnitSpan.className = 'comparison-unit';
        photoUnitSpan.textContent = rowInfo.photoUnit;
        tdPhoto.appendChild(photoUnitSpan);
      }
      tr.appendChild(tdPhoto);

      const tdFlag = document.createElement('td');
      if (rowInfo.flag === 'DIFFERENT') {
        const flagEl = document.createElement('span');
        flagEl.className = 'comparison-flag comparison-flag-different';
        flagEl.textContent = 'DIFFERENT';
        tdFlag.appendChild(flagEl);
      } else if (rowInfo.flag === 'NOT READ') {
        const flagEl = document.createElement('span');
        flagEl.className = 'comparison-flag comparison-flag-not-read';
        flagEl.textContent = 'NOT READ';
        tdFlag.appendChild(flagEl);
      }
      tr.appendChild(tdFlag);

      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderAttempts(attempts) {
    attemptsListEl.textContent = '';
    if (!Array.isArray(attempts) || attempts.length === 0) {
      noAttemptsEl.hidden = false;
      return;
    }

    noAttemptsEl.hidden = true;
    const sorted = sortAttemptsNewestFirst(attempts);
    const newestAttempt = sorted[0];

    for (const attempt of sorted) {
      const isNewest = attempt === newestAttempt;

      const timelineItem = document.createElement('div');
      timelineItem.className = 'attempt-timeline-item';

      const rail = document.createElement('div');
      rail.className = 'attempt-rail';
      rail.setAttribute('aria-hidden', 'true');
      const node = document.createElement('span');
      node.className = nodeClassForOutcome(attempt.outcome);
      const line = document.createElement('span');
      line.className = 'attempt-line';
      rail.appendChild(node);
      rail.appendChild(line);
      timelineItem.appendChild(rail);

      const card = document.createElement('article');
      card.className = isNewest ? 'attempt-card is-newest' : 'attempt-card';

      const header = document.createElement('div');
      header.className = 'card-header';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'attempt-title-group';

      if (isNewest) {
        const newestTag = document.createElement('span');
        newestTag.className = 'attempt-newest-tag';
        newestTag.textContent = 'Newest Attempt';
        titleGroup.appendChild(newestTag);
      }

      const title = document.createElement('h3');
      title.className = 'section-title';
      const kindLabel =
        attempt.kind === 'NO_MONITOR_ON_SITE' ? 'No Monitor on Site' : 'Gas Check';
      title.textContent = `Attempt #${attempt.attemptNumber}: ${kindLabel}`;
      titleGroup.appendChild(title);

      const timestamp = document.createElement('p');
      timestamp.className = 'attempt-timestamp';
      timestamp.textContent = formatTimestamp(attempt.createdAt);
      titleGroup.appendChild(timestamp);

      const badge = document.createElement('span');
      badge.className = pillClassForOutcome(attempt.outcome, attempt.state);
      badge.textContent = attempt.outcome || attempt.state;

      header.appendChild(titleGroup);
      header.appendChild(badge);
      card.appendChild(header);

      if (attempt.outcome === 'NO STOP FOUND') {
        const simBanner = document.createElement('p');
        simBanner.className = 'attempt-sim-banner';
        simBanner.textContent = attempt.outcomeLabel || 'TRAINING - SIMULATED CARD';
        card.appendChild(simBanner);
      }

      if (attempt.typed || (attempt.photoSummary && attempt.photoSummary.readings)) {
        card.appendChild(createComparisonTable(attempt));
      }

      const grid = document.createElement('dl');
      grid.className = 'meta-grid';
      grid.appendChild(createMetaItem('State', attempt.state));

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

      if (attempt.photoSummary && attempt.photoSummary.controlCode) {
        grid.appendChild(
          createMetaItem('Photo Code', String(attempt.photoSummary.controlCode))
        );
      }

      if (attempt.timedOut) {
        grid.appendChild(createMetaItem('Timeout', 'Exceeded 90 seconds'));
      }

      if (attempt.lateStopRecorded) {
        grid.appendChild(createMetaItem('Late STOP', 'Recorded after threshold or later attempt'));
      }

      if (attempt.model) {
        grid.appendChild(createMetaItem('Reader Model', attempt.model));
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

      timelineItem.appendChild(card);
      attemptsListEl.appendChild(timelineItem);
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

    if (simLabelEl) simLabelEl.hidden = true;

    if (job.status === 'STOP' || job.latestOutcome === 'STOP') {
      jobIsStop = true;
      syncStopMode(true);
      outcomeBanner.className = bannerClassForOutcome('STOP');
      outcomeHeading.textContent = 'JOB RESULT: STOP';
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
      syncStopMode(false);
      outcomeBanner.className = bannerClassForOutcome(job.latestOutcome);
      outcomeHeading.textContent = `CURRENT RESULT: ${job.latestOutcome}`;
      if (job.latestOutcome === 'NO STOP FOUND' && simLabelEl) {
        simLabelEl.textContent = job.latestOutcomeLabel || 'TRAINING - SIMULATED CARD';
        simLabelEl.hidden = false;
      }
      stopReasonsList.hidden = true;
      outcomeBanner.hidden = false;
    } else {
      syncStopMode(false);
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
