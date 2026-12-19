/**
 * WatchTogether Live — Universal Media Sync Content Script
 *
 * - Top frame only (window === window.top):
 *   Injects the collapsible right-side drawer iframe, floating edge tab & unread
 *   badge, #wt-emoji-layer, #wt-live-captions overlay, SPA URL tracking, and
 *   restores drawer/room state across page reloads and site navigations.
 *
 * - All frames (top + child iframes):
 *   Runs a universal media detector via MutationObserver on document.documentElement
 *   (and open Shadow DOMs) for <video> and <audio>, relays play/pause/seeked/ratechange
 *   with a >=350ms isRemoteAction lock and 0.6s drift tolerance, plus Netflix
 *   MAIN-world bridge and Spotify Play/Pause fallback adapters.
 */
(() => {
  const CONTENT_SCRIPT_BUILD = (() => {
    try {
      return chrome.runtime.getManifest().version || 'unknown';
    } catch (_err) {
      return 'unknown';
    }
  })();

  // An older content script can remain in a tab after the extension reloads.
  // Skip only a duplicate of this build so injection can install current handlers.
  if (window.__wtContentScriptBuild === CONTENT_SCRIPT_BUILD) {
    return;
  }
  window.__wtContentScriptBuild = CONTENT_SCRIPT_BUILD;
  window.__wtContentScriptLoaded = true;

  const IS_TOP_FRAME = (() => {
    try {
      return window === window.top;
    } catch (_err) {
      return false;
    }
  })();

  const REMOTE_LOCK_MS = 350;
  const NETFLIX_LOCK_MS = 650;
  const DRIFT_TOLERANCE_SEC = 0.6;
  const NETFLIX_BRIDGE_TIMEOUT_MS = 450;

  const CAPTION_BOX_ID = 'wt-live-captions';
  const CAPTION_STYLE_ID = 'wt-live-captions-style';
  const OVERLAY_STYLE_ID = 'wt-overlay-styles';
  const EMOJI_LAYER_ID = 'wt-emoji-layer';
  const DRAWER_HOST_ID = 'wt-drawer-host';
  const DRAWER_CONTAINER_ID = 'wt-drawer-container';
  const DRAWER_IFRAME_ID = 'wt-drawer-iframe';
  const MINI_DOCK_ID = 'wt-mini-dock';
  const DOCK_LOGO_BTN_ID = 'wt-dock-logo-btn';
  const DOCK_LINK_BTN_ID = 'wt-dock-link-btn';
  const DOCK_CHAT_BTN_ID = 'wt-dock-chat-btn';
  const DOCK_LEAVE_BTN_ID = 'wt-dock-leave-btn';
  const DOCK_CALL_BTN_ID = 'wt-dock-call-btn';
  const DOCK_TOOLTIP_ID = 'wt-dock-tooltip';
  const UNREAD_BADGE_ID = 'wt-unread-badge';
  const INCOMING_CALL_TOAST_ID = 'wt-incoming-call-toast';
  const GHOST_TOP_STORAGE_KEY = 'wt_ghost_top_ratio';
  const NETFLIX_CONTENT_SOURCE = 'wt-content-netflix';
  const NETFLIX_BRIDGE_SOURCE = 'wt-netflix-bridge';

  const SIDEPANEL_URL = chrome.runtime.getURL('sidepanel.html');
  const parsedSidepanelUrl = new URL(SIDEPANEL_URL);
  const EXTENSION_ORIGIN = `${parsedSidepanelUrl.protocol}//${parsedSidepanelUrl.host}`;

  let activeMedia = null;
  let lastKnownPlaybackRate = 1;
  let isRemoteAction = false;
  let remoteLockTimer = null;
  let scanTimer = null;
  let repositionRaf = null;
  let captionMode = 'container'; // 'container' | 'viewport'

  let drawerHost = null;
  let drawerContainer = null;
  let drawerIframe = null;
  let miniDock = null;
  let dockLogoBtn = null;
  let dockLinkBtn = null;
  let dockChatBtn = null;
  let dockLeaveBtn = null;
  let dockCallBtn = null;
  let dockTooltipEl = null;
  let unreadBadgeEl = null;
  let incomingCallToastEl = null;
  let activeIncomingCallerName = '';
  let hostRingtoneCtx = null;
  let hostRingtoneTimer = null;
  let hostRingtoneAudio = null;
  let isDrawerCollapsed = true;
  let isDrawerTypingActive = false;
  let lastHostInteractionAt = 0;
  let pendingFocusRestore = false;
  let unreadCount = 0;
  let myTabId = null;
  let ghostTopRatio = 0.5;
  let suppressNextLogoClick = false;
  let dockTooltipTimer = null;
  let hasActiveSessionRoom = false;
  let dockRoomId = null;
  let isDockInRoom = false;
  let isDockConnected = false;
  let hasSignaledEmbeddedMedia = false;

  let lastObservedHref = window.location.href;
  let lastNotifiedUrl = window.location.href;
  let navNotifyTimer = null;
  let fullscreenResyncTimer = null;
  let captionClearTimer = null;

  // Netflix bridge RPC tracking
  let netflixReqCounter = 0;
  const pendingNetflixRequests = new Map();

  // Spotify Play/Pause fallback tracking
  let spotifyControlBtn = null;
  let spotifyObserver = null;
  let lastSpotifyPaused = null;

  // Open Shadow DOM roots observed by mediaObserver
  const observedShadowRoots = new WeakSet();

  const boundHandlers = {
    play: null,
    pause: null,
    seeked: null,
    ratechange: null,
  };

  function isNetflixHost() {
    return /(^|\.)netflix\.com$/i.test(window.location.hostname);
  }

  function isSpotifyHost() {
    return window.location.hostname === 'open.spotify.com';
  }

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
          // Side panel / background may be unavailable or extension reloaded.
        });
      }
      return maybePromise;
    } catch (_err) {
      return null;
    }
  }

  // --- Universal Media Detection (Light DOM + Open Shadow DOM) ---

  function isInsideDrawerContainer(node) {
    if (!node || typeof node.closest !== 'function') {
      return false;
    }
    return Boolean(node.closest(`#${DRAWER_CONTAINER_ID}`));
  }

  function observeShadowRoot(shadowRoot) {
    if (!shadowRoot || observedShadowRoots.has(shadowRoot)) {
      return;
    }
    observedShadowRoots.add(shadowRoot);
    try {
      mediaObserver.observe(shadowRoot, {
        childList: true,
        subtree: true,
      });
    } catch (_err) {
      // Ignore if shadowRoot is not observable.
    }
  }

  function collectMediaElements(root = document.documentElement || document) {
    const results = [];
    if (!root) {
      return results;
    }
    const stack = [root];
    const visited = new Set();

    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || visited.has(node)) {
        continue;
      }
      visited.add(node);

      if (node.id === DRAWER_CONTAINER_ID) {
        continue;
      }

      if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
        if (!isInsideDrawerContainer(node)) {
          results.push(node);
        }
      }

      if (node.shadowRoot) {
        observeShadowRoot(node.shadowRoot);
        const shadowChildren = node.shadowRoot.children;
        if (shadowChildren) {
          for (let i = shadowChildren.length - 1; i >= 0; i -= 1) {
            stack.push(shadowChildren[i]);
          }
        }
      }

      const children = node.children;
      if (children) {
        for (let i = children.length - 1; i >= 0; i -= 1) {
          stack.push(children[i]);
        }
      }
    }

    return results;
  }

  function hasMediaSource(el) {
    if (!el) {
      return false;
    }
    return Boolean(
      el.currentSrc ||
        el.src ||
        el.srcObject ||
        el.readyState > 0 ||
        (typeof el.querySelector === 'function' && el.querySelector('source[src]'))
    );
  }

  function scoreElementCandidate(el) {
    const isVideo = el.tagName === 'VIDEO';
    const isAudio = el.tagName === 'AUDIO';
    const hasSource = hasMediaSource(el);

    if (isSpotifyHost() && !hasSource) {
      return -1;
    }

    const isLive = el.duration === Infinity;
    const duration = Number.isFinite(el.duration) ? el.duration : 0;
    const hasSubstantialDuration = isLive || duration > 5;
    const isShortClip = !isLive && duration > 0 && duration <= 5;
    const isPlaying = !el.paused && !el.ended && el.readyState > 0;

    if (isAudio && (!hasSource || isShortClip)) {
      return -1;
    }

    let rect = { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 };
    try {
      rect = el.getBoundingClientRect();
    } catch (_err) {
      // Ignore layout errors on detached nodes.
    }

    let isStyleHidden = false;
    try {
      const style = window.getComputedStyle(el);
      isStyleHidden =
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity || '1') === 0;
    } catch (_err) {
      // Ignore computed style errors.
    }

    const isVisibleVideo = isVideo && rect.width >= 100 && rect.height >= 60 && !isStyleHidden;
    const area = isVisibleVideo ? rect.width * rect.height : 0;
    const inViewport =
      isVisibleVideo &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth;

    if (!hasSource && !isVisibleVideo) {
      return -1;
    }

    let score = 0;
    if (isVisibleVideo && hasSource) {
      score = 10000 + Math.min(50000, Math.round(area / 100));
      if (inViewport) score += 5000;
      if (hasSubstantialDuration) score += 3000;
      if (isPlaying) score += 4000;
      if (isShortClip && rect.width < 250) score -= 8000;
    } else if ((isPlaying || el === activeMedia) && hasSource && hasSubstantialDuration) {
      score = 8000 + (isPlaying ? 4000 : 0) + (isVideo ? 500 : 0);
    } else if (hasSource && hasSubstantialDuration) {
      score = 4000 + (isVideo ? 500 : 0);
    } else if (isVisibleVideo) {
      score = 2000 + Math.min(2000, Math.round(area / 100));
    } else if (hasSource) {
      score = 500;
    }

    if (el === activeMedia && !isShortClip && score > 0) {
      score += 150;
    }
    return score;
  }

  function findTargetMedia() {
    const ytMain = document.querySelector('#movie_player video.html5-main-stream, video.html5-main-stream');
    if (ytMain && hasMediaSource(ytMain)) {
      const rect = ytMain.getBoundingClientRect();
      if (rect.width >= 100 && rect.height >= 60) {
        return ytMain;
      }
    }

    const candidates = collectMediaElements(document.documentElement || document);
    if (candidates.length === 0) {
      return null;
    }

    let bestEl = null;
    let bestScore = 0;
    for (const el of candidates) {
      const score = scoreElementCandidate(el);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
    return bestEl;
  }

  // --- Netflix Main-World Bridge Helpers ---

  function sendNetflixBridgeRequest(type, payload = {}, timeoutMs = NETFLIX_BRIDGE_TIMEOUT_MS) {
    if (!IS_TOP_FRAME || !isNetflixHost()) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      netflixReqCounter += 1;
      const requestId = `wt-nf-${Date.now()}-${netflixReqCounter}`;
      const timer = setTimeout(() => {
        pendingNetflixRequests.delete(requestId);
        resolve(null);
      }, timeoutMs);

      pendingNetflixRequests.set(requestId, (response) => {
        clearTimeout(timer);
        resolve(response);
      });

      try {
        window.postMessage(
          {
            source: NETFLIX_CONTENT_SOURCE,
            type,
            requestId,
            ...payload,
          },
          window.location.origin
        );
      } catch (_err) {
        clearTimeout(timer);
        pendingNetflixRequests.delete(requestId);
        resolve(null);
      }
    });
  }

  // --- Spotify Play/Pause Fallback Adapter ---

  function getSpotifyPlayPauseButton() {
    if (!isSpotifyHost()) {
      return null;
    }
    return document.querySelector('[data-testid="control-button-playpause"]');
  }

  function detectSpotifyPaused(btn) {
    if (!btn) {
      return null;
    }
    const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''}`.trim().toLowerCase();
    if (!label) {
      return null;
    }
    if (label.includes('pause')) {
      return false;
    }
    if (label.includes('play')) {
      return true;
    }
    return null;
  }

  function parseSpotifyTimeText(selector) {
    const el = document.querySelector(selector);
    if (!el || typeof el.textContent !== 'string') {
      return 0;
    }
    const parts = el.textContent
      .trim()
      .split(':')
      .map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) {
      return 0;
    }
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return 0;
  }

  function disconnectSpotifyFallbackObserver() {
    if (spotifyObserver) {
      spotifyObserver.disconnect();
      spotifyObserver = null;
    }
    spotifyControlBtn = null;
    lastSpotifyPaused = null;
  }

  function syncSpotifyFallbackObserver() {
    if (!isSpotifyHost() || activeMedia) {
      disconnectSpotifyFallbackObserver();
      return;
    }

    const btn = getSpotifyPlayPauseButton();
    if (!btn) {
      disconnectSpotifyFallbackObserver();
      return;
    }

    if (spotifyControlBtn === btn && spotifyObserver) {
      return;
    }

    disconnectSpotifyFallbackObserver();
    spotifyControlBtn = btn;
    lastSpotifyPaused = detectSpotifyPaused(btn);

    spotifyObserver = new MutationObserver(() => {
      if (!spotifyControlBtn || !document.contains(spotifyControlBtn)) {
        disconnectSpotifyFallbackObserver();
        return;
      }
      const nowPaused = detectSpotifyPaused(spotifyControlBtn);
      if (nowPaused === null || nowPaused === lastSpotifyPaused) {
        return;
      }
      lastSpotifyPaused = nowPaused;
      if (isRemoteAction) {
        return;
      }
      emitLocalMediaEvent({
        type: 'VIDEO_EVENT',
        eventId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        action: nowPaused ? 'pause' : 'play',
        currentTime: parseSpotifyTimeText('[data-testid="playback-position"]'),
        duration: parseSpotifyTimeText('[data-testid="playback-duration"]'),
        paused: nowPaused,
        playbackRate: 1,
        url: window.location.href,
        title: document.title,
        timestamp: Date.now(),
      });
    });

    spotifyObserver.observe(btn, {
      attributes: true,
      attributeFilter: ['aria-label', 'title'],
    });
  }

  // --- Top-Frame UI Overlays (Captions, Emoji Layer, Collapsible Drawer) ---

  function ensureCaptionStyles() {
    if (!IS_TOP_FRAME || document.getElementById(CAPTION_STYLE_ID)) {
      return;
    }

    const style = document.createElement('style');
    style.id = CAPTION_STYLE_ID;
    style.textContent = `
      #${CAPTION_BOX_ID} {
        position: absolute;
        left: 50%;
        top: auto !important;
        right: auto !important;
        margin: 0 !important;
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
    if (!video || video.tagName !== 'VIDEO') {
      return null;
    }

    const rect = video.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 80) {
      return null;
    }

    const knownContainer = video.closest(
      '#movie_player, .html5-video-player, .watch-video--player-view, [data-uia="player"], .video-js, .plyr, [data-player], .shaka-video-container'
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
    if (!IS_TOP_FRAME) {
      return;
    }
    const box = document.getElementById(CAPTION_BOX_ID);
    if (!box || captionMode !== 'viewport') {
      return;
    }

    if (activeMedia && activeMedia.tagName === 'VIDEO' && document.contains(activeMedia)) {
      const rect = activeMedia.getBoundingClientRect();
      if (rect.width >= 120 && rect.height >= 80) {
        const centerX = rect.left + rect.width / 2;
        const bottomOffset = Math.max(16, window.innerHeight - rect.bottom + Math.min(56, rect.height * 0.1));
        box.style.left = `${centerX}px`;
        box.style.bottom = `${bottomOffset}px`;
        box.style.maxWidth = `${Math.max(200, Math.min(rect.width * 0.86, 780))}px`;
        return;
      }
    }

    // Fallback for embedded iframe players, audio-only sites, or hidden video elements.
    box.style.left = '50%';
    box.style.bottom = '56px';
    box.style.maxWidth = 'min(86vw, 780px)';
  }

  function scheduleViewportReposition() {
    if (!IS_TOP_FRAME || captionMode !== 'viewport') {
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

    if (video && video.tagName === 'VIDEO') {
      const container = findPlayerContainer(video);
      if (container && (!fullscreenRoot || fullscreenRoot.contains(container))) {
        return { mode: 'container', node: container };
      }
    }

    if (fullscreenRoot && fullscreenRoot.tagName !== 'VIDEO' && fullscreenRoot.tagName !== 'IFRAME') {
      return { mode: 'viewport', node: fullscreenRoot };
    }
    return { mode: 'viewport', node: document.body || document.documentElement };
  }

  function ensureCaptionBox(video) {
    if (!IS_TOP_FRAME) {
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

  function syncCaptionTopLayer(box, visible) {
    if (!box || typeof box.showPopover !== 'function') {
      return;
    }
    const fullscreenRoot = document.fullscreenElement || document.webkitFullscreenElement;
    const needsTopLayer = Boolean(visible && captionMode === 'viewport' && fullscreenRoot);
    try {
      const isOpen = typeof box.matches === 'function' && box.matches(':popover-open');
      if (needsTopLayer) {
        if (!box.hasAttribute('popover')) {
          box.setAttribute('popover', 'manual');
        }
        if (!isOpen) {
          box.showPopover();
        }
      } else {
        if (isOpen && typeof box.hidePopover === 'function') {
          box.hidePopover();
        }
        if (box.hasAttribute('popover')) {
          box.removeAttribute('popover');
        }
      }
    } catch (_err) {
      // Ignore top-layer popover failures.
    }
  }

  function setCaptionText(text, speaker = '') {
    if (!IS_TOP_FRAME) {
      return;
    }
    if (captionClearTimer) {
      clearTimeout(captionClearTimer);
      captionClearTimer = null;
    }
    if (!activeMedia) {
      attachToBestMedia();
    }
    const box = ensureCaptionBox(activeMedia);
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
      syncCaptionTopLayer(box, false);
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
    syncCaptionTopLayer(box, true);
    scheduleViewportReposition();
    captionClearTimer = setTimeout(() => {
      captionClearTimer = null;
      setCaptionText('', '');
    }, 7000);
  }

  // --- Local Media Event Emission & Listeners (All Frames) ---

  function buildMediaPayload(action, media) {
    const rate = Number.isFinite(media.playbackRate) && media.playbackRate > 0 ? media.playbackRate : 1;
    return {
      type: 'VIDEO_EVENT',
      eventId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      action,
      currentTime: Number.isFinite(media.currentTime) ? media.currentTime : 0,
      duration: Number.isFinite(media.duration) ? media.duration : 0,
      isLive: media.duration === Infinity,
      paused: Boolean(media.paused),
      playbackRate: rate,
      url: window.location.href,
      title: document.title,
      timestamp: Date.now(),
    };
  }

  function emitLocalMediaEvent(payload) {
    if (IS_TOP_FRAME && drawerIframe && drawerIframe.contentWindow) {
      postMessageToIframe({
        source: 'wt-drawer-host',
        ...payload,
      });
    }
    safeSendMessage(payload);
  }

  function detachMediaListeners() {
    if (!activeMedia) {
      return;
    }
    if (boundHandlers.play) {
      activeMedia.removeEventListener('play', boundHandlers.play);
    }
    if (boundHandlers.pause) {
      activeMedia.removeEventListener('pause', boundHandlers.pause);
    }
    if (boundHandlers.seeked) {
      activeMedia.removeEventListener('seeked', boundHandlers.seeked);
    }
    if (boundHandlers.ratechange) {
      activeMedia.removeEventListener('ratechange', boundHandlers.ratechange);
    }
    boundHandlers.play = null;
    boundHandlers.pause = null;
    boundHandlers.seeked = null;
    boundHandlers.ratechange = null;
  }

  function attachMediaListeners(media) {
    detachMediaListeners();
    activeMedia = media;

    if (!media) {
      lastKnownPlaybackRate = 1;
      return;
    }

    lastKnownPlaybackRate =
      Number.isFinite(media.playbackRate) && media.playbackRate > 0 ? media.playbackRate : 1;

    boundHandlers.play = () => {
      if (isRemoteAction) {
        return;
      }
      emitLocalMediaEvent(buildMediaPayload('play', media));
    };

    boundHandlers.pause = () => {
      if (isRemoteAction) {
        return;
      }
      emitLocalMediaEvent(buildMediaPayload('pause', media));
    };

    boundHandlers.seeked = () => {
      if (isRemoteAction) {
        return;
      }
      emitLocalMediaEvent(buildMediaPayload('seek', media));
    };

    boundHandlers.ratechange = () => {
      const nextRate =
        Number.isFinite(media.playbackRate) && media.playbackRate > 0 ? media.playbackRate : 1;
      if (Math.abs(nextRate - lastKnownPlaybackRate) <= 0.01) {
        return;
      }
      lastKnownPlaybackRate = nextRate;
      if (isRemoteAction) {
        return;
      }
      emitLocalMediaEvent(buildMediaPayload('ratechange', media));
    };

    media.addEventListener('play', boundHandlers.play);
    media.addEventListener('pause', boundHandlers.pause);
    media.addEventListener('seeked', boundHandlers.seeked);
    media.addEventListener('ratechange', boundHandlers.ratechange);

    if (IS_TOP_FRAME) {
      ensureCaptionBox(media);
    }
  }

  function attachToBestMedia() {
    if (!IS_TOP_FRAME) {
      signalTopFrameForEmbeddedMedia();
    }
    const candidate = findTargetMedia();
    if (!candidate) {
      if (activeMedia && (!document.contains(activeMedia) || !hasMediaSource(activeMedia))) {
        detachMediaListeners();
        activeMedia = null;
      }
      syncSpotifyFallbackObserver();
      return null;
    }

    if (candidate !== activeMedia || !document.contains(activeMedia)) {
      attachMediaListeners(candidate);
    } else if (IS_TOP_FRAME) {
      ensureCaptionBox(activeMedia);
    }

    syncSpotifyFallbackObserver();
    if (IS_TOP_FRAME) {
      maybeAutoMountGhostTab();
    }
    return activeMedia;
  }

  function scheduleMediaScan() {
    if (scanTimer) {
      return;
    }
    scanTimer = setTimeout(() => {
      scanTimer = null;
      attachToBestMedia();
      if (IS_TOP_FRAME) {
        maybeAutoMountGhostTab();
        syncDrawerTopLayer();
        if (
          document.getElementById(EMOJI_LAYER_ID) ||
          document.fullscreenElement ||
          document.webkitFullscreenElement
        ) {
          ensureEmojiLayer();
        }
      }
    }, 250);
  }

  // --- Apply Remote Playback Commands ---

  async function applyRemoteCommand(message) {
    const { action, currentTime, paused, playbackRate } = message;

    // Netflix adapter: strictly use MAIN-world Cadmium API via postMessage, never mutate <video>.currentTime.
    if (IS_TOP_FRAME && isNetflixHost()) {
      engageRemoteLock(NETFLIX_LOCK_MS);
      const nfResult = await sendNetflixBridgeRequest('NETFLIX_COMMAND', {
        action,
        currentTime,
        paused,
        playbackRate,
      });
      engageRemoteLock(NETFLIX_LOCK_MS);
      if (nfResult) {
        return nfResult;
      }
      return {
        ok: false,
        error: 'PLAYBACK_ERROR',
        message: 'Netflix player bridge did not respond. Reload the Netflix tab if it was open before extension load.',
      };
    }

    const media = attachToBestMedia();
    if (!media) {
      // Spotify fallback when no <audio>/<video> element is accessible.
      if (isSpotifyHost()) {
        const playPauseBtn = getSpotifyPlayPauseButton();
        if (playPauseBtn) {
          if (action === 'ratechange') {
            return { ok: true };
          }
          const targetPaused =
            action === 'play'
              ? false
              : action === 'pause'
                ? true
                : typeof paused === 'boolean'
                  ? paused
                  : null;

          if (targetPaused !== null) {
            const currentPaused = detectSpotifyPaused(playPauseBtn);
            if (currentPaused === null || currentPaused !== targetPaused) {
              lastSpotifyPaused = targetPaused;
              engageRemoteLock(REMOTE_LOCK_MS);
              playPauseBtn.click();
              engageRemoteLock(REMOTE_LOCK_MS);
            }
          }
          return { ok: true };
        }
      }

      return { ok: false, error: 'NO_VIDEO', message: 'No media element found on active frame.' };
    }

    engageRemoteLock(REMOTE_LOCK_MS);

    try {
      if (
        typeof playbackRate === 'number' &&
        Number.isFinite(playbackRate) &&
        playbackRate > 0 &&
        playbackRate <= 16
      ) {
        if (Math.abs(media.playbackRate - playbackRate) > 0.01) {
          media.playbackRate = playbackRate;
          lastKnownPlaybackRate = playbackRate;
        }
      }

      if (action === 'play') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(media.currentTime - currentTime) > DRIFT_TOLERANCE_SEC) {
            media.currentTime = currentTime;
          }
        }
        if (media.paused) {
          await media.play();
        }
      } else if (action === 'pause') {
        if (!media.paused) {
          media.pause();
        }
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(media.currentTime - currentTime) > DRIFT_TOLERANCE_SEC) {
            media.currentTime = currentTime;
          }
        }
      } else if (action === 'seek' || action === 'sync') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(media.currentTime - currentTime) > DRIFT_TOLERANCE_SEC) {
            media.currentTime = currentTime;
          }
        }
        if (typeof paused === 'boolean') {
          if (paused && !media.paused) {
            media.pause();
          } else if (!paused && media.paused) {
            await media.play();
          }
        }
      } else if (action === 'ratechange') {
        if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
          if (Math.abs(media.currentTime - currentTime) > DRIFT_TOLERANCE_SEC) {
            media.currentTime = currentTime;
          }
        }
      }

      engageRemoteLock(REMOTE_LOCK_MS);
      return { ok: true };
    } catch (error) {
      engageRemoteLock(REMOTE_LOCK_MS);
      const isAutoplayBlocked = error && error.name === 'NotAllowedError';
      return {
        ok: false,
        error: isAutoplayBlocked ? 'AUTOPLAY_BLOCKED' : 'PLAYBACK_ERROR',
        message: error ? error.message : 'Failed to apply remote media command.',
      };
    }
  }

  // --- Top-Frame Drawer, Edge Tab, Unread Badge, Emoji Layer ---

  function ensureOverlayStyles() {
    if (!IS_TOP_FRAME || document.getElementById(OVERLAY_STYLE_ID)) {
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

      #${DRAWER_HOST_ID} {
        all: initial;
        position: fixed;
        top: 0;
        right: 0;
        bottom: 0;
        left: auto;
        width: 0;
        height: 100%;
        margin: 0;
        padding: 0;
        border: none;
        background: transparent;
        overflow: visible;
        display: block;
        z-index: 2147483646;
        pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      }

      #${DRAWER_HOST_ID}:popover-open {
        position: fixed;
        inset: 0 0 0 auto;
        width: 0;
        height: 100%;
        margin: 0;
        padding: 0;
        border: none;
        background: transparent;
        overflow: visible;
        display: block;
      }

      #${DRAWER_HOST_ID}::backdrop {
        background: transparent;
        pointer-events: none;
      }

      #${DRAWER_CONTAINER_ID} {
        position: absolute;
        top: 0;
        right: 0;
        width: 340px;
        max-width: 100vw;
        height: 100%;
        z-index: 2;
        transform: translateX(0);
        transition: transform 0.25s ease;
        background: #0b0e14;
        border-left: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: -8px 0 28px rgba(0, 0, 0, 0.5);
        box-sizing: border-box;
        pointer-events: auto;
      }

      #${DRAWER_CONTAINER_ID}.wt-drawer-collapsed {
        transform: translateX(100%);
        pointer-events: none;
        box-shadow: none;
      }

      #${DRAWER_IFRAME_ID} {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: #0b0e14;
        color-scheme: dark;
      }

      @keyframes wtBadgePulse {
        0%,
        100% {
          transform: scale(1);
          box-shadow: 0 2px 8px rgba(255, 69, 58, 0.65);
        }
        50% {
          transform: scale(1.1);
          box-shadow: 0 0 12px rgba(255, 69, 58, 0.95);
        }
      }

      #${MINI_DOCK_ID} {
        all: initial;
        position: absolute;
        top: 50%;
        right: 0;
        transform: translate3d(0, -50%, 0);
        z-index: 3;
        padding: 0 0 0 14px;
        margin: 0;
        display: block;
        background: transparent;
        border: none;
        pointer-events: auto;
        user-select: none;
        touch-action: none;
        overflow: visible;
        opacity: 0.28;
        transition: opacity 0.22s ease;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        box-sizing: border-box;
      }

      #${MINI_DOCK_ID}.wt-dock-has-unread {
        opacity: 0.92;
      }

      #${MINI_DOCK_ID}.wt-dock-has-incoming-call {
        opacity: 1;
      }

      #${MINI_DOCK_ID}:hover,
      #${MINI_DOCK_ID}:focus-within,
      #${MINI_DOCK_ID}.wt-dock-dragging {
        opacity: 1;
      }

      #${MINI_DOCK_ID}.wt-dock-hidden,
      #${MINI_DOCK_ID}.wt-dock-open {
        display: none;
        opacity: 0;
        pointer-events: none;
      }

      #${MINI_DOCK_ID}.wt-dock-dragging {
        transition: opacity 0.15s ease;
      }

      #${MINI_DOCK_ID} .wt-dock-surface {
        width: 40px;
        padding: 11px 0;
        margin: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        border-radius: 10px 0 0 10px;
        background: rgba(11, 11, 13, 0.38);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        border: 1px solid rgba(255, 255, 255, 0.05);
        border-right: none;
        box-shadow: none;
        transition: background 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;
        box-sizing: border-box;
      }

      #${MINI_DOCK_ID}:hover .wt-dock-surface,
      #${MINI_DOCK_ID}:focus-within .wt-dock-surface,
      #${MINI_DOCK_ID}.wt-dock-dragging .wt-dock-surface,
      #${MINI_DOCK_ID}.wt-dock-has-unread .wt-dock-surface,
      #${MINI_DOCK_ID}.wt-dock-has-incoming-call .wt-dock-surface {
        background: rgba(11, 11, 13, 0.9);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border-color: rgba(255, 255, 255, 0.09);
        box-shadow: -4px 0 18px rgba(0, 0, 0, 0.48);
      }

      #${MINI_DOCK_ID}.wt-dock-has-incoming-call .wt-dock-surface {
        border-color: rgba(34, 197, 94, 0.55);
      }

      #${MINI_DOCK_ID} #${DOCK_CALL_BTN_ID} {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        background: #22c55e;
        color: #052e16;
        animation: wtCallRingPulse 1.4s ease-in-out infinite;
      }

      #${MINI_DOCK_ID} #${DOCK_CALL_BTN_ID}:hover {
        background: #4ade80;
        color: #052e16;
      }

      #${MINI_DOCK_ID} #${DOCK_CALL_BTN_ID}.wt-dock-call-hidden {
        display: none;
        animation: none;
      }

      #${MINI_DOCK_ID} .wt-dock-divider {
        width: 20px;
        height: 1px;
        margin: 9px 0;
        background: rgba(255, 255, 255, 0.14);
        flex-shrink: 0;
      }

      #${MINI_DOCK_ID} .wt-dock-actions {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        width: 100%;
        margin: 0;
        padding: 0;
      }

      #${MINI_DOCK_ID} .wt-dock-btn {
        all: unset;
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 24px;
        border-radius: 6px;
        color: #8e8e93;
        cursor: pointer;
        transition: color 0.16s ease, background 0.16s ease, opacity 0.16s ease, transform 0.12s ease;
        box-sizing: border-box;
      }

      #${MINI_DOCK_ID} .wt-dock-btn:active {
        transform: scale(0.94);
      }

      #${MINI_DOCK_ID} .wt-dock-logo-btn {
        width: 30px;
        height: 20px;
        cursor: grab;
      }

      #${MINI_DOCK_ID}.wt-dock-dragging .wt-dock-logo-btn {
        cursor: grabbing;
      }

      #${MINI_DOCK_ID} .wt-dock-logo-btn:hover,
      #${MINI_DOCK_ID} .wt-dock-logo-btn:focus-visible {
        background: rgba(255, 255, 255, 0.06);
      }

      #${MINI_DOCK_ID} .wt-dock-icon-btn:hover,
      #${MINI_DOCK_ID} .wt-dock-icon-btn:focus-visible {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.08);
      }

      #${MINI_DOCK_ID} .wt-dock-btn:focus-visible {
        outline: 2px solid rgba(155, 92, 255, 0.75);
        outline-offset: 2px;
      }

      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-offline {
        color: #8e8e93;
        opacity: 0.34;
        cursor: default;
      }

      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-offline:active {
        transform: none;
      }

      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-waiting {
        color: #ff453a;
        opacity: 0.72;
      }

      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-active {
        color: #ff453a;
        opacity: 1;
      }

      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-waiting:hover,
      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-active:hover,
      #${MINI_DOCK_ID} .wt-dock-leave-btn.wt-dock-leave-active:focus-visible {
        color: #ff6961;
        background: rgba(255, 69, 58, 0.14);
        opacity: 1;
      }

      #${MINI_DOCK_ID} .wt-chat-svg-open,
      #${MINI_DOCK_ID} .wt-chat-svg-closed {
        display: none;
      }

      #${MINI_DOCK_ID}.wt-dock-collapsed .wt-chat-svg-closed {
        display: block;
      }

      #${MINI_DOCK_ID}.wt-dock-open .wt-chat-svg-open {
        display: block;
      }

      #${DOCK_TOOLTIP_ID} {
        position: absolute;
        right: calc(100% + 12px);
        top: 50%;
        transform: translateY(-50%) translateX(4px);
        padding: 4px 8px;
        border-radius: 6px;
        background: rgba(11, 11, 13, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.3;
        white-space: nowrap;
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.16s ease, transform 0.16s ease;
      }

      #${DOCK_TOOLTIP_ID}.wt-dock-tooltip-visible {
        opacity: 1;
        transform: translateY(-50%) translateX(0);
      }

      #${UNREAD_BADGE_ID} {
        position: absolute;
        top: -4px;
        right: -4px;
        min-width: 15px;
        height: 15px;
        padding: 0 4px;
        border-radius: 999px;
        background: #ff453a;
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 9.5px;
        font-weight: 700;
        line-height: 15px;
        text-align: center;
        box-sizing: border-box;
        pointer-events: none;
        animation: wtBadgePulse 1.8s ease-in-out infinite;
      }

      #${UNREAD_BADGE_ID}.wt-badge-hidden {
        display: none;
        animation: none;
      }

      @keyframes wtCallRingPulse {
        0%,
        100% {
          box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.55);
        }
        50% {
          box-shadow: 0 0 0 7px rgba(34, 197, 94, 0);
        }
      }

      #${INCOMING_CALL_TOAST_ID} {
        all: initial;
        position: fixed;
        top: 16px;
        right: 58px;
        z-index: 2147483647;
        width: 264px;
        max-width: calc(100vw - 74px);
        padding: 10px 12px;
        border-radius: 12px;
        background: rgba(15, 19, 28, 0.94);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(34, 197, 94, 0.45);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.58);
        color: #f1f5f9;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        display: flex;
        flex-direction: column;
        gap: 9px;
        pointer-events: auto;
        box-sizing: border-box;
      }

      #${INCOMING_CALL_TOAST_ID}.wt-toast-hidden {
        display: none;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-top {
        display: flex;
        align-items: center;
        gap: 9px;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-icon {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        background: rgba(34, 197, 94, 0.2);
        border: 1px solid rgba(34, 197, 94, 0.55);
        color: #4ade80;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        animation: wtCallRingPulse 1.5s ease-in-out infinite;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-copy {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-title {
        font-size: 12.5px;
        font-weight: 700;
        color: #ffffff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 1.25;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-sub {
        font-size: 11px;
        color: #94a3b8;
        line-height: 1.25;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-actions {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 7px;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-btn {
        all: unset;
        height: 28px;
        border-radius: 8px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 11.5px;
        font-weight: 600;
        text-align: center;
        cursor: pointer;
        transition: filter 0.15s ease, transform 0.1s ease;
        box-sizing: border-box;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-btn:hover {
        filter: brightness(1.08);
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-btn:active {
        transform: scale(0.97);
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-answer {
        background: #22c55e;
        color: #052e16;
      }

      #${INCOMING_CALL_TOAST_ID} .wt-call-toast-decline {
        background: rgba(239, 68, 68, 0.22);
        border: 1px solid rgba(239, 68, 68, 0.45);
        color: #fecaca;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function getFullscreenTarget() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl.tagName !== 'VIDEO' && fsEl.tagName !== 'IFRAME') {
      return fsEl;
    }
    return document.body || document.documentElement;
  }

  function getEmojiMountTarget() {
    return getFullscreenTarget();
  }

  function ensureEmojiLayer() {
    if (!IS_TOP_FRAME) {
      return null;
    }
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
    if (!IS_TOP_FRAME) {
      return;
    }
    const emoji = typeof rawEmoji === 'string' ? rawEmoji.trim().slice(0, 8) : '';
    if (!emoji) {
      return;
    }
    const layer = ensureEmojiLayer();
    if (!layer) {
      return;
    }

    const media = activeMedia && document.contains(activeMedia) ? activeMedia : findTargetMedia();
    let minX = window.innerWidth * 0.25;
    let maxX = window.innerWidth * 0.82;
    let startY = window.innerHeight - 64;

    if (media && media.tagName === 'VIDEO') {
      const rect = media.getBoundingClientRect();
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
    if (!IS_TOP_FRAME || !drawerIframe || !drawerIframe.contentWindow) {
      return;
    }
    try {
      drawerIframe.contentWindow.postMessage(payload, EXTENSION_ORIGIN);
    } catch (_err) {
      // Iframe may still be initializing.
    }
  }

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
    if (!drawerHost || !event) {
      return false;
    }
    if (typeof event.composedPath === 'function' && event.composedPath().includes(drawerHost)) {
      return true;
    }
    const target = event.target;
    return Boolean(target instanceof Node && drawerHost.contains(target));
  }

  function syncNetflixTypingGuard(active) {
    if (!IS_TOP_FRAME || !isNetflixHost()) {
      return;
    }
    try {
      window.postMessage(
        {
          source: NETFLIX_CONTENT_SOURCE,
          type: 'NETFLIX_TYPING_GUARD',
          active: Boolean(active),
        },
        window.location.origin
      );
    } catch (_err) {
      // Ignore postMessage failures during navigation.
    }
  }

  function setDrawerTypingActive(active) {
    const next = Boolean(active) && !isDrawerCollapsed;
    if (isDrawerTypingActive === next) {
      if (next) {
        syncNetflixTypingGuard(true);
      }
      return;
    }
    isDrawerTypingActive = next;
    syncNetflixTypingGuard(isDrawerTypingActive);
  }

  function restoreDrawerInputFocus() {
    if (!IS_TOP_FRAME || isDrawerCollapsed || !isDrawerTypingActive || !drawerIframe) {
      return;
    }
    if (Date.now() - lastHostInteractionAt <= 250) {
      setDrawerTypingActive(false);
      return;
    }
    if (pendingFocusRestore) {
      return;
    }
    pendingFocusRestore = true;
    queueMicrotask(() => {
      pendingFocusRestore = false;
      if (isDrawerCollapsed || !isDrawerTypingActive || !drawerIframe) {
        return;
      }
      const activeEl = document.activeElement;
      if (
        activeEl &&
        activeEl !== drawerIframe &&
        activeEl instanceof HTMLElement &&
        (!drawerHost || !drawerHost.contains(activeEl))
      ) {
        try {
          activeEl.blur();
        } catch (_err) {
          // Ignore blur errors.
        }
      }
      try {
        drawerIframe.focus({ preventScroll: true });
      } catch (_err) {
        try {
          drawerIframe.focus();
        } catch (_fallbackErr) {
          // Ignore focus errors.
        }
      }
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'RESTORE_INPUT_FOCUS',
      });
    });
  }

  function updateUnreadBadgeUI() {
    if (miniDock) {
      miniDock.classList.toggle('wt-dock-has-unread', isDrawerCollapsed && unreadCount > 0);
    }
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

  function updateDockRoomStateUI() {
    if (dockLinkBtn) {
      dockLinkBtn.title = dockRoomId
        ? `Copy Room ID (${dockRoomId}) & video link`
        : 'Open WatchTogether to Create or Join a Room';
    }
    if (!dockLeaveBtn) {
      return;
    }
    dockLeaveBtn.classList.remove(
      'wt-dock-leave-offline',
      'wt-dock-leave-waiting',
      'wt-dock-leave-active'
    );
    if (isDockConnected) {
      dockLeaveBtn.classList.add('wt-dock-leave-active');
      dockLeaveBtn.setAttribute('aria-disabled', 'false');
      dockLeaveBtn.title = 'Leave room & disconnect';
    } else if (isDockInRoom || hasActiveSessionRoom) {
      dockLeaveBtn.classList.add('wt-dock-leave-waiting');
      dockLeaveBtn.setAttribute('aria-disabled', 'false');
      dockLeaveBtn.title = 'Close room';
    } else {
      dockLeaveBtn.classList.add('wt-dock-leave-offline');
      dockLeaveBtn.setAttribute('aria-disabled', 'true');
      dockLeaveBtn.title = 'Leave room (not connected)';
    }
  }

  function showDockCopiedTooltip(label = 'Copied!') {
    if (!dockTooltipEl) {
      return;
    }
    dockTooltipEl.textContent = label;
    dockTooltipEl.classList.add('wt-dock-tooltip-visible');
    if (dockTooltipTimer) {
      clearTimeout(dockTooltipTimer);
    }
    dockTooltipTimer = setTimeout(() => {
      dockTooltipEl.classList.remove('wt-dock-tooltip-visible');
      dockTooltipTimer = null;
    }, 1600);
  }

  function legacyExecCopyText(text) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.cssText =
        'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
      const host = document.body || document.documentElement;
      if (!host) {
        return false;
      }
      host.appendChild(textarea);
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      const copied = document.execCommand('copy');
      textarea.remove();
      return Boolean(copied);
    } catch (_err) {
      return false;
    }
  }

  async function handleDockLinkClick() {
    if (!dockRoomId) {
      setDrawerCollapsed(false, { persist: true });
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'FOCUS_ROOM_LOBBY',
      });
      return;
    }

    const currentUrl = /^https?:\/\//i.test(window.location.href) ? window.location.href : '';
    const inviteText = currentUrl ? `Room ID: ${dockRoomId}\n${currentUrl}` : dockRoomId;

    let copied = false;
    if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(inviteText);
        copied = true;
      } catch (_err) {
        copied = legacyExecCopyText(inviteText);
      }
    } else {
      copied = legacyExecCopyText(inviteText);
    }

    if (!copied && drawerIframe && drawerIframe.contentWindow) {
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'WT_COPY_INVITE',
        text: inviteText,
      });
      copied = true;
    }

    if (copied) {
      showDockCopiedTooltip('Copied!');
    }
  }

  function handleDockLeaveClick() {
    if (!isDockConnected && !isDockInRoom && !hasActiveSessionRoom) {
      return;
    }
    if (drawerIframe && drawerIframe.contentWindow) {
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'WT_LEAVE_ROOM',
      });
      return;
    }
    hasActiveSessionRoom = false;
    isDockInRoom = false;
    isDockConnected = false;
    dockRoomId = null;
    updateDockRoomStateUI();
    safeSendMessage({ type: 'CLEAR_SESSION_ROOM' });
  }

  function getClampedMiniDockTopPx(targetPx) {
    const viewportHeight = Math.max(200, window.innerHeight || 720);
    const dockHeight = miniDock ? miniDock.offsetHeight || 158 : 158;
    const halfDock = Math.ceil(dockHeight / 2) + 12;
    const minPx = Math.min(halfDock, Math.floor(viewportHeight / 2));
    const maxPx = Math.max(minPx, viewportHeight - minPx);
    return Math.round(Math.max(minPx, Math.min(maxPx, targetPx)));
  }

  function applyMiniDockPosition() {
    if (!IS_TOP_FRAME || !miniDock) {
      return;
    }
    const viewportHeight = Math.max(200, window.innerHeight || 720);
    const topPx = getClampedMiniDockTopPx(ghostTopRatio * viewportHeight);
    miniDock.style.setProperty('top', `${topPx}px`, 'important');
  }

  async function loadGhostTabPosition() {
    if (!IS_TOP_FRAME) {
      return;
    }
    try {
      const stored = await chrome.storage.local.get([GHOST_TOP_STORAGE_KEY]);
      const ratio = Number(stored?.[GHOST_TOP_STORAGE_KEY]);
      if (Number.isFinite(ratio) && ratio >= 0.05 && ratio <= 0.95) {
        ghostTopRatio = ratio;
        applyMiniDockPosition();
      }
    } catch (_err) {
      // Ignore storage access failures on restricted pages.
    }
  }

  async function persistDrawerOpenState(drawerOpen) {
    if (!IS_TOP_FRAME) {
      return;
    }
    try {
      const existing = await chrome.storage.session.get(['roomId', 'sessionTabId']);
      const shouldClaimTab =
        existing.sessionTabId == null ||
        existing.sessionTabId === myTabId ||
        !existing.roomId;

      const patch = { drawerOpen: Boolean(drawerOpen) };
      if (shouldClaimTab && typeof myTabId === 'number') {
        patch.sessionTabId = myTabId;
      }
      await chrome.storage.session.set(patch);
    } catch (_err) {
      safeSendMessage({
        type: 'SET_SESSION_STATE',
        drawerOpen: Boolean(drawerOpen),
      });
    }
  }

  function setDrawerCollapsed(collapsed, { persist = true } = {}) {
    if (!IS_TOP_FRAME) {
      return;
    }
    const nextCollapsed = Boolean(collapsed);
    const changed = isDrawerCollapsed !== nextCollapsed;
    isDrawerCollapsed = nextCollapsed;
    if (drawerContainer && miniDock) {
      if (isDrawerCollapsed) {
        drawerContainer.classList.add('wt-drawer-collapsed');
        drawerContainer.style.setProperty('transform', 'translateX(100%)', 'important');
        drawerContainer.style.setProperty('box-shadow', 'none', 'important');
        drawerContainer.style.setProperty('pointer-events', 'none', 'important');
        miniDock.classList.add('wt-dock-collapsed');
        miniDock.classList.remove('wt-dock-open', 'wt-dock-hidden');
        miniDock.style.setProperty('display', 'block', 'important');
        miniDock.style.setProperty('pointer-events', 'auto', 'important');
        if (dockChatBtn) {
          dockChatBtn.setAttribute('aria-expanded', 'false');
          dockChatBtn.title = 'Show chat drawer (Alt+W)';
        }
        applyMiniDockPosition();
        updateUnreadBadgeUI();
        if (activeIncomingCallerName) {
          renderIncomingCallToast(activeIncomingCallerName);
        }
      } else {
        unreadCount = 0;
        drawerContainer.classList.remove('wt-drawer-collapsed');
        drawerContainer.style.setProperty('transform', 'translateX(0)', 'important');
        drawerContainer.style.setProperty('box-shadow', '-8px 0 28px rgba(0, 0, 0, 0.5)', 'important');
        drawerContainer.style.setProperty('pointer-events', 'auto', 'important');
        miniDock.classList.remove('wt-dock-collapsed');
        miniDock.classList.add('wt-dock-open', 'wt-dock-hidden');
        miniDock.style.setProperty('display', 'none', 'important');
        miniDock.style.setProperty('pointer-events', 'none', 'important');
        if (dockChatBtn) {
          dockChatBtn.setAttribute('aria-expanded', 'true');
          dockChatBtn.title = 'Hide chat drawer (Alt+W)';
        }
        updateUnreadBadgeUI();
        hideIncomingCallToast({ keepCallerState: true });
      }
    }
    if (isDrawerCollapsed) {
      setDrawerTypingActive(false);
    } else if (changed && drawerIframe) {
      try {
        drawerIframe.focus({ preventScroll: true });
      } catch (_err) {
        // Ignore focus errors while opening drawer.
      }
    }
    if (persist && changed) {
      persistDrawerOpenState(!isDrawerCollapsed);
    }
    postMessageToIframe({
      source: 'wt-drawer-host',
      type: 'DRAWER_STATE',
      collapsed: isDrawerCollapsed,
    });
  }

  function stopHostRingtone() {
    if (hostRingtoneAudio) {
      try {
        hostRingtoneAudio.pause();
        hostRingtoneAudio.currentTime = 0;
        hostRingtoneAudio.src = '';
      } catch (_err) {
        // Ignore audio stop errors.
      }
      hostRingtoneAudio = null;
    }
    if (hostRingtoneTimer) {
      clearInterval(hostRingtoneTimer);
      hostRingtoneTimer = null;
    }
    if (hostRingtoneCtx) {
      try {
        hostRingtoneCtx.close().catch(() => {});
      } catch (_err) {
        // Ignore close errors.
      }
      hostRingtoneCtx = null;
    }
  }

  function playHostRingtonePulse(ctx) {
    if (!ctx || ctx.state !== 'running') {
      return;
    }
    const now = ctx.currentTime;
    const notes = [
      { freq: 880, start: 0, dur: 0.16 },
      { freq: 1174.66, start: 0.18, dur: 0.22 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.45, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
  }

  function startHostRingtone() {
    if (hostRingtoneAudio || hostRingtoneTimer) {
      return;
    }
    try {
      const audio = new Audio(chrome.runtime.getURL('ringtone.mp3'));
      audio.loop = true;
      audio.volume = 1.0;
      hostRingtoneAudio = audio;
      audio.play().catch(() => {
        if (hostRingtoneAudio === audio) {
          hostRingtoneAudio = null;
        }
        startHostSynthRingtoneFallback();
      });
      return;
    } catch (_err) {
      hostRingtoneAudio = null;
    }
    startHostSynthRingtoneFallback();
  }

  function startHostSynthRingtoneFallback() {
    if (hostRingtoneTimer) {
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    try {
      hostRingtoneCtx = new AudioCtx();
      hostRingtoneCtx
        .resume()
        .then(() => {
          if (!hostRingtoneCtx || !activeIncomingCallerName) {
            return;
          }
          playHostRingtonePulse(hostRingtoneCtx);
        })
        .catch(() => {});
      hostRingtoneTimer = setInterval(() => {
        if (!activeIncomingCallerName) {
          stopHostRingtone();
          return;
        }
        if (hostRingtoneCtx && hostRingtoneCtx.state === 'suspended') {
          hostRingtoneCtx.resume().catch(() => {});
        }
        playHostRingtonePulse(hostRingtoneCtx);
      }, 2200);
    } catch (_err) {
      stopHostRingtone();
    }
  }

  function buildPhoneSvg() {
    const svg = createSvgElement('svg', {
      viewBox: '0 0 24 24',
      width: '14',
      height: '14',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(
      createSvgElement('path', {
        d: 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z',
      })
    );
    return svg;
  }

  function renderIncomingCallToast(callerName) {
    if (!IS_TOP_FRAME) {
      return;
    }
    if (!drawerHost || !document.contains(drawerHost)) {
      ensureDrawer();
    }
    if (!drawerHost) {
      return;
    }
    ensureOverlayStyles();

    if (!incomingCallToastEl || !drawerHost.contains(incomingCallToastEl)) {
      removeStaleElementsById(INCOMING_CALL_TOAST_ID, null);
      incomingCallToastEl = document.createElement('div');
      incomingCallToastEl.id = INCOMING_CALL_TOAST_ID;
      incomingCallToastEl.setAttribute('role', 'alert');
      incomingCallToastEl.setAttribute('aria-live', 'assertive');

      const topRow = document.createElement('div');
      topRow.className = 'wt-call-toast-top';

      const iconWrap = document.createElement('div');
      iconWrap.className = 'wt-call-toast-icon';
      iconWrap.appendChild(buildPhoneSvg());

      const copyWrap = document.createElement('div');
      copyWrap.className = 'wt-call-toast-copy';

      const titleEl = document.createElement('div');
      titleEl.className = 'wt-call-toast-title';

      const subEl = document.createElement('div');
      subEl.className = 'wt-call-toast-sub';
      subEl.textContent = 'is calling you...';

      copyWrap.appendChild(titleEl);
      copyWrap.appendChild(subEl);
      topRow.appendChild(iconWrap);
      topRow.appendChild(copyWrap);

      const actionsRow = document.createElement('div');
      actionsRow.className = 'wt-call-toast-actions';

      const answerBtn = document.createElement('button');
      answerBtn.type = 'button';
      answerBtn.className = 'wt-call-toast-btn wt-call-toast-answer';
      answerBtn.textContent = 'Answer';
      answerBtn.addEventListener('click', () => {
        hideIncomingCallToast();
        setDrawerCollapsed(false, { persist: true });
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'WT_ANSWER_INCOMING_CALL',
        });
      });

      const declineBtn = document.createElement('button');
      declineBtn.type = 'button';
      declineBtn.className = 'wt-call-toast-btn wt-call-toast-decline';
      declineBtn.textContent = 'Decline';
      declineBtn.addEventListener('click', () => {
        hideIncomingCallToast();
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'WT_DECLINE_INCOMING_CALL',
        });
      });

      actionsRow.appendChild(answerBtn);
      actionsRow.appendChild(declineBtn);

      incomingCallToastEl.appendChild(topRow);
      incomingCallToastEl.appendChild(actionsRow);
      drawerHost.appendChild(incomingCallToastEl);
    }

    const titleNode = incomingCallToastEl.querySelector('.wt-call-toast-title');
    if (titleNode) {
      titleNode.textContent = callerName || 'Peer';
    }
    incomingCallToastEl.classList.remove('wt-toast-hidden');
    if (miniDock) {
      miniDock.classList.add('wt-dock-has-incoming-call');
    }
    if (dockCallBtn) {
      dockCallBtn.classList.remove('wt-dock-call-hidden');
      dockCallBtn.title = `${callerName || 'Peer'} is calling — click to answer`;
    }
    syncDrawerTopLayer({ forceRepromote: true });
  }

  function hideIncomingCallToast({ keepCallerState = false } = {}) {
    if (!keepCallerState) {
      activeIncomingCallerName = '';
      stopHostRingtone();
      if (miniDock) {
        miniDock.classList.remove('wt-dock-has-incoming-call');
      }
      if (dockCallBtn) {
        dockCallBtn.classList.add('wt-dock-call-hidden');
      }
    }
    if (incomingCallToastEl) {
      incomingCallToastEl.classList.add('wt-toast-hidden');
    }
  }

  function createSvgElement(tag, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) {
      el.setAttribute(key, String(value));
    }
    return el;
  }

  function buildLogoSvg() {
    const svg = createSvgElement('svg', {
      viewBox: '0 0 36 22',
      width: '22',
      height: '14',
      'aria-hidden': 'true',
    });
    const defs = createSvgElement('defs');
    const grad = createSvgElement('linearGradient', {
      id: 'wt-mini-dock-grad',
      x1: '0%',
      y1: '0%',
      x2: '100%',
      y2: '100%',
    });
    grad.appendChild(createSvgElement('stop', { offset: '0%', 'stop-color': '#ff4b6e' }));
    grad.appendChild(createSvgElement('stop', { offset: '100%', 'stop-color': '#9b5cff' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Bold stylized WT monogram
    svg.appendChild(
      createSvgElement('path', {
        d: 'M1.5 3H5.1L7.8 13.5L10.3 5.2H12.9L15.4 13.5L18.1 3H21.7L17.3 18.5H14.0L11.6 10.2L9.2 18.5H5.9L1.5 3Z',
        fill: 'url(#wt-mini-dock-grad)',
      })
    );
    svg.appendChild(
      createSvgElement('path', {
        d: 'M22.2 4.2H34.5V7.5H30.1V18.5H26.6V7.5H22.2V4.2Z',
        fill: 'url(#wt-mini-dock-grad)',
      })
    );
    return svg;
  }

  function buildLinkSvg() {
    const svg = createSvgElement('svg', {
      viewBox: '0 0 24 24',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(
      createSvgElement('path', {
        d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
      })
    );
    svg.appendChild(
      createSvgElement('path', {
        d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
      })
    );
    return svg;
  }

  function buildChatClosedSvg() {
    const svg = createSvgElement('svg', {
      class: 'wt-chat-svg-closed',
      viewBox: '0 0 24 24',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(
      createSvgElement('path', {
        d: 'M8.5 3H18a2 2 0 0 1 2 2v9.5',
      })
    );
    svg.appendChild(
      createSvgElement('path', {
        d: 'M15 17h-1l-3 3-3-3H6a2 2 0 0 1-2-2V7.5',
      })
    );
    svg.appendChild(
      createSvgElement('line', {
        x1: '3',
        y1: '3',
        x2: '21',
        y2: '21',
      })
    );
    return svg;
  }

  function buildChatOpenSvg() {
    const svg = createSvgElement('svg', {
      class: 'wt-chat-svg-open',
      viewBox: '0 0 24 24',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(
      createSvgElement('path', {
        d: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4l-3 3-3-3H6a2 2 0 0 1-2-2V5z',
      })
    );
    return svg;
  }

  function buildLeaveSvg() {
    const svg = createSvgElement('svg', {
      viewBox: '0 0 24 24',
      width: '16',
      height: '16',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.appendChild(
      createSvgElement('path', {
        d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4',
      })
    );
    svg.appendChild(
      createSvgElement('polyline', {
        points: '16 17 21 12 16 7',
      })
    );
    svg.appendChild(
      createSvgElement('line', {
        x1: '21',
        y1: '12',
        x2: '9',
        y2: '12',
      })
    );
    return svg;
  }

  function attachMiniDockInteractions(dockEl, logoBtn, linkBtn, chatBtn, leaveBtn) {
    let activeDrag = null;

    const handleMove = (clientY) => {
      if (!activeDrag || !Number.isFinite(clientY)) {
        return;
      }
      const deltaY = clientY - activeDrag.startY;
      if (!activeDrag.didDrag && Math.abs(deltaY) <= 4) {
        return;
      }
      activeDrag.didDrag = true;
      dockEl.classList.add('wt-dock-dragging');
      const viewportHeight = Math.max(200, window.innerHeight || 720);
      const nextTopPx = getClampedMiniDockTopPx(activeDrag.startTopPx + deltaY);
      ghostTopRatio = Math.max(0.06, Math.min(0.94, nextTopPx / viewportHeight));
      dockEl.style.setProperty('top', `${nextTopPx}px`, 'important');
    };

    const endDrag = () => {
      if (!activeDrag) {
        return;
      }
      const wasDragged = activeDrag.didDrag;
      activeDrag = null;
      dockEl.classList.remove('wt-dock-dragging');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);

      if (wasDragged) {
        suppressNextLogoClick = true;
        setTimeout(() => {
          suppressNextLogoClick = false;
        }, 60);
        try {
          chrome.storage.local.set({ [GHOST_TOP_STORAGE_KEY]: ghostTopRatio }).catch(() => {});
        } catch (_err) {
          // Ignore storage persistence errors.
        }
      }
    };

    const onPointerMove = (evt) => {
      handleMove(evt.clientY);
    };

    const onPointerUp = () => {
      endDrag();
    };

    const onPointerCancel = () => {
      endDrag();
    };

    logoBtn.addEventListener('pointerdown', (evt) => {
      if (evt.button !== undefined && evt.button !== 0) {
        return;
      }
      const viewportHeight = Math.max(200, window.innerHeight || 720);
      activeDrag = {
        startY: evt.clientY,
        startTopPx: getClampedMiniDockTopPx(ghostTopRatio * viewportHeight),
        didDrag: false,
      };
      if (typeof logoBtn.setPointerCapture === 'function' && evt.pointerId !== undefined) {
        try {
          logoBtn.setPointerCapture(evt.pointerId);
        } catch (_err) {
          // Ignore pointer capture errors.
        }
      }
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    });

    logoBtn.addEventListener('click', () => {
      if (suppressNextLogoClick) {
        suppressNextLogoClick = false;
        return;
      }
      toggleDrawer();
    });

    linkBtn.addEventListener('click', () => {
      handleDockLinkClick();
    });

    chatBtn.addEventListener('click', () => {
      toggleDrawer();
    });

    leaveBtn.addEventListener('click', () => {
      handleDockLeaveClick();
    });
  }

  function hasPageMediaForGhost() {
    if (findTargetMedia()) {
      return true;
    }
    if (isSpotifyHost() && getSpotifyPlayPauseButton()) {
      return true;
    }
    // Mount as soon as a media element exists, even before it has metadata,
    // dimensions, or a playable source.
    return collectMediaElements(document.documentElement || document).length > 0;
  }

  function signalTopFrameForEmbeddedMedia() {
    if (IS_TOP_FRAME || hasSignaledEmbeddedMedia) {
      return;
    }
    if (collectMediaElements(document.documentElement || document).length === 0) {
      return;
    }

    hasSignaledEmbeddedMedia = true;
    const response = safeSendMessage({ type: 'WT_FRAME_MEDIA_DETECTED' });
    if (response && typeof response.then === 'function') {
      response
        .then((result) => {
          if (!result || !result.ok) {
            hasSignaledEmbeddedMedia = false;
          }
        })
        .catch(() => {
          hasSignaledEmbeddedMedia = false;
        });
    }
  }

  function maybeAutoMountGhostTab() {
    if (!IS_TOP_FRAME) {
      return;
    }
    if (drawerHost && document.contains(drawerHost)) {
      return;
    }
    if (hasActiveSessionRoom || hasPageMediaForGhost()) {
      ensureDrawer();
    }
  }

  function removeStaleElementsById(id, keepEl) {
    const matches = document.querySelectorAll ? document.querySelectorAll(`#${id}`) : [];
    for (const el of matches) {
      if (el !== keepEl) {
        el.remove();
      }
    }
    const byId = document.getElementById(id);
    if (byId && byId !== keepEl) {
      byId.remove();
    }
  }

  function getDrawerRootTarget() {
    return document.documentElement || document.body;
  }

  function syncDrawerTopLayer({ forceRepromote = false } = {}) {
    if (!IS_TOP_FRAME || !drawerHost || !document.contains(drawerHost)) {
      return;
    }

    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const needsTopLayer = Boolean(fsEl && fsEl !== document.documentElement);

    // Keep drawerHost anchored on document.documentElement and promote it into
    // the browser's Top Layer via popover="manual" so fullscreenchange and
    // Netflix DOM re-renders never move or reload drawerIframe.
    if (typeof drawerHost.showPopover === 'function') {
      try {
        if (needsTopLayer) {
          if (drawerHost.getAttribute('popover') !== 'manual') {
            drawerHost.setAttribute('popover', 'manual');
          }
          const isOpen = typeof drawerHost.matches === 'function' && drawerHost.matches(':popover-open');
          if (forceRepromote && isOpen && typeof drawerHost.hidePopover === 'function') {
            drawerHost.hidePopover();
            drawerHost.showPopover();
          } else if (!isOpen) {
            drawerHost.showPopover();
          }
        } else {
          if (
            typeof drawerHost.matches === 'function' &&
            drawerHost.matches(':popover-open') &&
            typeof drawerHost.hidePopover === 'function'
          ) {
            drawerHost.hidePopover();
          }
          if (drawerHost.hasAttribute('popover')) {
            drawerHost.removeAttribute('popover');
          }
        }
        return;
      } catch (_popoverErr) {
        // Fall through to atomic moveBefore fallback below if popover fails.
      }
    }

    const fallbackTarget =
      fsEl && fsEl.tagName !== 'VIDEO' ? fsEl : getDrawerRootTarget();
    if (
      fallbackTarget &&
      drawerHost.parentElement !== fallbackTarget &&
      typeof fallbackTarget.moveBefore === 'function'
    ) {
      try {
        fallbackTarget.moveBefore(drawerHost, null);
      } catch (_moveErr) {
        // Leave drawerHost in place rather than unloading the iframe via appendChild.
      }
    }
  }

  function ensureDrawer() {
    if (!IS_TOP_FRAME) {
      return null;
    }
    ensureOverlayStyles();
    const rootTarget = getDrawerRootTarget();
    if (!rootTarget) {
      return null;
    }

    if (!drawerHost || !document.contains(drawerHost)) {
      removeStaleElementsById(DRAWER_HOST_ID, null);
      removeStaleElementsById(DRAWER_CONTAINER_ID, null);
      removeStaleElementsById(MINI_DOCK_ID, null);
      removeStaleElementsById('wt-ghost-tab', null);

      drawerHost = document.createElement('div');
      drawerHost.id = DRAWER_HOST_ID;

      drawerContainer = document.createElement('div');
      drawerContainer.id = DRAWER_CONTAINER_ID;
      drawerContainer.className = 'wt-drawer-collapsed';

      drawerIframe = document.createElement('iframe');
      drawerIframe.id = DRAWER_IFRAME_ID;
      drawerIframe.src = SIDEPANEL_URL;
      drawerIframe.setAttribute('allow', 'camera; microphone; autoplay; clipboard-write');
      drawerIframe.setAttribute('title', 'WatchTogether Live');

      drawerContainer.appendChild(drawerIframe);

      miniDock = document.createElement('nav');
      miniDock.id = MINI_DOCK_ID;
      miniDock.className = 'wt-dock-collapsed';
      miniDock.setAttribute('aria-label', 'WatchTogether Live Dock');

      const dockSurface = document.createElement('div');
      dockSurface.className = 'wt-dock-surface';

      dockLogoBtn = document.createElement('button');
      dockLogoBtn.id = DOCK_LOGO_BTN_ID;
      dockLogoBtn.className = 'wt-dock-btn wt-dock-logo-btn';
      dockLogoBtn.type = 'button';
      dockLogoBtn.title = 'Toggle WatchTogether Live (Alt+W) · Drag vertically';
      dockLogoBtn.setAttribute('aria-label', 'Toggle WatchTogether Live drawer');
      dockLogoBtn.appendChild(buildLogoSvg());

      const divider = document.createElement('div');
      divider.className = 'wt-dock-divider';
      divider.setAttribute('aria-hidden', 'true');

      const actionsGroup = document.createElement('div');
      actionsGroup.className = 'wt-dock-actions';

      dockLinkBtn = document.createElement('button');
      dockLinkBtn.id = DOCK_LINK_BTN_ID;
      dockLinkBtn.className = 'wt-dock-btn wt-dock-icon-btn';
      dockLinkBtn.type = 'button';
      dockLinkBtn.setAttribute('aria-label', 'Copy room invite and link');
      dockLinkBtn.appendChild(buildLinkSvg());

      dockTooltipEl = document.createElement('span');
      dockTooltipEl.id = DOCK_TOOLTIP_ID;
      dockTooltipEl.setAttribute('role', 'status');
      dockTooltipEl.setAttribute('aria-live', 'polite');
      dockTooltipEl.textContent = 'Copied!';
      dockLinkBtn.appendChild(dockTooltipEl);

      dockChatBtn = document.createElement('button');
      dockChatBtn.id = DOCK_CHAT_BTN_ID;
      dockChatBtn.className = 'wt-dock-btn wt-dock-icon-btn';
      dockChatBtn.type = 'button';
      dockChatBtn.setAttribute('aria-label', 'Show or hide chat drawer');
      dockChatBtn.appendChild(buildChatClosedSvg());
      dockChatBtn.appendChild(buildChatOpenSvg());

      unreadBadgeEl = document.createElement('span');
      unreadBadgeEl.id = UNREAD_BADGE_ID;
      unreadBadgeEl.className = 'wt-badge-hidden';
      unreadBadgeEl.setAttribute('aria-hidden', 'true');
      dockChatBtn.appendChild(unreadBadgeEl);

      dockCallBtn = document.createElement('button');
      dockCallBtn.id = DOCK_CALL_BTN_ID;
      dockCallBtn.className = 'wt-dock-btn wt-dock-call-hidden';
      dockCallBtn.type = 'button';
      dockCallBtn.setAttribute('aria-label', 'Incoming call — click to answer');
      dockCallBtn.appendChild(buildPhoneSvg());
      dockCallBtn.addEventListener('click', () => {
        hideIncomingCallToast();
        setDrawerCollapsed(false, { persist: true });
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'WT_ANSWER_INCOMING_CALL',
        });
      });

      dockLeaveBtn = document.createElement('button');
      dockLeaveBtn.id = DOCK_LEAVE_BTN_ID;
      dockLeaveBtn.className = 'wt-dock-btn wt-dock-leave-btn wt-dock-leave-offline';
      dockLeaveBtn.type = 'button';
      dockLeaveBtn.setAttribute('aria-label', 'Leave room');
      dockLeaveBtn.appendChild(buildLeaveSvg());

      actionsGroup.appendChild(dockCallBtn);
      actionsGroup.appendChild(dockLinkBtn);
      actionsGroup.appendChild(dockChatBtn);
      actionsGroup.appendChild(dockLeaveBtn);

      dockSurface.appendChild(dockLogoBtn);
      dockSurface.appendChild(divider);
      dockSurface.appendChild(actionsGroup);
      miniDock.appendChild(dockSurface);

      attachMiniDockInteractions(miniDock, dockLogoBtn, dockLinkBtn, dockChatBtn, dockLeaveBtn);

      drawerHost.appendChild(drawerContainer);
      drawerHost.appendChild(miniDock);
      rootTarget.appendChild(drawerHost);

      syncDrawerTopLayer({ forceRepromote: true });
      setDrawerCollapsed(isDrawerCollapsed, { persist: false });
      updateUnreadBadgeUI();
      updateDockRoomStateUI();
    } else {
      syncDrawerTopLayer();
      applyMiniDockPosition();
    }

    return drawerContainer;
  }

  function toggleDrawer() {
    if (!IS_TOP_FRAME) {
      return;
    }
    if (!drawerHost || !document.contains(drawerHost)) {
      ensureDrawer();
      setDrawerCollapsed(false, { persist: true });
      return;
    }
    setDrawerCollapsed(!isDrawerCollapsed, { persist: true });
  }

  async function restoreSessionDrawerState() {
    if (!IS_TOP_FRAME) {
      return;
    }
    try {
      const session = await chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE' });
      if (!session || !session.ok) {
        return;
      }
      myTabId = typeof session.tabId === 'number' ? session.tabId : myTabId;
      const isOwningTab =
        session.sessionTabId == null ||
        (typeof myTabId === 'number' && session.sessionTabId === myTabId);

      if (!isOwningTab) {
        maybeAutoMountGhostTab();
        return;
      }

      hasActiveSessionRoom = Boolean(session.roomId && session.role);
      dockRoomId = typeof session.roomId === 'string' && session.roomId.trim() ? session.roomId.trim() : null;
      isDockInRoom = hasActiveSessionRoom;
      updateDockRoomStateUI();
      if (session.drawerOpen || hasActiveSessionRoom) {
        ensureDrawer();
        setDrawerCollapsed(!session.drawerOpen, { persist: false });
      } else {
        maybeAutoMountGhostTab();
      }
    } catch (_err) {
      // Ignore transient startup messaging failure.
    }
  }

  // --- Frame State Inspection ---

  async function getVideoStateResponse() {
    if (IS_TOP_FRAME && isNetflixHost()) {
      const nfState = await sendNetflixBridgeRequest('NETFLIX_GET_STATE');
      if (nfState && nfState.hasVideo) {
        return {
          ...nfState,
          ok: true,
          url: window.location.href,
          title: document.title,
        };
      }
    }

    const media = attachToBestMedia();
    if (!media) {
      if (isSpotifyHost()) {
        const playPauseBtn = getSpotifyPlayPauseButton();
        if (playPauseBtn) {
          const paused = detectSpotifyPaused(playPauseBtn);
          return {
            ok: true,
            hasVideo: true,
            isSpotifyFallback: true,
            mediaType: 'audio',
            currentTime: parseSpotifyTimeText('[data-testid="playback-position"]'),
            duration: parseSpotifyTimeText('[data-testid="playback-duration"]'),
            paused: paused === null ? true : paused,
            playbackRate: 1,
            url: window.location.href,
            title: document.title,
          };
        }
      }

      return {
        ok: true,
        hasVideo: false,
        url: window.location.href,
        title: document.title,
      };
    }

    let area = 0;
    if (media.tagName === 'VIDEO') {
      try {
        const rect = media.getBoundingClientRect();
        area = rect.width * rect.height;
      } catch (_err) {
        area = 0;
      }
    }

    return {
      ok: true,
      hasVideo: true,
      mediaType: media.tagName === 'AUDIO' ? 'audio' : 'video',
      area,
      currentTime: Number.isFinite(media.currentTime) ? media.currentTime : 0,
      duration: Number.isFinite(media.duration) ? media.duration : 0,
      isLive: media.duration === Infinity,
      paused: Boolean(media.paused),
      playbackRate:
        Number.isFinite(media.playbackRate) && media.playbackRate > 0 ? media.playbackRate : 1,
      url: window.location.href,
      title: document.title,
    };
  }

  // --- Window Message Listeners (Netflix Bridge + Drawer Iframe) ---

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') {
      return;
    }

    // Main-world Netflix bridge messages (same origin & same window).
    if (
      IS_TOP_FRAME &&
      event.source === window &&
      event.origin === window.location.origin &&
      data.source === NETFLIX_BRIDGE_SOURCE
    ) {
      if (data.type === 'NETFLIX_FOCUS_STOLEN') {
        restoreDrawerInputFocus();
        return;
      }
      if (data.requestId) {
        const resolver = pendingNetflixRequests.get(data.requestId);
        if (resolver) {
          pendingNetflixRequests.delete(data.requestId);
          resolver(data.payload || null);
        }
      }
      return;
    }

    // Embedded drawer iframe messages (top frame only).
    if (!IS_TOP_FRAME || event.origin !== EXTENSION_ORIGIN) {
      return;
    }
    const isDirectClose = data.type === 'WT_CLOSE_DRAWER';
    const isDirectToggle = data.type === 'WT_TOGGLE_DRAWER';
    if (data.source !== 'wt-drawer-iframe' && !isDirectClose && !isDirectToggle) {
      return;
    }

    if (data.type === 'IFRAME_READY') {
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'DRAWER_STATE',
        collapsed: isDrawerCollapsed,
      });
      syncNetflixTypingGuard(isDrawerTypingActive);
      return;
    }

    if (data.type === 'DRAWER_TYPING_STATE') {
      setDrawerTypingActive(Boolean(data.active));
      return;
    }

    if (data.type === 'WT_CLOSE_DRAWER' || data.type === 'HIDE_DRAWER') {
      setDrawerCollapsed(true, { persist: true });
      return;
    }

    if (data.type === 'OPEN_DRAWER') {
      setDrawerCollapsed(false, { persist: true });
      return;
    }

    if (data.type === 'WT_TOGGLE_DRAWER' || data.type === 'TOGGLE_DRAWER') {
      toggleDrawer();
      return;
    }

    if (data.type === 'CHAT_RECEIVED') {
      if (!drawerHost || !document.contains(drawerHost)) {
        ensureDrawer();
      }
      if (isDrawerCollapsed || data.unread) {
        unreadCount += 1;
        updateUnreadBadgeUI();
      }
      return;
    }

    if (data.type === 'CHAT_CLEAR_UNREAD') {
      if (unreadCount !== 0) {
        unreadCount = 0;
        updateUnreadBadgeUI();
      }
      return;
    }

    if (data.type === 'ROOM_STATE') {
      dockRoomId = typeof data.roomId === 'string' && data.roomId.trim() ? data.roomId.trim() : null;
      isDockInRoom = Boolean(data.inRoom && dockRoomId);
      isDockConnected = Boolean(data.connected && isDockInRoom);
      hasActiveSessionRoom = isDockInRoom;
      updateDockRoomStateUI();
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

    if (data.type === 'INCOMING_CALL_NOTIFY') {
      activeIncomingCallerName =
        typeof data.callerName === 'string' && data.callerName.trim()
          ? data.callerName.trim()
          : 'Peer';
      if (isDrawerCollapsed) {
        renderIncomingCallToast(activeIncomingCallerName);
      }
      if (data.needsHostRingtone) {
        startHostRingtone();
      }
      return;
    }

    if (data.type === 'INCOMING_CALL_CLEAR') {
      hideIncomingCallToast();
      return;
    }

    if (data.type === 'GET_VIDEO_STATE' && data.requestId) {
      getVideoStateResponse().then((response) => {
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'VIDEO_RESPONSE',
          requestId: data.requestId,
          response,
        });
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

  // --- Extension Runtime Message Listener ---

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'WT_CONTENT_PING') {
      sendResponse({ ok: true, build: CONTENT_SCRIPT_BUILD });
      return false;
    }

    // All-frames media query from background.js
    if (message.type === 'WT_FRAME_GET_STATE' && message.wtRequestId) {
      getVideoStateResponse().then((state) => {
        safeSendMessage({
          type: 'WT_FRAME_STATE_RESULT',
          wtRequestId: message.wtRequestId,
          state,
        });
      });
      return false;
    }

    // All-frames remote playback command
    if (message.type === 'REMOTE_VIDEO_COMMAND') {
      if (message.wtRequestId) {
        applyRemoteCommand(message).then((result) => {
          safeSendMessage({
            type: 'WT_COMMAND_RESULT',
            wtRequestId: message.wtRequestId,
            result,
          });
        });
        return false;
      }
      if (!IS_TOP_FRAME) {
        return false;
      }
      applyRemoteCommand(message).then((result) => {
        sendResponse(result);
      });
      return true;
    }

    if (message.type === 'GET_VIDEO_STATE') {
      if (!IS_TOP_FRAME) {
        return false;
      }
      getVideoStateResponse().then((result) => {
        sendResponse(result);
      });
      return true;
    }

    // Top-frame only UI and drawer handlers
    if (!IS_TOP_FRAME) {
      return false;
    }

    if (message.type === 'TOGGLE_DRAWER') {
      toggleDrawer();
      sendResponse({ ok: true, collapsed: isDrawerCollapsed });
      return false;
    }

    if (message.type === 'WT_CLOSE_DRAWER' || message.type === 'HIDE_DRAWER') {
      if (drawerContainer) {
        setDrawerCollapsed(true, { persist: true });
      }
      sendResponse({ ok: true, collapsed: true });
      return false;
    }

    if (message.type === 'OPEN_DRAWER') {
      if (!drawerHost || !document.contains(drawerHost)) {
        ensureDrawer();
      }
      setDrawerCollapsed(false, { persist: true });
      sendResponse({ ok: true, collapsed: false });
      return false;
    }

    if (message.type === 'EMOJI_REACTION') {
      spawnEmojiReaction(message.emoji);
      sendResponse({ ok: true });
      return false;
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

    if (message.type === 'WT_ANSWER_INCOMING_CALL') {
      hideIncomingCallToast();
      setDrawerCollapsed(false, { persist: true });
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'WT_ANSWER_INCOMING_CALL',
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'WT_DECLINE_INCOMING_CALL') {
      hideIncomingCallToast();
      postMessageToIframe({
        source: 'wt-drawer-host',
        type: 'WT_DECLINE_INCOMING_CALL',
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CHILD_FRAME_VIDEO_EVENT') {
      if (drawerIframe && drawerIframe.contentWindow) {
        postMessageToIframe({
          source: 'wt-drawer-host',
          ...message,
          type: 'VIDEO_EVENT',
        });
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'WT_FRAME_MEDIA_DETECTED') {
      if (!drawerHost || !document.contains(drawerHost)) {
        ensureDrawer();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'TAB_URL_CHANGED') {
      notifyUrlChange(message.url || window.location.href, message.title || document.title);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  // --- Universal SPA Navigation Detection (Top Frame) ---

  function notifyUrlChange(explicitUrl = '', explicitTitle = '') {
    if (!IS_TOP_FRAME) {
      return;
    }
    scheduleMediaScan();
    if (navNotifyTimer) {
      clearTimeout(navNotifyTimer);
    }
    navNotifyTimer = setTimeout(() => {
      navNotifyTimer = null;
      const currentUrl = explicitUrl || window.location.href;
      if (!currentUrl || currentUrl === lastNotifiedUrl) {
        return;
      }
      lastNotifiedUrl = currentUrl;
      lastObservedHref = currentUrl;

      const payload = {
        type: 'VIDEO_URL_CHANGED',
        url: currentUrl,
        title: explicitTitle || document.title || window.location.hostname,
      };
      if (drawerIframe && drawerIframe.contentWindow) {
        postMessageToIframe({ source: 'wt-drawer-host', ...payload });
      }
      safeSendMessage(payload);
    }, 250);
  }

  function handlePageNavigation() {
    notifyUrlChange(window.location.href, document.title);
  }

  // --- Observers & Bootstrapping ---

  const mediaObserver = new MutationObserver(() => {
    scheduleMediaScan();
    if (IS_TOP_FRAME && window.location.href !== lastObservedHref) {
      lastObservedHref = window.location.href;
      handlePageNavigation();
    }
  });

  const observerRoot = document.documentElement || document.body;
  if (observerRoot) {
    mediaObserver.observe(observerRoot, {
      childList: true,
      subtree: true,
    });
  }

  // Capture-phase listeners catch dynamically attached or Shadow DOM media activation immediately.
  document.addEventListener('play', scheduleMediaScan, true);
  document.addEventListener('loadedmetadata', scheduleMediaScan, true);

  attachToBestMedia();

  if (IS_TOP_FRAME) {
    ensureOverlayStyles();
    ensureEmojiLayer();
    loadGhostTabPosition();
    maybeAutoMountGhostTab();
    restoreSessionDrawerState();

    function syncFullscreenOverlays({ forceRepromote = false } = {}) {
      if (!drawerHost || !document.contains(drawerHost)) {
        if (hasActiveSessionRoom || hasPageMediaForGhost() || !isDrawerCollapsed) {
          ensureDrawer();
        }
      } else {
        syncDrawerTopLayer({ forceRepromote });
        applyMiniDockPosition();
      }
      ensureEmojiLayer();
      ensureCaptionBox(activeMedia);
      scheduleViewportReposition();
    }

    function handleFullscreenChange() {
      syncFullscreenOverlays({ forceRepromote: true });
      if (fullscreenResyncTimer) {
        clearTimeout(fullscreenResyncTimer);
      }
      // Netflix often re-renders its fullscreen player wrapper right after fullscreenchange.
      fullscreenResyncTimer = setTimeout(() => {
        fullscreenResyncTimer = null;
        syncFullscreenOverlays({ forceRepromote: true });
      }, 180);
    }

    function handleHostTypingPointerDown(event) {
      if (!drawerHost || isEventInsideDrawerHost(event)) {
        return;
      }
      lastHostInteractionAt = Date.now();
      if (isDrawerTypingActive) {
        setDrawerTypingActive(false);
        postMessageToIframe({
          source: 'wt-drawer-host',
          type: 'HOST_TYPING_UNLOCKED',
        });
      }
    }

    function handleHostTypingKeyGuard(event) {
      if (isAltWToggleShortcut(event)) {
        if (event.type === 'keydown' && !event.repeat) {
          event.preventDefault();
          toggleDrawer();
        }
        return;
      }
      if (!isDrawerCollapsed && isDrawerTypingActive && !isEventInsideDrawerHost(event)) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    }

    function handleHostTypingFocusIn(event) {
      if (isDrawerCollapsed || !isDrawerTypingActive || isEventInsideDrawerHost(event)) {
        return;
      }
      if (Date.now() - lastHostInteractionAt <= 250) {
        setDrawerTypingActive(false);
        return;
      }
      event.stopImmediatePropagation();
      if (event.target && typeof event.target.blur === 'function') {
        try {
          event.target.blur();
        } catch (_err) {
          // Ignore blur errors.
        }
      }
      restoreDrawerInputFocus();
    }

    window.addEventListener('pointerdown', handleHostTypingPointerDown, true);
    window.addEventListener('mousedown', handleHostTypingPointerDown, true);
    window.addEventListener('keydown', handleHostTypingKeyGuard, true);
    window.addEventListener('keyup', handleHostTypingKeyGuard, true);
    window.addEventListener('keypress', handleHostTypingKeyGuard, true);
    window.addEventListener('focusin', handleHostTypingFocusIn, true);

    window.addEventListener('yt-navigate-finish', handlePageNavigation);
    window.addEventListener('popstate', handlePageNavigation);
    window.addEventListener('hashchange', handlePageNavigation);
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
      window.navigation.addEventListener('navigate', () => {
        setTimeout(handlePageNavigation, 80);
      });
    }
    window.addEventListener(
      'resize',
      () => {
        applyMiniDockPosition();
        scheduleViewportReposition();
      },
      { passive: true }
    );
    window.addEventListener('scroll', scheduleViewportReposition, { passive: true });
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

    try {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'session') {
          return;
        }
        if ('roomId' in changes || 'role' in changes) {
          const nextRoomId =
            changes.roomId && typeof changes.roomId.newValue === 'string'
              ? changes.roomId.newValue.trim()
              : dockRoomId;
          if ('roomId' in changes && !changes.roomId.newValue) {
            dockRoomId = null;
            isDockInRoom = false;
            isDockConnected = false;
            hasActiveSessionRoom = false;
          } else if (nextRoomId) {
            dockRoomId = nextRoomId;
          }
          updateDockRoomStateUI();
        }
      });
    } catch (_err) {
      // Ignore storage listener errors.
    }
  }
})();
