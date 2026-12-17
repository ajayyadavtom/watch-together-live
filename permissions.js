/**
 * WatchTogether Live — Media Permissions Page
 * Requests Chrome microphone and camera permissions cleanly for the extension origin
 * and releases hardware tracks immediately after permission is granted.
 */
(() => {
  const micBadgeEl = document.getElementById('mic-perm-badge');
  const camBadgeEl = document.getElementById('cam-perm-badge');
  const feedbackEl = document.getElementById('perm-feedback');
  const grantBothBtn = document.getElementById('grant-both-btn');
  const grantMicBtn = document.getElementById('grant-mic-btn');
  const closeTabBtn = document.getElementById('close-tab-btn');

  let isRequesting = false;

  async function queryPermissionState(name) {
    if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
      return 'unknown';
    }
    try {
      const status = await navigator.permissions.query({ name });
      return status.state;
    } catch (_err) {
      return 'unknown';
    }
  }

  function applyBadge(el, state) {
    el.className = 'perm-badge';
    if (state === 'granted') {
      el.classList.add('perm-granted');
      el.textContent = 'Allowed';
    } else if (state === 'denied') {
      el.classList.add('perm-denied');
      el.textContent = 'Blocked';
    } else if (state === 'prompt') {
      el.classList.add('perm-prompt');
      el.textContent = 'Prompt needed';
    } else {
      el.classList.add('perm-prompt');
      el.textContent = 'Unknown';
    }
  }

  function showFeedback(message, tone = 'info') {
    feedbackEl.textContent = message;
    feedbackEl.className = `perm-feedback perm-feedback-${tone}`;
  }

  function notifyExtension(micState, camState) {
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'MEDIA_PERMISSIONS_UPDATED',
        mic: micState,
        cam: camState,
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Side panel may not be open right now.
        });
      }
    } catch (_err) {
      // Ignore if runtime is unavailable.
    }
  }

  async function refreshPermissionStates() {
    const [micState, camState] = await Promise.all([
      queryPermissionState('microphone'),
      queryPermissionState('camera'),
    ]);
    applyBadge(micBadgeEl, micState);
    applyBadge(camBadgeEl, camState);
    notifyExtension(micState, camState);
    return { micState, camState };
  }

  async function watchPermissionChanges() {
    if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
      return;
    }
    for (const name of ['microphone', 'camera']) {
      try {
        const status = await navigator.permissions.query({ name });
        status.addEventListener('change', () => {
          refreshPermissionStates();
        });
      } catch (_err) {
        // Ignore unsupported permission descriptors.
      }
    }
  }

  function stopMediaTracks(stream) {
    if (!stream) {
      return;
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch (_err) {
        // Ignore stop errors.
      }
    }
  }

  function setButtonsBusy(busy) {
    grantBothBtn.disabled = busy;
    grantMicBtn.disabled = busy;
  }

  async function requestPermissions({ includeVideo }) {
    if (isRequesting) {
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showFeedback('Your browser does not support navigator.mediaDevices.getUserMedia.', 'error');
      return;
    }

    isRequesting = true;
    setButtonsBusy(true);
    showFeedback(
      includeVideo
        ? 'Requesting microphone and camera access from Chrome...'
        : 'Requesting microphone access from Chrome...',
      'info'
    );

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: includeVideo,
      });
      stopMediaTracks(stream);
      stream = null;

      await refreshPermissionStates();
      showFeedback(
        includeVideo
          ? 'Microphone and camera access granted! Return to the WatchTogether side panel and click Start Call.'
          : 'Microphone access granted! Return to the WatchTogether side panel to start a voice call.',
        'success'
      );
    } catch (err) {
      const errorName = err && err.name ? err.name : '';

      // If no camera is attached or video constraints failed, fall back to audio-only.
      if (includeVideo && (errorName === 'NotFoundError' || errorName === 'OverconstrainedError')) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          stopMediaTracks(stream);
          stream = null;
          await refreshPermissionStates();
          showFeedback(
            'No camera was detected, so microphone-only access was granted for voice calls.',
            'success'
          );
          return;
        } catch (audioErr) {
          await refreshPermissionStates();
          const audioErrName = audioErr && audioErr.name ? audioErr.name : '';
          if (audioErrName === 'NotFoundError') {
            showFeedback('No microphone or camera device was found on this computer.', 'error');
          } else {
            showFeedback(
              `Permission request failed: ${audioErr && audioErr.message ? audioErr.message : audioErrName}`,
              'error'
            );
          }
          return;
        }
      }

      const { micState, camState } = await refreshPermissionStates();
      if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
        if (micState === 'denied' || camState === 'denied') {
          showFeedback(
            'Permission is currently blocked. Open Chrome site settings from the address bar icon, set Microphone/Camera to Allow, then try again.',
            'error'
          );
        } else {
          showFeedback(
            'Permission prompt was dismissed. Click "Allow Microphone & Camera" when you are ready.',
            'info'
          );
        }
      } else if (errorName === 'NotReadableError' || errorName === 'AbortError') {
        showFeedback(
          'Your microphone or camera appears to be in use by another application. Close it and retry.',
          'error'
        );
      } else if (errorName === 'NotFoundError') {
        showFeedback('No microphone device was found on this computer.', 'error');
      } else {
        showFeedback(
          `Could not request media access: ${err && err.message ? err.message : errorName || 'Unknown error'}`,
          'error'
        );
      }
    } finally {
      stopMediaTracks(stream);
      isRequesting = false;
      setButtonsBusy(false);
    }
  }

  async function closePermissionsTab() {
    try {
      if (chrome.tabs && chrome.tabs.getCurrent && chrome.tabs.remove) {
        const tab = await chrome.tabs.getCurrent();
        if (tab && typeof tab.id === 'number') {
          await chrome.tabs.remove(tab.id);
          return;
        }
      }
    } catch (_err) {
      // Fallback to window.close().
    }
    window.close();
  }

  grantBothBtn.addEventListener('click', () => requestPermissions({ includeVideo: true }));
  grantMicBtn.addEventListener('click', () => requestPermissions({ includeVideo: false }));
  closeTabBtn.addEventListener('click', closePermissionsTab);

  async function init() {
    watchPermissionChanges();
    const { micState, camState } = await refreshPermissionStates();

    if (micState === 'granted' && camState === 'granted') {
      showFeedback(
        'Microphone and camera permissions are already allowed for WatchTogether Live. You can close this tab and start your call.',
        'success'
      );
      return;
    }

    if (micState === 'denied' || camState === 'denied') {
      showFeedback(
        'Microphone or camera permission is blocked in Chrome. Use the address bar icon to reset permissions to Allow, then retry.',
        'error'
      );
      return;
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('auto') === '1') {
      if (document.visibilityState === 'hidden') {
        const onVisible = () => {
          if (document.visibilityState === 'visible') {
            document.removeEventListener('visibilitychange', onVisible);
            requestPermissions({ includeVideo: true });
          }
        };
        document.addEventListener('visibilitychange', onVisible);
      } else {
        requestPermissions({ includeVideo: true });
      }
    }
  }

  init();
})();
