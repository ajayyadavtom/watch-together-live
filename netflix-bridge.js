/**
 * WatchTogether Live — Netflix Main-World Bridge
 * Runs in world: "MAIN" on https://www.netflix.com/* to read and control playback
 * via Netflix's internal Cadmium videoPlayer API without mutating <video>.currentTime.
 */
(() => {
  if (window.__wtNetflixBridgeLoaded) {
    return;
  }
  window.__wtNetflixBridgeLoaded = true;

  const CONTENT_SOURCE = 'wt-content-netflix';
  const BRIDGE_SOURCE = 'wt-netflix-bridge';
  const DRAWER_HOST_ID = 'wt-drawer-host';
  const DRAWER_IFRAME_ID = 'wt-drawer-iframe';
  const DRIFT_TOLERANCE_SEC = 0.6;
  const HOST_INTERACTION_GRACE_MS = 250;

  let isDrawerTypingGuardActive = false;
  let lastHostPointerDownAt = 0;

  function isDrawerDomNode(node) {
    if (!node || typeof node !== 'object') {
      return false;
    }
    if (node.id === DRAWER_HOST_ID || node.id === DRAWER_IFRAME_ID) {
      return true;
    }
    if (typeof node.closest === 'function') {
      try {
        return Boolean(node.closest(`#${DRAWER_HOST_ID}`));
      } catch (_err) {
        return false;
      }
    }
    return false;
  }

  function installFocusStealBlocker(Proto) {
    if (!Proto || typeof Proto.focus !== 'function' || Proto.focus.__wtGuarded) {
      return;
    }
    const nativeFocus = Proto.focus;
    const guardedFocus = function wtGuardedFocus() {
      if (
        isDrawerTypingGuardActive &&
        Date.now() - lastHostPointerDownAt > HOST_INTERACTION_GRACE_MS &&
        !isDrawerDomNode(this)
      ) {
        return;
      }
      return nativeFocus.apply(this, arguments);
    };
    guardedFocus.__wtGuarded = true;
    try {
      Proto.focus = guardedFocus;
    } catch (_err) {
      // Ignore frozen prototypes if any.
    }
  }

  installFocusStealBlocker(typeof HTMLElement !== 'undefined' ? HTMLElement.prototype : null);
  installFocusStealBlocker(typeof SVGElement !== 'undefined' ? SVGElement.prototype : null);

  function isAltWToggleShortcut(event) {
    return Boolean(
      event &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.code === 'KeyW' || String(event.key || '').toLowerCase() === 'w')
    );
  }

  function isEventInsideDrawerHost(event) {
    if (!event) {
      return false;
    }
    if (typeof event.composedPath === 'function') {
      const path = event.composedPath();
      for (const node of path) {
        if (node && node.id === DRAWER_HOST_ID) {
          return true;
        }
      }
    }
    const target = event.target;
    if (target && typeof target.closest === 'function') {
      return Boolean(target.closest(`#${DRAWER_HOST_ID}`));
    }
    return false;
  }

  function notifyHostFocusStolen() {
    try {
      window.postMessage(
        {
          source: BRIDGE_SOURCE,
          type: 'NETFLIX_FOCUS_STOLEN',
        },
        window.location.origin
      );
    } catch (_err) {
      // Ignore postMessage failures during navigation.
    }
  }

  function reclaimStolenFocusIfTyping() {
    if (!isDrawerTypingGuardActive || Date.now() - lastHostPointerDownAt <= HOST_INTERACTION_GRACE_MS) {
      return;
    }
    const activeEl = document.activeElement;
    if (
      activeEl &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      !isEventInsideDrawerHost({ target: activeEl })
    ) {
      try {
        if (typeof activeEl.blur === 'function') {
          activeEl.blur();
        }
      } catch (_err) {
        // Ignore blur errors.
      }
      notifyHostFocusStolen();
    }
  }

  function handleTypingPointerDown(event) {
    if (!isEventInsideDrawerHost(event)) {
      lastHostPointerDownAt = Date.now();
      isDrawerTypingGuardActive = false;
    }
  }

  function handleTypingKeyGuard(event) {
    if (!isDrawerTypingGuardActive || isAltWToggleShortcut(event)) {
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
  }

  function handleTypingFocusIn(event) {
    if (!isDrawerTypingGuardActive || isEventInsideDrawerHost(event)) {
      return;
    }
    if (Date.now() - lastHostPointerDownAt <= HOST_INTERACTION_GRACE_MS) {
      isDrawerTypingGuardActive = false;
      return;
    }
    event.stopImmediatePropagation();
    try {
      if (event.target && typeof event.target.blur === 'function') {
        event.target.blur();
      }
    } catch (_err) {
      // Ignore blur errors.
    }
    notifyHostFocusStolen();
  }

  window.addEventListener('pointerdown', handleTypingPointerDown, true);
  window.addEventListener('mousedown', handleTypingPointerDown, true);
  window.addEventListener('keydown', handleTypingKeyGuard, true);
  window.addEventListener('keyup', handleTypingKeyGuard, true);
  window.addEventListener('keypress', handleTypingKeyGuard, true);
  window.addEventListener('focusin', handleTypingFocusIn, true);

  function getNetflixPlayerInfo() {
    try {
      const videoPlayer = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      if (!videoPlayer || typeof videoPlayer.getAllPlayerSessionIds !== 'function') {
        return null;
      }
      const sessionIds = videoPlayer.getAllPlayerSessionIds();
      if (!Array.isArray(sessionIds) || sessionIds.length === 0) {
        return null;
      }

      // Prefer the active watch session over billboard/preview sessions.
      const watchId = sessionIds.find((id) => String(id).startsWith('watch-'));
      const candidateIds = watchId ? [watchId, ...sessionIds.filter((id) => id !== watchId)] : sessionIds;

      for (const sessionId of candidateIds) {
        const player = videoPlayer.getVideoPlayerBySessionId(sessionId);
        if (!player) {
          continue;
        }
        const isWatchSession = String(sessionId).startsWith('watch-');
        const durationMs = typeof player.getDuration === 'function' ? player.getDuration() : 0;
        const durationSec = Number.isFinite(durationMs) ? durationMs / 1000 : 0;
        if (isWatchSession || durationSec > 5) {
          return { sessionId, player, durationSec };
        }
      }
    } catch (_err) {
      // Netflix API may not be ready outside active watch pages.
    }
    return null;
  }

  function readNetflixState() {
    const info = getNetflixPlayerInfo();
    if (!info) {
      return { ok: true, hasVideo: false };
    }
    const { player, durationSec } = info;
    const rawTimeMs = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
    const currentTime = Number.isFinite(rawTimeMs) ? rawTimeMs / 1000 : 0;
    const videoEl = document.querySelector('video');
    const paused = typeof player.isPaused === 'function' ? Boolean(player.isPaused()) : Boolean(videoEl?.paused);
    const rawRate = typeof player.getPlaybackRate === 'function' ? player.getPlaybackRate() : videoEl?.playbackRate;
    const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;

    return {
      ok: true,
      hasVideo: true,
      isNetflix: true,
      mediaType: 'video',
      currentTime,
      duration: durationSec,
      paused,
      playbackRate,
    };
  }

  function applyNetflixCommand(data) {
    const info = getNetflixPlayerInfo();
    if (!info) {
      return { ok: false, error: 'NO_VIDEO', message: 'No active Netflix video session found.' };
    }

    const { player } = info;
    const { action, currentTime, paused, playbackRate } = data;
    const videoEl = document.querySelector('video');
    const currentMs = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
    const currentSec = Number.isFinite(currentMs) ? currentMs / 1000 : 0;
    const currentlyPaused =
      typeof player.isPaused === 'function' ? Boolean(player.isPaused()) : Boolean(videoEl?.paused);

    try {
      if (typeof playbackRate === 'number' && Number.isFinite(playbackRate) && playbackRate > 0 && playbackRate <= 16) {
        const currentRate =
          typeof player.getPlaybackRate === 'function' ? player.getPlaybackRate() : videoEl?.playbackRate || 1;
        if (Math.abs(currentRate - playbackRate) > 0.01 && typeof player.setPlaybackRate === 'function') {
          player.setPlaybackRate(playbackRate);
        }
      }

      if (action === 'play') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime) && Math.abs(currentSec - currentTime) > DRIFT_TOLERANCE_SEC) {
          if (typeof player.seek === 'function') {
            player.seek(Math.max(0, Math.round(currentTime * 1000)));
          }
        }
        if (currentlyPaused && typeof player.play === 'function') {
          player.play();
        }
      } else if (action === 'pause') {
        if (!currentlyPaused && typeof player.pause === 'function') {
          player.pause();
        }
        if (typeof currentTime === 'number' && Number.isFinite(currentTime) && Math.abs(currentSec - currentTime) > DRIFT_TOLERANCE_SEC) {
          if (typeof player.seek === 'function') {
            player.seek(Math.max(0, Math.round(currentTime * 1000)));
          }
        }
      } else if (action === 'seek' || action === 'sync') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime) && Math.abs(currentSec - currentTime) > DRIFT_TOLERANCE_SEC) {
          if (typeof player.seek === 'function') {
            player.seek(Math.max(0, Math.round(currentTime * 1000)));
          }
        }
        if (typeof paused === 'boolean') {
          if (paused && !currentlyPaused && typeof player.pause === 'function') {
            player.pause();
          } else if (!paused && currentlyPaused && typeof player.play === 'function') {
            player.play();
          }
        }
      } else if (action === 'ratechange') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime) && Math.abs(currentSec - currentTime) > DRIFT_TOLERANCE_SEC) {
          if (typeof player.seek === 'function') {
            player.seek(Math.max(0, Math.round(currentTime * 1000)));
          }
        }
      }

      if (isDrawerTypingGuardActive) {
        setTimeout(reclaimStolenFocusIfTyping, 0);
      }

      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: 'PLAYBACK_ERROR',
        message: error && error.message ? error.message : 'Netflix playback command failed.',
      };
    }
  }

  function replyToContent(requestId, type, payload) {
    window.postMessage(
      {
        source: BRIDGE_SOURCE,
        type,
        requestId,
        payload,
      },
      window.location.origin
    );
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== CONTENT_SOURCE) {
      return;
    }

    if (data.type === 'NETFLIX_TYPING_GUARD') {
      isDrawerTypingGuardActive = Boolean(data.active);
      return;
    }

    if (data.type === 'NETFLIX_GET_STATE' && data.requestId) {
      replyToContent(data.requestId, 'NETFLIX_STATE_RESULT', readNetflixState());
      return;
    }

    if (data.type === 'NETFLIX_COMMAND' && data.requestId) {
      replyToContent(data.requestId, 'NETFLIX_COMMAND_RESULT', applyNetflixCommand(data));
    }
  });
})();
