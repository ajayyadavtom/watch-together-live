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
  const REACTION_OVERLAY_ID = 'wt-reaction-overlay';
  const REACTION_STYLE_ID = 'wt-reaction-style';

  let activeVideo = null;
  let isRemoteAction = false;
  let remoteLockTimer = null;
  let scanTimer = null;
  let repositionRaf = null;
  let captionMode = 'container'; // 'container' | 'viewport'
  let reactionOverlay = null;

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

  function reportVideoUrlChange() {
    safeSendMessage({
      type: 'VIDEO_URL_CHANGED',
      url: window.location.href,
      title: document.title || window.location.hostname,
    });
  }

  function ensureReactionStyles() {
    if (document.getElementById(REACTION_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = REACTION_STYLE_ID;
    style.textContent = `
      #${REACTION_OVERLAY_ID} {
        position: absolute;
        inset: 0;
        z-index: 2147483647;
        overflow: hidden;
        pointer-events: none;
        contain: layout style;
      }
      #${REACTION_OVERLAY_ID} .wt-floating-reaction {
        position: absolute;
        right: var(--wt-right);
        bottom: var(--wt-bottom);
        font-size: var(--wt-size);
        line-height: 1;
        opacity: 0;
        filter: drop-shadow(0 2px 5px rgba(0, 0, 0, .5));
        animation: wt-reaction-float 2.2s cubic-bezier(.2, .65, .35, 1) forwards;
        animation-delay: var(--wt-delay);
        will-change: transform, opacity;
      }
      @keyframes wt-reaction-float {
        0% { opacity: 0; transform: translate3d(0, 24px, 0) scale(.22) rotate(-8deg); }
        12% { opacity: 1; transform: translate3d(0, 0, 0) scale(1.28) rotate(5deg); }
        22% { opacity: 1; transform: translate3d(0, -9px, 0) scale(1) rotate(0); }
        100% { opacity: 0; transform: translate3d(var(--wt-drift), -190px, 0) scale(.82) rotate(8deg); }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function positionReactionOverlay() {
    const fullscreen = document.fullscreenElement;
    const target = fullscreen || (activeVideo && activeVideo.parentElement) || document.body;
    if (!target) return null;
    ensureReactionStyles();
    if (!reactionOverlay) {
      reactionOverlay = document.createElement('div');
      reactionOverlay.id = REACTION_OVERLAY_ID;
      reactionOverlay.setAttribute('aria-hidden', 'true');
    }
    if (reactionOverlay.parentElement !== target) target.appendChild(reactionOverlay);
    if (target === document.body) {
      reactionOverlay.style.position = 'fixed';
      reactionOverlay.style.inset = '0';
    } else {
      const computed = window.getComputedStyle(target);
      if (computed.position === 'static') target.style.position = 'relative';
      reactionOverlay.style.position = 'absolute';
      reactionOverlay.style.inset = '0';
    }
    return reactionOverlay;
  }

  function showEmojiReaction(emoji) {
    const allowed = ['❤️', '😂', '😭', '🔥', '😱', '🥰', '👏', '🍿'];
    if (!allowed.includes(emoji)) return;
    const overlay = positionReactionOverlay();
    if (!overlay) return;
    const burstSize = 3 + Math.floor(Math.random() * 3);
    for (let index = 0; index < burstSize; index += 1) {
      const particle = document.createElement('span');
      particle.className = 'wt-floating-reaction';
      particle.textContent = emoji;
      particle.style.setProperty('--wt-right', `${3 + Math.random() * 22}%`);
      particle.style.setProperty('--wt-bottom', `${4 + Math.random() * 13}%`);
      particle.style.setProperty('--wt-size', `${25 + Math.random() * 19}px`);
      particle.style.setProperty('--wt-drift', `${-42 + Math.random() * 84}px`);
      particle.style.setProperty('--wt-delay', `${Math.random() * 180}ms`);
      overlay.appendChild(particle);
      particle.addEventListener('animationend', () => particle.remove(), { once: true });
      setTimeout(() => particle.remove(), 2500);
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

    const container = findPlayerContainer(video);
    if (container) {
      captionMode = 'container';
      box.classList.remove('wt-captions-viewport');
      box.style.left = '';
      box.style.bottom = '';
      box.style.maxWidth = '';
      if (box.parentElement !== container) {
        container.appendChild(box);
      }
    } else if (document.body) {
      captionMode = 'viewport';
      box.classList.add('wt-captions-viewport');
      if (box.parentElement !== document.body) {
        document.body.appendChild(box);
      }
      updateViewportCaptionPosition();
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

    if (message.type === 'SET_CAPTION') {
      setCaptionText(message.text || '', message.speaker || '');
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CLEAR_CAPTION') {
      setCaptionText('', '');
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SHOW_EMOJI_REACTION') {
      showEmojiReaction(message.emoji);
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

  window.addEventListener('yt-navigate-finish', () => {
    scheduleVideoScan();
    setTimeout(reportVideoUrlChange, 0);
  });
  window.addEventListener('popstate', () => {
    scheduleVideoScan();
    setTimeout(reportVideoUrlChange, 0);
  });
  window.addEventListener('hashchange', () => {
    scheduleVideoScan();
    setTimeout(reportVideoUrlChange, 0);
  });
  window.addEventListener('resize', scheduleViewportReposition, { passive: true });
  window.addEventListener('scroll', scheduleViewportReposition, { passive: true });
  document.addEventListener('fullscreenchange', () => {
    if (activeVideo) {
      ensureCaptionBox(activeVideo);
      scheduleViewportReposition();
    }
    if (reactionOverlay) positionReactionOverlay();
  });
})();
