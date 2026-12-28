'use strict';

(function initTopsideCameraModule(root) {
  const MAX_LONG_SIDE_PX = 1600;
  const JPEG_QUALITY = 0.85;

  function createCameraController(options = {}) {
    const cameraSection = options.cameraSection || document.getElementById('camera-section');
    const cameraVideo = options.cameraVideo || document.getElementById('camera-video');
    const cameraStatus = options.cameraStatus || document.getElementById('camera-status');
    const captureBtn = options.captureBtn || document.getElementById('capture-btn');

    const errorSection = options.errorSection || document.getElementById('camera-error');
    const errorTitle = options.errorTitle || document.getElementById('camera-error-title');
    const errorMessage = options.errorMessage || document.getElementById('camera-error-message');
    const retryBtn = options.retryBtn || document.getElementById('retry-btn');

    const previewSection = options.previewSection || document.getElementById('preview-section');
    const previewImage = options.previewImage || document.getElementById('preview-image');
    const metaFileSize = options.metaFileSize || document.getElementById('meta-file-size');
    const metaDimensions = options.metaDimensions || document.getElementById('meta-dimensions');
    const metaOriginalDimensions =
      options.metaOriginalDimensions || document.getElementById('meta-original-dimensions');
    const metaFormat = options.metaFormat || document.getElementById('meta-format');
    const retakeBtn = options.retakeBtn || document.getElementById('retake-btn');
    const captureCanvas = options.captureCanvas || document.getElementById('capture-canvas');

    const onCapture = typeof options.onCapture === 'function' ? options.onCapture : null;
    const onRetake = typeof options.onRetake === 'function' ? options.onRetake : null;

    const { computeTargetDimensions, formatByteSize } = root.TopsideImageUtils;

    let activeStream = null;
    let previewObjectUrl = null;
    let lastBlob = null;

    function stopCamera() {
      if (activeStream) {
        for (const track of activeStream.getTracks()) {
          track.stop();
        }
        activeStream = null;
      }
      if (cameraVideo) {
        cameraVideo.srcObject = null;
      }
      if (captureBtn) {
        captureBtn.disabled = true;
      }
    }

    function revokePreviewUrl() {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
        previewObjectUrl = null;
      }
      if (previewImage) {
        previewImage.removeAttribute('src');
      }
      lastBlob = null;
    }

    function hideAll() {
      stopCamera();
      revokePreviewUrl();
      if (cameraSection) cameraSection.hidden = true;
      if (errorSection) errorSection.hidden = true;
      if (previewSection) previewSection.hidden = true;
    }

    function showCameraError(title, message) {
      stopCamera();
      cameraSection.hidden = true;
      previewSection.hidden = true;
      errorTitle.textContent = title;
      errorMessage.textContent = message;
      errorSection.hidden = false;
    }

    function describeCameraError(err) {
      const name = err && err.name ? err.name : '';

      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return {
          title: 'Camera Permission Denied',
          message:
            'Topside needs live camera access to photograph the gas detector. Allow camera access in your browser settings, then tap Retry Camera.',
        };
      }

      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        return {
          title: 'No Camera Found',
          message:
            'No usable camera was detected on this device. Connect or enable a camera, then tap Retry Camera.',
        };
      }

      if (name === 'NotReadableError' || name === 'TrackStartError') {
        return {
          title: 'Camera Busy',
          message:
            'The camera is currently in use by another app or could not start. Close other camera apps and tap Retry Camera.',
        };
      }

      return {
        title: 'Camera Unavailable',
        message:
          'Could not start the live camera stream. Check device camera permissions and tap Retry Camera.',
      };
    }

    function waitForVideoDimensions(videoEl) {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        return Promise.resolve();
      }

      return new Promise((resolve, reject) => {
        const onReady = () => {
          if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            cleanup();
            resolve();
          }
        };

        const onError = () => {
          cleanup();
          reject(new Error('Video stream failed to load dimensions.'));
        };

        const timeoutId = window.setTimeout(() => {
          cleanup();
          if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            resolve();
          } else {
            reject(new Error('Timed out waiting for camera frame.'));
          }
        }, 5000);

        function cleanup() {
          window.clearTimeout(timeoutId);
          videoEl.removeEventListener('loadedmetadata', onReady);
          videoEl.removeEventListener('loadeddata', onReady);
          videoEl.removeEventListener('error', onError);
        }

        videoEl.addEventListener('loadedmetadata', onReady);
        videoEl.addEventListener('loadeddata', onReady);
        videoEl.addEventListener('error', onError);
      });
    }

    async function requestCameraStream() {
      const rearPreferredConstraints = {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      };

      try {
        return await navigator.mediaDevices.getUserMedia(rearPreferredConstraints);
      } catch (err) {
        if (err && err.name === 'OverconstrainedError') {
          return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        throw err;
      }
    }

    async function startCamera() {
      stopCamera();
      errorSection.hidden = true;
      previewSection.hidden = true;
      cameraSection.hidden = false;
      cameraStatus.textContent = 'Starting camera...';
      cameraStatus.classList.remove('status-ready');

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        showCameraError(
          'Camera Unavailable',
          'Live camera access requires a supported browser on HTTPS or localhost. Open Topside in a supported browser and tap Retry Camera.'
        );
        return;
      }

      try {
        const stream = await requestCameraStream();
        activeStream = stream;
        cameraVideo.srcObject = stream;
        await cameraVideo.play();
        await waitForVideoDimensions(cameraVideo);

        cameraStatus.textContent = 'Live camera ready';
        cameraStatus.classList.add('status-ready');
        captureBtn.disabled = false;
      } catch (err) {
        const detail = describeCameraError(err);
        showCameraError(detail.title, detail.message);
      }
    }

    function canvasToJpegBlob(canvas, quality) {
      return new Promise((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (!blob || blob.size === 0) {
              reject(new Error('Failed to encode captured image.'));
              return;
            }
            resolve(blob);
          },
          'image/jpeg',
          quality
        );
      });
    }

    async function capturePhoto() {
      const sourceWidth = cameraVideo.videoWidth;
      const sourceHeight = cameraVideo.videoHeight;

      if (!sourceWidth || !sourceHeight) {
        showCameraError(
          'Capture Failed',
          'No live camera frame is available yet. Tap Retry Camera and try capturing again.'
        );
        return;
      }

      captureBtn.disabled = true;

      try {
        const target = computeTargetDimensions(sourceWidth, sourceHeight, MAX_LONG_SIDE_PX);
        captureCanvas.width = target.width;
        captureCanvas.height = target.height;

        const ctx = captureCanvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D context is unavailable.');
        }

        ctx.drawImage(cameraVideo, 0, 0, target.width, target.height);
        const blob = await canvasToJpegBlob(captureCanvas, JPEG_QUALITY);

        revokePreviewUrl();
        lastBlob = blob;
        previewObjectUrl = URL.createObjectURL(blob);
        previewImage.src = previewObjectUrl;

        if (metaFileSize) metaFileSize.textContent = formatByteSize(blob.size);
        if (metaDimensions) metaDimensions.textContent = `${target.width} \u00d7 ${target.height} px`;
        if (metaOriginalDimensions) {
          metaOriginalDimensions.textContent = `${sourceWidth} \u00d7 ${sourceHeight} px`;
        }
        if (metaFormat) metaFormat.textContent = blob.type || 'image/jpeg';

        stopCamera();
        cameraSection.hidden = true;
        errorSection.hidden = true;
        previewSection.hidden = false;

        if (onCapture) {
          onCapture(blob);
        }
      } catch (_err) {
        showCameraError(
          'Capture Failed',
          'Could not process the captured photo in the browser. Tap Retry Camera to try again.'
        );
      }
    }

    function retakePhoto() {
      revokePreviewUrl();
      if (onRetake) {
        onRetake();
      }
      startCamera();
    }

    captureBtn.addEventListener('click', capturePhoto);
    retryBtn.addEventListener('click', startCamera);
    retakeBtn.addEventListener('click', retakePhoto);
    window.addEventListener('pagehide', () => {
      stopCamera();
      revokePreviewUrl();
    });

    return {
      startCamera,
      stopCamera,
      hideAll,
      getLastBlob: () => lastBlob,
      clearPreview: revokePreviewUrl,
    };
  }

  root.TopsideCamera = {
    createCameraController,
  };

  function initStandaloneFirestoreCard() {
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

    if (!firestoreSection) return;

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

    fetch('/api/features')
      .then((res) => (res.ok ? res.json() : null))
      .then((features) => {
        if (features && features.firestoreTestEnabled === true) {
          firestoreSection.hidden = false;
          firestoreTestBtn.addEventListener('click', runFirestoreCheck);
        } else {
          firestoreSection.remove();
        }
      })
      .catch(() => {
        firestoreSection.remove();
      });
  }

  if (document.body && document.body.dataset.standaloneCamera === 'true') {
    const controller = createCameraController();
    controller.startCamera();
    initStandaloneFirestoreCard();
  }
})(window);
