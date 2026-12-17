/**
 * WatchTogether Live — Content Script
 * Detects YouTube/HTML5 <video> elements, synchronizes play/pause/seek events
 * with a 350ms isRemoteAction lock, and injects the #wt-live-captions overlay.
 */
(() => {
  if (window.__wtContentScriptLoaded) {
    return;
  }
  window.__wtContentScriptLoaded = true;

  const REMOTE_LOCK_MS = 350;
  const CAPTION_BOX_ID = 'wt-live-captions';
  const CAPTION_STYLE_ID = 'wt-live-captions-style';

  let activeVideo = null;
  let isRemoteAction = false;
  let remoteLockTimer = null;
  let scanTimer = null;
  let repositionRaf = null;
  let captionMode = 'container'; // 'container' | 'viewport'

  const boundHandlers = {
    play: null,
    pause: null,
    seeked: null,
  };

  function engageRemoteLock(durationMs = REMOTE_LOCK_MS) {
    isRemoteAction = true;
    if (remoteLockTimer) {
      clearTimeout(remoteLockTimer);
    }
    remoteLockTimer = setTimeout(() => {
      isRemoteAction = false;
      remoteLockTimer = null;
    }, durationMs);
  }

  function safeSendMessage(payload) {
    try {
      const maybePromise = chrome.runtime.sendMessage(payload);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {
          // Side panel may be closed or extension reloaded; ignore safely.
        });
      }
    } catch (_err) {
      // Ignore invalidated extension context after reload.
    }
  }

  function findTargetVideo() {
    const ytMain = document.querySelector('#movie_player video.html5-main-stream, video.html5-main-stream');
    if (ytMain && (ytMain.currentSrc || ytMain.src || ytMain.readyState > 0)) {
      return ytMain;
    }

    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) {
      return null;
    }

    let bestVideo = null;
    let bestArea = 0;

    for (const video of videos) {
      const rect = video.getBoundingClientRect();
      const area = rect.width * rect.height;
      const isVisible = rect.width >= 100 && rect.height >= 60;
      const hasSource = Boolean(video.currentSrc || video.src || video.readyState > 0);

      if (isVisible && hasSource && area > bestArea) {
        bestArea = area;
        bestVideo = video;
      }
    }

    if (bestVideo) {
      return bestVideo;
    }

    // Fallback to any video that has a media source or is visible, then first video.
    return (
      videos.find((v) => Boolean(v.currentSrc || v.src || v.readyState > 0)) ||
      videos.find((v) => {
        const r = v.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) ||
      videos[0]
    );
  }

  function ensureCaptionStyles() {
    if (document.getElementById(CAPTION_STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = CAPTION_STYLE_ID;
    style.textContent = `
      #${CAPTION_BOX_ID} {
        position: absolute;
        left: 50%;
        bottom: clamp(44px, 8%, 72px);
        transform: translateX(-50%);
        z-index: 2147483647;
        max-width: min(84%, 780px);
        width: fit-content;
        padding: 8px 16px;
        border-radius: 10px;
        background: rgba(11, 14, 22, 0.82);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.48);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: clamp(14px, 1.8vw, 21px);
        font-weight: 500;
        line-height: 1.42;
        letter-spacing: 0.01em;
        text-align: center;
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
        pointer-events: none;
        user-select: none;
        transition: opacity 0.18s ease, visibility 0.18s ease;
        box-sizing: border-box;
      }

      #${CAPTION_BOX_ID}.wt-captions-viewport {
        position: fixed;
        bottom: auto;
      }

      #${CAPTION_BOX_ID}.wt-captions-hidden {
        opacity: 0;
        visibility: hidden;
      }

      #${CAPTION_BOX_ID} .wt-captions-speaker {
        display: inline-block;
        margin-right: 8px;
        color: #818cf8;
        font-weight: 600;
      }

      #${CAPTION_BOX_ID} .wt-captions-text {
        white-space: pre-wrap;
        word-break: break-word;
      }
    `;

    (document.head || document.documentElement).appendChild(style);
  }

  function findPlayerContainer(video) {
    if (!video) {
      return null;
    }

    const knownContainer = video.closest(
      '#movie_player, .html5-video-player, .video-js, .plyr, [data-player], .shaka-video-container'
    );
    if (knownContainer) {
      return knownContainer;
    }

    const parent = video.parentElement;
    if (parent && parent !== document.body && parent !== document.documentElement) {
      const computed = window.getComputedStyle(parent);
      if (computed.position === 'static') {
        parent.style.position = 'relative';
      }
      return parent;
    }

    return null;
  }

  function updateViewportCaptionPosition() {
    const box = document.getElementById(CAPTION_BOX_ID);
    if (!box || captionMode !== 'viewport' || !activeVideo || !document.contains(activeVideo)) {
      return;
    }

    const rect = activeVideo.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }

    const centerX = rect.left + rect.width / 2;
    const bottomOffset = Math.max(16, window.innerHeight - rect.bottom + Math.min(56, rect.height * 0.1));
    box.style.left = `${centerX}px`;
    box.style.bottom = `${bottomOffset}px`;
    box.style.maxWidth = `${Math.max(200, Math.min(rect.width * 0.86, 780))}px`;
  }

  function scheduleViewportReposition() {
    if (captionMode !== 'viewport') {
      return;
    }
    if (repositionRaf) {
      cancelAnimationFrame(repositionRaf);
    }
    repositionRaf = requestAnimationFrame(() => {
      repositionRaf = null;
      updateViewportCaptionPosition();
    });
  }

  function getCaptionMountRoot(video) {
    const fullscreenRoot = document.fullscreenElement;

    if (video) {
      const container = findPlayerContainer(video);
      // Prefer the player container, but only while it is actually rendered —
      // when fullscreen is active, ancestors outside the fullscreen element
      // are not displayed.
      if (container && (!fullscreenRoot || fullscreenRoot.contains(container))) {
        return { mode: 'container', node: container };
      }
    }

    // Fall back to the fullscreen element itself (or the body), so captions
    // stay visible in fullscreen.
    return { mode: 'viewport', node: fullscreenRoot || document.body };
  }

  function ensureCaptionBox(video) {
    if (!video) {
      return null;
    }

    ensureCaptionStyles();

    let box = document.getElementById(CAPTION_BOX_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = CAPTION_BOX_ID;
      box.className = 'wt-captions-hidden';
      box.setAttribute('role', 'region');
      box.setAttribute('aria-live', 'polite');
      box.setAttribute('aria-label', 'WatchTogether Live Captions');

      const speakerSpan = document.createElement('span');
      speakerSpan.className = 'wt-captions-speaker';
      speakerSpan.hidden = true;

      const textSpan = document.createElement('span');
      textSpan.className = 'wt-captions-text';

      box.appendChild(speakerSpan);
      box.appendChild(textSpan);
    }

    const mount = getCaptionMountRoot(video);
    if (mount.node) {
      if (mount.mode === 'container') {
        captionMode = 'container';
        box.classList.remove('wt-captions-viewport');
        box.style.left = '';
        box.style.bottom = '';
        box.style.maxWidth = '';
        if (box.parentElement !== mount.node) {
          mount.node.appendChild(box);
        }
      } else {
        captionMode = 'viewport';
        box.classList.add('wt-captions-viewport');
        if (box.parentElement !== mount.node) {
          mount.node.appendChild(box);
        }
        updateViewportCaptionPosition();
      }
    }

    return box;
  }

  function setCaptionText(text, speaker = '') {
    if (!activeVideo) {
      attachToBestVideo();
    }
    const box = ensureCaptionBox(activeVideo);
    if (!box) {
      return;
    }

    const speakerSpan = box.querySelector('.wt-captions-speaker');
    const textSpan = box.querySelector('.wt-captions-text');
    const trimmed = typeof text === 'string' ? text.trim() : '';

    if (!trimmed) {
      if (speakerSpan) {
        speakerSpan.textContent = '';
        speakerSpan.hidden = true;
      }
      if (textSpan) {
        textSpan.textContent = '';
      }
      box.classList.add('wt-captions-hidden');
      return;
    }

    if (speakerSpan) {
      const trimmedSpeaker = typeof speaker === 'string' ? speaker.trim() : '';
      speakerSpan.textContent = trimmedSpeaker ? `${trimmedSpeaker}:` : '';
      speakerSpan.hidden = !trimmedSpeaker;
    }
    if (textSpan) {
      textSpan.textContent = trimmed;
    }
    box.classList.remove('wt-captions-hidden');
    scheduleViewportReposition();
  }

  function buildVideoPayload(action, video) {
    return {
      type: 'VIDEO_EVENT',
      action,
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: Boolean(video.paused),
      playbackRate: Number.isFinite(video.playbackRate) ? video.playbackRate : 1,
      url: window.location.href,
      title: document.title,
      timestamp: Date.now(),
    };
  }

  function detachVideoListeners() {
    if (!activeVideo) {
      return;
    }
    if (boundHandlers.play) {
      activeVideo.removeEventListener('play', boundHandlers.play);
    }
    if (boundHandlers.pause) {
      activeVideo.removeEventListener('pause', boundHandlers.pause);
    }
    if (boundHandlers.seeked) {
      activeVideo.removeEventListener('seeked', boundHandlers.seeked);
    }
    boundHandlers.play = null;
    boundHandlers.pause = null;
    boundHandlers.seeked = null;
  }

  function attachVideoListeners(video) {
    detachVideoListeners();
    activeVideo = video;

    if (!video) {
      return;
    }

    boundHandlers.play = () => {
      if (isRemoteAction) {
        return;
      }
      safeSendMessage(buildVideoPayload('play', video));
    };

    boundHandlers.pause = () => {
      if (isRemoteAction) {
        return;
      }
      safeSendMessage(buildVideoPayload('pause', video));
    };

    boundHandlers.seeked = () => {
      if (isRemoteAction) {
        return;
      }
      safeSendMessage(buildVideoPayload('seek', video));
    };

    video.addEventListener('play', boundHandlers.play);
    video.addEventListener('pause', boundHandlers.pause);
    video.addEventListener('seeked', boundHandlers.seeked);

    ensureCaptionBox(video);
  }

  function attachToBestVideo() {
    const candidate = findTargetVideo();
    if (!candidate) {
      if (activeVideo && !document.contains(activeVideo)) {
        detachVideoListeners();
        activeVideo = null;
      }
      return null;
    }

    if (candidate !== activeVideo || !document.contains(activeVideo)) {
      attachVideoListeners(candidate);
    } else {
      ensureCaptionBox(activeVideo);
    }

    return activeVideo;
  }

  function scheduleVideoScan() {
    if (scanTimer) {
      return;
    }
    scanTimer = setTimeout(() => {
      scanTimer = null;
      attachToBestVideo();
    }, 250);
  }

  async function applyRemoteCommand(message) {
    const video = attachToBestVideo();
    if (!video) {
      return { ok: false, error: 'NO_VIDEO', message: 'No video element found on active page.' };
    }

    const { action, currentTime, paused } = message;
    engageRemoteLock(REMOTE_LOCK_MS);

    try {
      if (action === 'play') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(video.currentTime - currentTime) > 0.5) {
            video.currentTime = currentTime;
          }
        }
        if (video.paused) {
          await video.play();
        }
      } else if (action === 'pause') {
        if (!video.paused) {
          video.pause();
        }
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(video.currentTime - currentTime) > 0.5) {
            video.currentTime = currentTime;
          }
        }
      } else if (action === 'seek') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(video.currentTime - currentTime) > 0.3) {
            video.currentTime = currentTime;
          }
        }
        if (typeof paused === 'boolean') {
          if (paused && !video.paused) {
            video.pause();
          } else if (!paused && video.paused) {
            await video.play();
          }
        }
      } else if (action === 'sync') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(video.currentTime - currentTime) > 0.5) {
            video.currentTime = currentTime;
          }
        }
        if (typeof paused === 'boolean') {
          if (paused && !video.paused) {
            video.pause();
          } else if (!paused && video.paused) {
            await video.play();
          }
        }
      }

      // Refresh the 350ms lock after playback/seek operations dispatch.
      engageRemoteLock(REMOTE_LOCK_MS);
      return { ok: true };
    } catch (error) {
      engageRemoteLock(REMOTE_LOCK_MS);
      const isAutoplayBlocked = error && error.name === 'NotAllowedError';
      return {
        ok: false,
        error: isAutoplayBlocked ? 'AUTOPLAY_BLOCKED' : 'PLAYBACK_ERROR',
        message: error ? error.message : 'Failed to apply remote video command.',
      };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'GET_VIDEO_STATE') {
      const video = attachToBestVideo();
      if (!video) {
        sendResponse({
          ok: true,
          hasVideo: false,
          url: window.location.href,
          title: document.title,
        });
        return false;
      }

      sendResponse({
        ok: true,
        hasVideo: true,
        currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        paused: Boolean(video.paused),
        playbackRate: Number.isFinite(video.playbackRate) ? video.playbackRate : 1,
        url: window.location.href,
        title: document.title,
      });
      return false;
    }

    if (message.type === 'REMOTE_VIDEO_COMMAND') {
      applyRemoteCommand(message).then((result) => {
        sendResponse(result);
      });
      return true;
    }

    if (message.type === 'SET_CAPTION' || message.type === 'RENDER_CAPTION') {
      setCaptionText(message.text || '', message.speaker || '');
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CLEAR_CAPTION') {
      setCaptionText('', '');
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // Initial detection and reactive observers for YouTube SPA / dynamic HTML5 players.
  attachToBestVideo();

  const observer = new MutationObserver(() => {
    scheduleVideoScan();
  });

  const observerRoot = document.body || document.documentElement;
  if (observerRoot) {
    observer.observe(observerRoot, {
      childList: true,
      subtree: true,
    });
  }

  window.addEventListener('yt-navigate-finish', scheduleVideoScan);
  window.addEventListener('popstate', scheduleVideoScan);
  window.addEventListener('hashchange', scheduleVideoScan);
  window.addEventListener('resize', scheduleViewportReposition, { passive: true });
  window.addEventListener('scroll', scheduleViewportReposition, { passive: true });
  document.addEventListener('fullscreenchange', () => {
    if (activeVideo) {
      ensureCaptionBox(activeVideo);
      scheduleViewportReposition();
    }
  });
})();
