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
  if (window.__wtContentScriptLoaded) {
    return;
  }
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
  const DRAWER_CONTAINER_ID = 'wt-drawer-container';
  const DRAWER_IFRAME_ID = 'wt-drawer-iframe';
  const DRAWER_EDGE_TAB_ID = 'wt-drawer-edge-tab';
  const UNREAD_BADGE_ID = 'wt-unread-badge';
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

  let drawerContainer = null;
  let drawerIframe = null;
  let drawerEdgeTab = null;
  let unreadBadgeEl = null;
  let isDrawerCollapsed = true;
  let unreadCount = 0;
  let myTabId = null;

  let lastObservedHref = window.location.href;
  let lastNotifiedUrl = window.location.href;
  let navNotifyTimer = null;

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

    if (fullscreenRoot && fullscreenRoot.tagName !== 'VIDEO') {
      return { mode: 'viewport', node: fullscreenRoot };
    }
    if (fullscreenRoot && fullscreenRoot.parentElement) {
      return { mode: 'viewport', node: fullscreenRoot.parentElement };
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

  function setCaptionText(text, speaker = '') {
    if (!IS_TOP_FRAME) {
      return;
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
    return activeMedia;
  }

  function scheduleMediaScan() {
    if (scanTimer) {
      return;
    }
    scanTimer = setTimeout(() => {
      scanTimer = null;
      attachToBestMedia();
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
        transform: translateX(calc(100% + 40px));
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

      #${DRAWER_EDGE_TAB_ID} {
        all: initial;
        position: fixed;
        top: 50%;
        right: 10px;
        transform: translateY(-50%);
        z-index: 2147483646;
        width: 34px;
        height: 34px;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 999px;
        background: rgba(15, 20, 31, 0.86);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid rgba(255, 255, 255, 0.18);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        cursor: pointer;
        user-select: none;
        opacity: 0.84;
        transition: background 0.15s ease, transform 0.15s ease, opacity 0.15s ease;
        box-sizing: border-box;
      }

      #${DRAWER_EDGE_TAB_ID}:hover {
        background: rgba(30, 39, 58, 0.98);
        opacity: 1;
        transform: translateY(-50%) scale(1.06);
      }

      #${DRAWER_EDGE_TAB_ID}.wt-edge-hidden {
        display: none;
      }

      #${DRAWER_EDGE_TAB_ID} .wt-edge-icon {
        width: 16px;
        height: 16px;
        display: block;
        color: #f1f5f9;
      }

      #${UNREAD_BADGE_ID} {
        position: absolute;
        top: -5px;
        left: -5px;
        min-width: 17px;
        height: 17px;
        padding: 0 4px;
        border-radius: 999px;
        background: #ef4444;
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 10px;
        font-weight: 700;
        line-height: 17px;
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
    isDrawerCollapsed = Boolean(collapsed);
    if (drawerContainer && drawerEdgeTab) {
      if (isDrawerCollapsed) {
        drawerContainer.classList.add('wt-drawer-collapsed');
        drawerContainer.style.setProperty('transform', 'translateX(calc(100% + 40px))', 'important');
        drawerContainer.style.setProperty('box-shadow', 'none', 'important');
        drawerContainer.style.setProperty('pointer-events', 'none', 'important');
        drawerEdgeTab.classList.remove('wt-edge-hidden');
        drawerEdgeTab.style.setProperty('display', 'inline-flex', 'important');
      } else {
        unreadCount = 0;
        updateUnreadBadgeUI();
        drawerContainer.classList.remove('wt-drawer-collapsed');
        drawerContainer.style.setProperty('transform', 'translateX(0)', 'important');
        drawerContainer.style.setProperty('box-shadow', '-8px 0 28px rgba(0, 0, 0, 0.5)', 'important');
        drawerContainer.style.setProperty('pointer-events', 'auto', 'important');
        drawerEdgeTab.classList.add('wt-edge-hidden');
        drawerEdgeTab.style.setProperty('display', 'none', 'important');
      }
    }
    if (persist) {
      persistDrawerOpenState(!isDrawerCollapsed);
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
    if (!IS_TOP_FRAME) {
      return null;
    }
    ensureOverlayStyles();
    const mountTarget = document.documentElement || document.body;
    if (!mountTarget) {
      return null;
    }

    if (!drawerContainer || !document.contains(drawerContainer)) {
      const existingContainers = document.querySelectorAll
        ? document.querySelectorAll(`#${DRAWER_CONTAINER_ID}`)
        : [];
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
      drawerContainer.style.setProperty('transform', 'translateX(calc(100% + 40px))', 'important');
      drawerContainer.style.setProperty('box-shadow', 'none', 'important');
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
      const existingTabs = document.querySelectorAll
        ? document.querySelectorAll(`#${DRAWER_EDGE_TAB_ID}`)
        : [];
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
      drawerEdgeTab.title = 'Open WatchTogether Live';
      drawerEdgeTab.setAttribute('aria-label', 'Open WatchTogether Live drawer');

      unreadBadgeEl = document.createElement('span');
      unreadBadgeEl.id = UNREAD_BADGE_ID;
      unreadBadgeEl.className = 'wt-badge-hidden';

      drawerEdgeTab.appendChild(createEdgeTabIcon());
      drawerEdgeTab.appendChild(unreadBadgeEl);

      drawerEdgeTab.addEventListener('click', () => {
        setDrawerCollapsed(false, { persist: true });
      });

      mountTarget.appendChild(drawerEdgeTab);
    }

    return drawerContainer;
  }

  function toggleDrawer() {
    if (!IS_TOP_FRAME) {
      return;
    }
    if (!drawerContainer || !document.contains(drawerContainer)) {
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
        return;
      }

      if (session.drawerOpen || (session.roomId && session.role)) {
        ensureDrawer();
        setDrawerCollapsed(!session.drawerOpen, { persist: false });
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

    // Main-world Netflix bridge responses (same origin & same window).
    if (
      IS_TOP_FRAME &&
      event.source === window &&
      event.origin === window.location.origin &&
      data.source === NETFLIX_BRIDGE_SOURCE &&
      data.requestId
    ) {
      const resolver = pendingNetflixRequests.get(data.requestId);
      if (resolver) {
        pendingNetflixRequests.delete(data.requestId);
        resolver(data.payload || null);
      }
      return;
    }

    // Embedded drawer iframe messages (top frame only).
    if (!IS_TOP_FRAME || event.origin !== EXTENSION_ORIGIN) {
      return;
    }
    if (data.source !== 'wt-drawer-iframe') {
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
      setDrawerCollapsed(true, { persist: true });
      return;
    }

    if (data.type === 'OPEN_DRAWER') {
      setDrawerCollapsed(false, { persist: true });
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

    if (message.type === 'HIDE_DRAWER') {
      if (drawerContainer) {
        setDrawerCollapsed(true, { persist: true });
      }
      sendResponse({ ok: true, collapsed: true });
      return false;
    }

    if (message.type === 'OPEN_DRAWER') {
      if (!drawerContainer || !document.contains(drawerContainer)) {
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
    restoreSessionDrawerState();

    function handleFullscreenChange() {
      ensureEmojiLayer();
      ensureCaptionBox(activeMedia);
      scheduleViewportReposition();
    }

    window.addEventListener('yt-navigate-finish', handlePageNavigation);
    window.addEventListener('popstate', handlePageNavigation);
    window.addEventListener('hashchange', handlePageNavigation);
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
      window.navigation.addEventListener('navigate', () => {
        setTimeout(handlePageNavigation, 80);
      });
    }
    window.addEventListener('resize', scheduleViewportReposition, { passive: true });
    window.addEventListener('scroll', scheduleViewportReposition, { passive: true });
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  }
})();
