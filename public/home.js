'use strict';

(function initTopsideHome() {
  const createJobBtn = document.getElementById('create-job-btn');
  const createJobError = document.getElementById('create-job-error');
  const linksSection = document.getElementById('links-section');

  const crewLinkText = document.getElementById('crew-link-text');
  const copyCrewBtn = document.getElementById('copy-crew-btn');
  const copyCrewStatus = document.getElementById('copy-crew-status');
  const openCrewLink = document.getElementById('open-crew-link');

  const supervisorLinkText = document.getElementById('supervisor-link-text');
  const copySupervisorBtn = document.getElementById('copy-supervisor-btn');
  const copySupervisorStatus = document.getElementById('copy-supervisor-status');
  const openSupervisorLink = document.getElementById('open-supervisor-link');

  const firestoreSection = document.getElementById('firestore-section');
  const firestoreStatus = document.getElementById('firestore-status');
  const firestoreTestBtn = document.getElementById('firestore-test-btn');
  const firestoreResult = document.getElementById('firestore-result');
  const firestoreError = document.getElementById('firestore-error');
  const fsDatabase = document.getElementById('fs-database');
  const fsDocId = document.getElementById('fs-doc-id');
  const fsWrittenAt = document.getElementById('fs-written-at');
  const fsReadback = document.getElementById('fs-readback');
  const fsCleanup = document.getElementById('fs-cleanup');
  const fsDuration = document.getElementById('fs-duration');

  let currentCrewLink = '';
  let currentSupervisorLink = '';

  async function copyText(text, statusEl) {
    if (!text) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        statusEl.textContent = 'Copied';
        return;
      }
      throw new Error('Clipboard API unavailable');
    } catch (_err) {
      statusEl.textContent = 'Select and copy the link manually';
    }
  }

  async function handleCreateJob() {
    createJobBtn.disabled = true;
    createJobError.hidden = true;
    copyCrewStatus.textContent = '';
    copySupervisorStatus.textContent = '';

    try {
      const response = await fetch('/api/jobs', { method: 'POST' });
      const data = await response.json();

      if (!response.ok || !data.crewLink || !data.supervisorLink) {
        createJobError.textContent = data.error || 'Could not open a new job. Try again.';
        createJobError.hidden = false;
        return;
      }

      currentCrewLink = data.crewLink;
      currentSupervisorLink = data.supervisorLink;

      crewLinkText.textContent = currentCrewLink;
      openCrewLink.href = currentCrewLink;

      supervisorLinkText.textContent = currentSupervisorLink;
      openSupervisorLink.href = currentSupervisorLink;

      linksSection.hidden = false;
    } catch (_err) {
      createJobError.textContent = 'Could not reach the server to open a new job.';
      createJobError.hidden = false;
    } finally {
      createJobBtn.disabled = false;
    }
  }

  async function runFirestoreCheck() {
    firestoreTestBtn.disabled = true;
    firestoreStatus.textContent = 'Running...';
    firestoreStatus.classList.remove('status-ready', 'status-error');
    firestoreError.hidden = true;
    firestoreResult.hidden = true;

    try {
      const response = await fetch('/api/firestore-test', { method: 'POST' });
      const data = await response.json();

      if (!response.ok || !data.ok) {
        firestoreStatus.textContent = 'Failed';
        firestoreStatus.classList.add('status-error');
        firestoreError.textContent =
          data.error || `Firestore test returned HTTP ${response.status}.`;
        firestoreError.hidden = false;
        return;
      }

      fsDatabase.textContent = data.databaseId || '(default)';
      fsDocId.textContent = data.documentId || '—';
      fsWrittenAt.textContent = data.writtenAt || '—';
      fsReadback.textContent = data.readBackVerified ? 'Confirmed' : 'Not confirmed';
      fsCleanup.textContent = data.cleanedUp ? 'Deleted' : 'Not deleted';
      fsDuration.textContent =
        typeof data.durationMs === 'number' ? `${data.durationMs} ms` : '—';

      firestoreStatus.textContent = 'Verified';
      firestoreStatus.classList.add('status-ready');
      firestoreResult.hidden = false;
    } catch (_err) {
      firestoreStatus.textContent = 'Failed';
      firestoreStatus.classList.add('status-error');
      firestoreError.textContent = 'Could not reach the server Firestore test endpoint.';
      firestoreError.hidden = false;
    } finally {
      firestoreTestBtn.disabled = false;
    }
  }

  async function initOptionalFirestoreCard() {
    if (!firestoreSection) return;
    try {
      const response = await fetch('/api/features');
      if (!response.ok) {
        firestoreSection.remove();
        return;
      }
      const features = await response.json();
      if (features && features.firestoreTestEnabled === true) {
        firestoreSection.hidden = false;
        firestoreTestBtn.addEventListener('click', runFirestoreCheck);
      } else {
        firestoreSection.remove();
      }
    } catch (_err) {
      firestoreSection.remove();
    }
  }

  createJobBtn.addEventListener('click', handleCreateJob);
  copyCrewBtn.addEventListener('click', () => copyText(currentCrewLink, copyCrewStatus));
  copySupervisorBtn.addEventListener('click', () =>
    copyText(currentSupervisorLink, copySupervisorStatus)
  );

  initOptionalFirestoreCard();
})();
