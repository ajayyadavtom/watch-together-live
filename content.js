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
  const OVERLAY_STYLE_ID = 'wt-overlay-styles';
  const EMOJI_LAYER_ID = 'wt-emoji-layer';
  const DRAWER_CONTAINER_ID = 'wt-drawer-container';
  const DRAWER_IFRAME_ID = 'wt-drawer-iframe';
  const DRAWER_EDGE_TAB_ID = 'wt-drawer-edge-tab';
  const UNREAD_BADGE_ID = 'wt-unread-badge';
  const SIDEPANEL_URL = chrome.runtime.getURL('sidepanel.html');
  const parsedSidepanelUrl = new URL(SIDEPANEL_URL);
  const EXTENSION_ORIGIN = `${parsedSidepanelUrl.protocol}//${parsedSidepanelUrl.host}`;

  let activeVideo = null;
  let isRemoteAction = false;
  let remoteLockTimer = null;
  let scanTimer = null;
  let repositionRaf = null;
  let captionMode = 'container'; // 'container' | 'viewport'

  let drawerContainer = null;
  let drawerIframe = null;
  let drawerEdgeTab = null;
  let unreadBadgeEl = null;
  let isDrawerCollapsed = true;
  let unreadCount = 0;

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
    const fullscreenRoot = document.fullscreenElement || document.webkitFullscreenElement;

    if (video) {
      const container = findPlayerContainer(video);
      if (container && (!fullscreenRoot || fullscreenRoot.contains(container))) {
        return { mode: 'container', node: container };
      }
    }

    if (fullscreenRoot && fullscreenRoot.tagName !== 'VIDEO') {
      return { mode: 'viewport', node: fullscreenRoot };
    }
    if (fullscreenRoot && fullscreenRoot.parentElement) {
      return { mode: 'viewport', node: fullscreenRoot.parentElement };
    }
    return { mode: 'viewport', node: document.body || document.documentElement };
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
      eventId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

  function emitLocalVideoEvent(payload) {
    if (drawerIframe && drawerIframe.contentWindow) {
      postMessageToIframe({
        source: 'wt-drawer-host',
        ...payload,
      });
    }
    safeSendMessage(payload);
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
      emitLocalVideoEvent(buildVideoPayload('play', video));
    };

    boundHandlers.pause = () => {
      if (isRemoteAction) {
        return;
      }
      emitLocalVideoEvent(buildVideoPayload('pause', video));
    };

    boundHandlers.seeked = () => {
      if (isRemoteAction) {
        return;
      }
      emitLocalVideoEvent(buildVideoPayload('seek', video));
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

  function ensureOverlayStyles() {
    if (document.getElementById(OVERLAY_STYLE_ID)) {
      return;
    }
    const style = document.createElement('style');
    style.id = OVERLAY_STYLE_ID;
    style.textContent = `
      @keyframes wtFloatUp {
        0% {
          opacity: 0;
          transform: translate3d(0, 14px, 0) scale(0.45) rotate(0deg);
        }
        14% {
          opacity: 1;
          transform: translate3d(calc(var(--wt-sway, 14px) * 0.4), -34px, 0) scale(1.24) rotate(calc(var(--wt-rot, 8deg) * -0.5));
        }
        38% {
          opacity: 1;
          transform: translate3d(calc(var(--wt-sway, 14px) * -0.7), -108px, 0) scale(1) rotate(var(--wt-rot, 8deg));
        }
        68% {
          opacity: 0.9;
          transform: translate3d(var(--wt-sway, 14px), -205px, 0) scale(1.06) rotate(calc(var(--wt-rot, 8deg) * -0.6));
        }
        100% {
          opacity: 0;
          transform: translate3d(var(--wt-drift-x, -10px), -310px, 0) scale(0.84) rotate(var(--wt-rot, 8deg));
        }
      }

      #${EMOJI_LAYER_ID} {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483647;
        overflow: hidden;
        user-select: none;
      }

      #${EMOJI_LAYER_ID} .wt-floating-emoji {
        position: fixed;
        pointer-events: none;
        user-select: none;
        line-height: 1;
        font-size: 32px;
        will-change: transform, opacity;
        filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.45));
        animation: wtFloatUp 2.2s cubic-bezier(0.22, 1, 0.36, 1) both;
      }

      #${DRAWER_CONTAINER_ID} {
        position: fixed;
        top: 0;
        right: 0;
        width: 340px;
        max-width: 100vw;
        height: 100vh;
        z-index: 2147483646;
        transform: translateX(0);
        transition: transform 0.25s ease;
        background: #0b0e14;
        border-left: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: -8px 0 28px rgba(0, 0, 0, 0.5);
        box-sizing: border-box;
      }

      #${DRAWER_CONTAINER_ID}.wt-drawer-collapsed {
        transform: translateX(100%);
        pointer-events: none;
      }

      #${DRAWER_IFRAME_ID} {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: #0b0e14;
        color-scheme: dark;
      }

      #${DRAWER_EDGE_TAB_ID} {
        all: initial;
        position: fixed;
        top: 50%;
        right: 0;
        transform: translateY(-50%);
        z-index: 2147483646;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 10px 9px 10px 10px;
        border-radius: 12px 0 0 12px;
        background: rgba(15, 20, 31, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-right: none;
        box-shadow: -4px 6px 20px rgba(0, 0, 0, 0.45);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        user-select: none;
        transition: background 0.15s ease, transform 0.15s ease;
      }

      #${DRAWER_EDGE_TAB_ID}:hover {
        background: rgba(30, 39, 58, 0.98);
      }

      #${DRAWER_EDGE_TAB_ID}.wt-edge-hidden {
        display: none;
      }

      #${DRAWER_EDGE_TAB_ID} .wt-edge-chevron {
        font-size: 12px;
        line-height: 1;
        color: #a5b4fc;
      }

      #${DRAWER_EDGE_TAB_ID} .wt-edge-icon {
        width: 15px;
        height: 15px;
        display: block;
        color: #f1f5f9;
      }

      #${UNREAD_BADGE_ID} {
        position: absolute;
        top: -7px;
        left: -8px;
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background: #ef4444;
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 10.5px;
        font-weight: 700;
        line-height: 18px;
        text-align: center;
        box-shadow: 0 2px 8px rgba(239, 68, 68, 0.6);
        box-sizing: border-box;
      }

      #${UNREAD_BADGE_ID}.wt-badge-hidden {
        display: none;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function getEmojiMountTarget() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl.tagName !== 'VIDEO') {
      return fsEl;
    }
    if (fsEl && fsEl.parentElement) {
      return fsEl.parentElement;
    }
    return document.body || document.documentElement;
  }

  function ensureEmojiLayer() {
    ensureOverlayStyles();
    let layer = document.getElementById(EMOJI_LAYER_ID);
    if (!layer) {
      layer = document.createElement('div');
      layer.id = EMOJI_LAYER_ID;
      layer.setAttribute('aria-hidden', 'true');
    }
    const target = getEmojiMountTarget();
    if (target && layer.parentElement !== target) {
      target.appendChild(layer);
    }
    return layer;
  }

  function spawnEmojiReaction(rawEmoji) {
    const emoji = typeof rawEmoji === 'string' ? rawEmoji.trim().slice(0, 8) : '';
    if (!emoji) {
      return;
    }
    const layer = ensureEmojiLayer();
    if (!layer) {
      return;
    }

    const video = activeVideo && document.contains(activeVideo) ? activeVideo : findTargetVideo();
    let minX = window.innerWidth * 0.25;
    let maxX = window.innerWidth * 0.82;
    let startY = window.innerHeight - 64;

    if (video) {
      const rect = video.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 60) {
        minX = Math.max(24, rect.left + rect.width * 0.18);
        maxX = Math.min(window.innerWidth - 48, rect.left + rect.width * 0.84);
        startY = Math.max(80, Math.min(window.innerHeight - 36, rect.bottom - 38));
      }
    }

    if (maxX <= minX) {
      minX = 32;
      maxX = Math.max(120, window.innerWidth - 48);
    }

    const count = 3 + Math.floor(Math.random() * 3); // 3-5 emojis
    for (let i = 0; i < count; i += 1) {
      const el = document.createElement('span');
      el.className = 'wt-floating-emoji';
      el.textContent = emoji;

      const x = minX + Math.random() * (maxX - minX);
      const y = startY - Math.random() * 26;
      const sway = (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 18);
      const driftX = (Math.random() - 0.5) * 34;
      const rot = (Math.random() - 0.5) * 26;
      const size = 26 + Math.floor(Math.random() * 12);
      const delayMs = i * 85 + Math.floor(Math.random() * 65);

      el.style.left = `${Math.round(x)}px`;
      el.style.top = `${Math.round(y)}px`;
      el.style.fontSize = `${size}px`;
      el.style.animationDelay = `${delayMs}ms`;
      el.style.setProperty('--wt-sway', `${sway.toFixed(1)}px`);
      el.style.setProperty('--wt-drift-x', `${driftX.toFixed(1)}px`);
      el.style.setProperty('--wt-rot', `${rot.toFixed(1)}deg`);

      const removeSelf = () => {
        if (el.parentElement) {
          el.remove();
        }
      };
      el.addEventListener('animationend', removeSelf, { once: true });
      setTimeout(removeSelf, 2700 + delayMs);

      layer.appendChild(el);
    }
  }

  function postMessageToIframe(payload) {
    if (!drawerIframe || !drawerIframe.contentWindow) {
      return;
    }
    try {
      drawerIframe.contentWindow.postMessage(payload, EXTENSION_ORIGIN);
    } catch (_err) {
      // Iframe may still be initializing.
    }
  }

  function updateUnreadBadgeUI() {
    if (!unreadBadgeEl) {
      return;
    }
    if (unreadCount <= 0) {
      unreadBadgeEl.textContent = '';
      unreadBadgeEl.classList.add('wt-badge-hidden');
      return;
    }
    unreadBadgeEl.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    unreadBadgeEl.classList.remove('wt-badge-hidden');
  }

  function setDrawerCollapsed(collapsed) {
    isDrawerCollapsed = Boolean(collapsed);
    if (!drawerContainer || !drawerEdgeTab) {
      return;
    }
    if (isDrawerCollapsed) {
      drawerContainer.classList.add('wt-drawer-collapsed');
      drawerContainer.style.setProperty('transform', 'translateX(100%)', 'important');
      drawerContainer.style.setProperty('pointer-events', 'none', 'important');
      drawerEdgeTab.classList.remove('wt-edge-hidden');
      drawerEdgeTab.style.setProperty('display', 'inline-flex', 'important');
    } else {
      unreadCount = 0;
      updateUnreadBadgeUI();
      drawerContainer.classList.remove('wt-drawer-collapsed');
      drawerContainer.style.setProperty('transform', 'translateX(0)', 'important');
      drawerContainer.style.setProperty('pointer-events', 'auto', 'important');
      drawerEdgeTab.classList.add('wt-edge-hidden');
      drawerEdgeTab.style.setProperty('display', 'none', 'important');
    }
    postMessageToIframe({
      source: 'wt-drawer-host',
      type: 'DRAWER_STATE',
      collapsed: isDrawerCollapsed,
    });
  }

  function createEdgeTabIcon() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'wt-edge-icon');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z');
    svg.appendChild(path);
    return svg;
  }

  function ensureDrawer() {
    ensureOverlayStyles();
    const mountTarget = document.documentElement || document.body;
    if (!mountTarget) {
      return null;
    }

    if (!drawerContainer || !document.contains(drawerContainer)) {
      // Remove any orphaned drawer containers left behind across extension reloads.
      const existingContainers = document.querySelectorAll ? document.querySelectorAll(`#${DRAWER_CONTAINER_ID}`) : [];
      for (const stale of existingContainers) {
        stale.remove();
      }
      const existingContainerById = document.getElementById(DRAWER_CONTAINER_ID);
      if (existingContainerById) {
        existingContainerById.remove();
      }

      drawerContainer = document.createElement('div');
      drawerContainer.id = DRAWER_CONTAINER_ID;
      drawerContainer.className = 'wt-drawer-collapsed';
      drawerContainer.style.setProperty('transform', 'translateX(100%)', 'important');
      drawerContainer.style.setProperty('pointer-events', 'none', 'important');

      drawerIframe = document.createElement('iframe');
      drawerIframe.id = DRAWER_IFRAME_ID;
      drawerIframe.src = SIDEPANEL_URL;
      drawerIframe.setAttribute('allow', 'camera; microphone; autoplay; clipboard-write');
      drawerIframe.setAttribute('title', 'WatchTogether Live');

      drawerContainer.appendChild(drawerIframe);
      mountTarget.appendChild(drawerContainer);
    }

    if (!drawerEdgeTab || !document.contains(drawerEdgeTab)) {
      const existingTabs = document.querySelectorAll ? document.querySelectorAll(`#${DRAWER_EDGE_TAB_ID}`) : [];
      for (const staleTab of existingTabs) {
        staleTab.remove();
      }
      const existingTabById = document.getElementById(DRAWER_EDGE_TAB_ID);
      if (existingTabById) {
        existingTabById.remove();
      }

      drawerEdgeTab = document.createElement('button');
      drawerEdgeTab.id = DRAWER_EDGE_TAB_ID;
      drawerEdgeTab.type = 'button';
      drawerEdgeTab.className = 'wt-edge-hidden';
      drawerEdgeTab.setAttribute('aria-label', 'Open WatchTogether Live drawer');

      const chevron = document.createElement('span');
      chevron.className = 'wt-edge-chevron';
      chevron.textContent = '❮';

      unreadBadgeEl = document.createElement('span');
      unreadBadgeEl.id = UNREAD_BADGE_ID;
      unreadBadgeEl.className = 'wt-badge-hidden';

      drawerEdgeTab.appendChild(chevron);
      drawerEdgeTab.appendChild(createEdgeTabIcon());
      drawerEdgeTab.appendChild(unreadBadgeEl);

      drawerEdgeTab.addEventListener('click', () => {
        setDrawerCollapsed(false);
      });

      mountTarget.appendChild(drawerEdgeTab);
    }

    return drawerContainer;
  }

  function toggleDrawer() {
    if (!drawerContainer || !document.contains(drawerContainer)) {
      ensureDrawer();
      setDrawerCollapsed(false);
      return;
    }
    setDrawerCollapsed(!isDrawerCollapsed);
  }

  function getVideoStateResponse() {
    const video = attachToBestVideo();
    if (!video) {
      return {
        ok: true,
        hasVideo: false,
        url: window.location.href,
        title: document.title,
      };
    }

    return {
      ok: true,
      hasVideo: true,
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: Boolean(video.paused),
      playbackRate: Number.isFinite(video.playbackRate) ? video.playbackRate : 1,
      url: window.location.href,
      title: document.title,
    };
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== EXTENSION_ORIGIN) {
      return;
    }
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== 'wt-drawer-iframe') {
      return;
    }

    if (data.type === 'IFRAME_READY') {
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'DRAWER_STATE',
        collapsed: isDrawerCollapsed,
      });
      return;
    }

    if (data.type === 'HIDE_DRAWER') {
      setDrawerCollapsed(true);
      return;
    }

    if (data.type === 'OPEN_DRAWER') {
      setDrawerCollapsed(false);
      return;
    }

    if (data.type === 'CHAT_RECEIVED') {
      if (isDrawerCollapsed) {
        unreadCount += 1;
        updateUnreadBadgeUI();
      }
      return;
    }

    if (data.type === 'EMOJI_REACTION') {
      spawnEmojiReaction(data.emoji);
      return;
    }

    if (data.type === 'SET_CAPTION' || data.type === 'RENDER_CAPTION') {
      setCaptionText(data.text || '', data.speaker || '');
      return;
    }

    if (data.type === 'CLEAR_CAPTION') {
      setCaptionText('', '');
      return;
    }

    if (data.type === 'GET_VIDEO_STATE' && data.requestId) {
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'VIDEO_RESPONSE',
        requestId: data.requestId,
        response: getVideoStateResponse(),
      });
      return;
    }

    if (data.type === 'REMOTE_VIDEO_COMMAND' && data.requestId) {
      applyRemoteCommand(data).then((response) => {
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'VIDEO_RESPONSE',
          requestId: data.requestId,
          response,
        });
      });
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'TOGGLE_DRAWER') {
      toggleDrawer();
      sendResponse({ ok: true, collapsed: isDrawerCollapsed });
      return false;
    }

    if (message.type === 'HIDE_DRAWER') {
      if (drawerContainer) {
        setDrawerCollapsed(true);
      }
      sendResponse({ ok: true, collapsed: true });
      return false;
    }

    if (message.type === 'OPEN_DRAWER') {
      if (!drawerContainer || !document.contains(drawerContainer)) {
        ensureDrawer();
      }
      setDrawerCollapsed(false);
      sendResponse({ ok: true, collapsed: false });
      return false;
    }

    if (message.type === 'EMOJI_REACTION') {
      spawnEmojiReaction(message.emoji);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'GET_VIDEO_STATE') {
      sendResponse(getVideoStateResponse());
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
  ensureOverlayStyles();
  ensureEmojiLayer();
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

  function handleFullscreenChange() {
    ensureEmojiLayer();
    if (activeVideo) {
      ensureCaptionBox(activeVideo);
      scheduleViewportReposition();
    }
  }

  function handlePageNavigation() {
    scheduleVideoScan();
    setTimeout(() => {
      const payload = {
        type: 'VIDEO_URL_CHANGED',
        url: window.location.href,
        title: document.title || window.location.hostname,
      };
      if (drawerIframe && drawerIframe.contentWindow) {
        postMessageToIframe({ source: 'wt-drawer-host', ...payload });
      }
      safeSendMessage(payload);
    }, 200);
  }

  window.addEventListener('yt-navigate-finish', handlePageNavigation);
  window.addEventListener('popstate', handlePageNavigation);
  window.addEventListener('hashchange', handlePageNavigation);
  window.addEventListener('resize', scheduleViewportReposition, { passive: true });
  window.addEventListener('scroll', scheduleViewportReposition, { passive: true });
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
})();
