/**
 * WatchTogether Live — UI & Controls Client
 * Connects the in-page drawer / extension UI to the persistent offscreen PeerJS
 * engine (peer-engine.js), keeping rooms, voice/video calls, and chat history
 * continuously active across page navigations, reloads, and video switches.
 */
(() => {
  const STORAGE_KEY_NAME = 'wt_display_name';
  const STORAGE_KEY_TURN = 'wt_turn_credentials';
  const STORAGE_KEY_SARVAM_API = 'wt_sarvam_api_key';
  const STORAGE_KEY_AUTO_SYNC = 'wt_auto_sync';
  const STORAGE_KEY_CHAT_SOUND_MUTED = 'wt_chat_sound_muted';

  const CURATED_GIFS = Object.freeze({
    'baahubali-praying': { file: 'baahubali-praying.gif', alt: 'Praying Baahubali' },
    'baahubali-shy': { file: 'baahubali-shy.gif', alt: 'Shy Baahubali' },
    'baahubali-surprised': { file: 'baahubali-surprised.gif', alt: 'Surprised Baahubali' },
    'baahubali-celebration': { file: 'baahubali-celebration.gif', alt: 'Baahubali celebration' },
    'baahubali-smile': { file: 'baahubali-smile.gif', alt: 'Smiling Baahubali' },
  });

  const isEmbeddedInDrawer = Boolean(window.parent && window.parent !== window);

  // DOM Elements
  const badgeEl = document.getElementById('connection-badge');
  const badgeTextEl = document.getElementById('connection-badge-text');
  const toggleToolsBtn = document.getElementById('toggle-tools-btn');
  const toggleSettingsBtn = document.getElementById('toggle-settings-btn');
  const hideDrawerBtn = document.getElementById('hide-drawer-btn');

  const toolsToggleBar = document.getElementById('tools-toggle-bar');
  const toolsBodyEl = document.getElementById('tools-body');
  const toolsSummaryTextEl = document.getElementById('tools-summary-text');

  const displayNameInput = document.getElementById('display-name-input');
  const refreshTabBtn = document.getElementById('refresh-tab-btn');
  const tabVideoStatusEl = document.getElementById('tab-video-status');

  const autoSyncToggle = document.getElementById('auto-sync-toggle');
  const shareVideoBtn = document.getElementById('share-video-btn');

  const translateToggle = document.getElementById('translate-toggle');
  const translationStatusEl = document.getElementById('translation-status');
  const sourceLangSelect = document.getElementById('source-lang-select');
  const targetLangSelect = document.getElementById('target-lang-select');
  const sarvamApiKeyInput = document.getElementById('sarvam-api-key');

  const settingsPanelEl = document.getElementById('settings-panel');
  const settingsForm = document.getElementById('settings-form');
  const iceModeBadgeEl = document.getElementById('ice-mode-badge');
  const turnUrlsInput = document.getElementById('turn-urls-input');
  const turnUsernameInput = document.getElementById('turn-username-input');
  const turnCredentialInput = document.getElementById('turn-credential-input');
  const clearTurnBtn = document.getElementById('clear-turn-btn');
  const settingsFeedbackEl = document.getElementById('settings-feedback');

  const alertBannerEl = document.getElementById('alert-banner');
  const alertBannerTextEl = document.getElementById('alert-banner-text');
  const alertDismissBtn = document.getElementById('alert-dismiss-btn');

  const roomLobbyEl = document.getElementById('room-lobby');
  const createRoomBtn = document.getElementById('create-room-btn');
  const joinRoomForm = document.getElementById('join-room-form');
  const roomIdInput = document.getElementById('room-id-input');
  const joinRoomBtn = document.getElementById('join-room-btn');

  const roomActiveEl = document.getElementById('room-active');
  const roomRoleBadgeEl = document.getElementById('room-role-badge');
  const activeRoomIdEl = document.getElementById('active-room-id');
  const copyRoomBtn = document.getElementById('copy-room-btn');
  const peerCountLabelEl = document.getElementById('peer-count-label');
  const syncActivityTextEl = document.getElementById('sync-activity-text');
  const syncNowBtn = document.getElementById('sync-now-btn');
  const leaveRoomBtn = document.getElementById('leave-room-btn');

  const callStatusTextEl = document.getElementById('call-status-text');
  const grantMediaBtn = document.getElementById('grant-media-btn');
  const mediaPermDotEl = document.getElementById('media-perm-dot');
  const incomingCallBarEl = document.getElementById('incoming-call-bar');
  const incomingCallTextEl = document.getElementById('incoming-call-text');
  const answerCallBtn = document.getElementById('answer-call-btn');
  const declineCallBtn = document.getElementById('decline-call-btn');

  const localVideoTileEl = document.getElementById('local-video-tile');
  const localVideoEl = document.getElementById('local-video');
  const localVideoPlaceholderEl = document.getElementById('local-video-placeholder');
  const localStateBadgesEl = document.getElementById('local-state-badges');

  const remoteVideoTileEl = document.getElementById('remote-video-tile');
  const remoteVideoEl = document.getElementById('remote-video');
  const remoteVideoPlaceholderEl = document.getElementById('remote-video-placeholder');
  const remoteVideoLabelEl = document.getElementById('remote-video-label');
  const remoteStateBadgesEl = document.getElementById('remote-state-badges');

  const callToggleBtn = document.getElementById('call-toggle-btn');
  const callToggleLabelEl = document.getElementById('call-toggle-label');
  const muteMicBtn = document.getElementById('mute-mic-btn');
  const muteMicLabelEl = document.getElementById('mute-mic-label');
  const toggleCamBtn = document.getElementById('toggle-cam-btn');
  const toggleCamLabelEl = document.getElementById('toggle-cam-label');

  const chatMessagesEl = document.getElementById('chat-messages');
  const chatEmptyStateEl = document.getElementById('chat-empty-state');
  const emojiBarEl = document.getElementById('emoji-bar');
  const chatForm = document.getElementById('chat-form');
  const gifPickerBtn = document.getElementById('gif-picker-btn');
  const gifPickerPanelEl = document.getElementById('gif-picker-panel');
  const chatInput = document.getElementById('chat-input');
  const chatSendBtn = document.getElementById('chat-send-btn');
  const chatSoundBtn = document.getElementById('chat-sound-btn');

  // Local UI State
  let hostTabId = null;
  let activeTabId = null;
  let isDrawerCollapsed = isEmbeddedInDrawer;
  let hasAutoCollapsedOnConnect = false;
  let copyResetTimer = null;

  let displayName = `Viewer-${Math.floor(100 + Math.random() * 900)}`;
  let turnSettings = { urls: '', username: '', credential: '' };
  let isAutoSyncEnabled = true;
  let isChatSoundMuted = false;
  let isTranslating = false;

  /** Snapshot synchronized from peer-engine.js */
  let uiState = {
    inRoom: false,
    roomId: null,
    role: null,
    owningTabId: null,
    roomBusy: false,
    statusBadge: { tone: 'disconnected', label: 'Offline' },
    alertState: null,
    syncActivityText: 'Waiting for playback actions...',
    tabVideoState: { ok: false, hasVideo: false, url: '', title: '' },
    connected: false,
    peerCount: 0,
    peerNames: [],
    callActive: false,
    shouldMaintainCall: false,
    isCallTransitioning: false,
    isMicMuted: false,
    isCamOff: false,
    hasLocalAudio: false,
    hasLocalVideo: false,
    hasRemoteCallEntry: false,
    remotePeerName: 'Peer',
    hasRemoteStream: false,
    hasRemoteAudio: false,
    hasRemoteVideo: false,
    remoteState: { micMuted: false, camOff: false },
    pendingIncomingCall: false,
    pendingIncomingPeerName: 'Peer',
    callStatus: { text: 'Idle', tone: 'idle' },
    callMediaVersion: 0,
  };

  // Rendered Chat & Receipts tracking
  const renderedItemKeys = new Set();
  const outgoingMessageOrder = [];
  const outgoingMessageRows = new Map();
  let sentReceiptEl = null;
  let seenReceiptEl = null;

  // Offscreen -> Drawer Video Preview Loopback (video tracks only; audio stays continuous in offscreen.html)
  let loopbackPc = null;
  let loopbackUiSessionId = null;
  let loopbackLocalStream = null;
  let loopbackRemoteStream = null;
  let loopbackMediaVersion = -1;
  let loopbackNegotiating = false;

  // Typing Lock state (prevents Netflix/YouTube keystrokes firing while typing in drawer)
  let lastFocusedTextEntryEl = null;
  let lastReportedTypingActive = false;
  let typingFocusOutTimer = null;

  // --- Helpers ---

  function sanitizeName(value) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, 24);
  }

  function isInjectableUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
  }

  function formatDuration(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
    const rounded = Math.floor(totalSeconds);
    const hrs = Math.floor(rounded / 3600);
    const mins = Math.floor((rounded % 3600) / 60);
    const secs = rounded % 60;
    const mm = hrs > 0 ? String(mins).padStart(2, '0') : String(mins);
    const ss = String(secs).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatClockTime(timestamp) {
    const date = new Date(timestamp || Date.now());
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function getCuratedGif(gifId) {
    if (typeof gifId !== 'string') return null;
    const gif = CURATED_GIFS[gifId];
    return gif ? { id: gifId, alt: gif.alt, src: chrome.runtime.getURL(`assets/gifs/${gif.file}`) } : null;
  }

  function getTargetTabId() {
    if (isEmbeddedInDrawer && typeof hostTabId === 'number') return hostTabId;
    if (typeof activeTabId === 'number') return activeTabId;
    return null;
  }

  function postToParentDrawer(payload) {
    if (!isEmbeddedInDrawer) return false;
    try {
      window.parent.postMessage({ source: 'wt-drawer-iframe', ...payload }, '*');
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function resolveHostTabContext() {
    if (!isEmbeddedInDrawer) {
      try {
        const win = await chrome.windows.getCurrent();
        const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
        if (tabs[0] && typeof tabs[0].id === 'number') {
          activeTabId = tabs[0].id;
        }
      } catch (_err) {
        const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
        if (tabs[0] && typeof tabs[0].id === 'number') {
          activeTabId = tabs[0].id;
        }
      }
      return;
    }
    try {
      const info = await chrome.runtime.sendMessage({ type: 'GET_CURRENT_TAB_INFO' });
      if (info && info.ok && typeof info.tabId === 'number') {
        hostTabId = info.tabId;
        activeTabId = info.tabId;
      }
    } catch (_err) {}
  }

  async function sendPeerCmd(cmd, extra = {}) {
    const tabId = getTargetTabId();
    try {
      return await chrome.runtime.sendMessage({
        type: 'PEER_CMD',
        cmd,
        ...(typeof tabId === 'number' ? { tabId } : {}),
        ...extra,
      });
    } catch (_err) {
      return null;
    }
  }

  async function sendToActiveTab(message) {
    if (
      isEmbeddedInDrawer &&
      message &&
      (message.type === 'EMOJI_REACTION' ||
        message.type === 'RENDER_CAPTION' ||
        message.type === 'SET_CAPTION' ||
        message.type === 'CLEAR_CAPTION')
    ) {
      if (postToParentDrawer(message)) {
        return { ok: true };
      }
    }
    const targetTabId = getTargetTabId();
    if (typeof targetTabId !== 'number') return { ok: false, error: 'NO_TAB' };
    try {
      return (await chrome.tabs.sendMessage(targetTabId, message)) || { ok: true };
    } catch (_err) {
      return { ok: false };
    }
  }

  function isUiVisibleNow() {
    if (document.hidden) return false;
    if (isEmbeddedInDrawer && isDrawerCollapsed) return false;
    return true;
  }

  function reportUiVisibility() {
    const visible = isUiVisibleNow();
    if (visible) {
      postToParentDrawer({ type: 'CHAT_CLEAR_UNREAD' });
    }
    sendPeerCmd('SET_UI_VISIBLE', { visible });
  }

  function notifyHostDockRoomState() {
    postToParentDrawer({
      type: 'ROOM_STATE',
      inRoom: Boolean(uiState.inRoom),
      connected: Boolean(uiState.connected),
      roomId: uiState.roomId || null,
      role: uiState.role || null,
      peerCount: uiState.peerCount || 0,
    });
  }

  // --- Alerts, Badges, Tools & Settings UI ---

  function showAlert(message, tone = 'error') {
    if (!alertBannerEl || !alertBannerTextEl) return;
    alertBannerTextEl.textContent = message;
    alertBannerEl.classList.remove('hidden', 'alert-info');
    if (tone === 'info') {
      alertBannerEl.classList.add('alert-info');
    }
  }

  function hideAlert() {
    if (!alertBannerEl) return;
    alertBannerEl.classList.add('hidden');
    if (alertBannerTextEl) alertBannerTextEl.textContent = '';
  }

  function setStatusBadge(tone, label) {
    if (!badgeEl || !badgeTextEl) return;
    badgeEl.className = `status-badge status-${tone || 'disconnected'}`;
    badgeTextEl.textContent = label || 'Offline';
  }

  function setToolsExpanded(expanded) {
    const isExpanded = Boolean(expanded);
    if (toolsBodyEl) toolsBodyEl.classList.toggle('hidden', !isExpanded);
    if (toggleToolsBtn) toggleToolsBtn.setAttribute('aria-expanded', String(isExpanded));
    if (toolsToggleBar) toolsToggleBar.setAttribute('aria-expanded', String(isExpanded));
  }

  function updateToolsSummaryText() {
    if (!toolsSummaryTextEl) return;
    if (!uiState.roomId) {
      toolsSummaryTextEl.textContent = 'Room & Tools';
      return;
    }
    const openCount = uiState.peerCount || 0;
    if (uiState.role === 'host') {
      toolsSummaryTextEl.textContent = `${uiState.roomId} · ${openCount === 1 ? '1 peer' : `${openCount} peers`}`;
    } else {
      toolsSummaryTextEl.textContent = `${uiState.roomId} · ${openCount > 0 ? 'Connected' : 'Connecting'}`;
    }
  }

  function updateTabPillUI(stateResponse) {
    if (!refreshTabBtn || !tabVideoStatusEl) return;
    refreshTabBtn.classList.remove('tab-pill-ready', 'tab-pill-none');
    if (stateResponse && stateResponse.ok && stateResponse.hasVideo) {
      refreshTabBtn.classList.add('tab-pill-ready');
      tabVideoStatusEl.textContent = 'Video ready';
    } else if (stateResponse && stateResponse.error === 'UNSUPPORTED_TAB') {
      refreshTabBtn.classList.add('tab-pill-none');
      tabVideoStatusEl.textContent = 'Open video';
    } else {
      refreshTabBtn.classList.add('tab-pill-none');
      tabVideoStatusEl.textContent = 'No video';
    }
  }

  function parseTurnUrls(rawUrls) {
    if (typeof rawUrls !== 'string') return [];
    return rawUrls
      .split(/[\n,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => (/^(turns?|stuns?):/i.test(entry) ? entry : `turn:${entry}`));
  }

  function hasValidTurnConfig(settings = turnSettings) {
    const urls = parseTurnUrls(settings.urls);
    const username = typeof settings.username === 'string' ? settings.username.trim() : '';
    const credential = typeof settings.credential === 'string' ? settings.credential.trim() : '';
    return urls.length > 0 && Boolean(username) && Boolean(credential);
  }

  function updateIceBadgeUI() {
    if (!iceModeBadgeEl) return;
    if (hasValidTurnConfig()) {
      iceModeBadgeEl.textContent = 'STUN + Metered TURN';
      iceModeBadgeEl.classList.add('has-turn');
    } else {
      iceModeBadgeEl.textContent = 'STUN only';
      iceModeBadgeEl.classList.remove('has-turn');
    }
  }

  function setSettingsFeedback(message, tone = 'default') {
    if (!settingsFeedbackEl) return;
    settingsFeedbackEl.textContent = message;
    settingsFeedbackEl.className = 'settings-feedback';
    if (tone === 'saved') settingsFeedbackEl.classList.add('is-saved');
    else if (tone === 'error') settingsFeedbackEl.classList.add('is-error');
  }

  function toggleSettingsPanel() {
    if (!settingsPanelEl || !toggleSettingsBtn) return;
    const isHidden = settingsPanelEl.classList.contains('hidden');
    if (isHidden) {
      setToolsExpanded(true);
      settingsPanelEl.classList.remove('hidden');
      toggleSettingsBtn.setAttribute('aria-expanded', 'true');
      settingsPanelEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      settingsPanelEl.classList.add('hidden');
      toggleSettingsBtn.setAttribute('aria-expanded', 'false');
    }
  }

  // --- Profile & Storage ---

  async function loadSavedProfile() {
    try {
      const stored = await chrome.storage.local.get([
        STORAGE_KEY_NAME,
        STORAGE_KEY_TURN,
        STORAGE_KEY_SARVAM_API,
        STORAGE_KEY_AUTO_SYNC,
        STORAGE_KEY_CHAT_SOUND_MUTED,
      ]);
      const savedName = sanitizeName(stored[STORAGE_KEY_NAME]);
      displayName = savedName || displayName;
      if (displayNameInput) displayNameInput.value = displayName;
      if (!savedName) {
        chrome.storage.local.set({ [STORAGE_KEY_NAME]: displayName }).catch(() => {});
      }

      if (stored[STORAGE_KEY_TURN] && typeof stored[STORAGE_KEY_TURN] === 'object') {
        turnSettings = {
          urls: typeof stored[STORAGE_KEY_TURN].urls === 'string' ? stored[STORAGE_KEY_TURN].urls : '',
          username: typeof stored[STORAGE_KEY_TURN].username === 'string' ? stored[STORAGE_KEY_TURN].username : '',
          credential: typeof stored[STORAGE_KEY_TURN].credential === 'string' ? stored[STORAGE_KEY_TURN].credential : '',
        };
      }
      if (turnUrlsInput) turnUrlsInput.value = turnSettings.urls;
      if (turnUsernameInput) turnUsernameInput.value = turnSettings.username;
      if (turnCredentialInput) turnCredentialInput.value = turnSettings.credential;
      updateIceBadgeUI();

      if (typeof stored[STORAGE_KEY_SARVAM_API] === 'string' && sarvamApiKeyInput) {
        sarvamApiKeyInput.value = stored[STORAGE_KEY_SARVAM_API];
      }

      if (typeof stored[STORAGE_KEY_AUTO_SYNC] === 'boolean') {
        isAutoSyncEnabled = stored[STORAGE_KEY_AUTO_SYNC];
      }
      if (autoSyncToggle) autoSyncToggle.checked = isAutoSyncEnabled;

      if (typeof stored[STORAGE_KEY_CHAT_SOUND_MUTED] === 'boolean') {
        isChatSoundMuted = stored[STORAGE_KEY_CHAT_SOUND_MUTED];
      }
      updateChatSoundBtnUI();
    } catch (_err) {
      if (displayNameInput) displayNameInput.value = displayName;
      updateIceBadgeUI();
    }
  }

  function persistDisplayName(rawValue) {
    const cleaned = sanitizeName(rawValue) || displayName;
    displayName = cleaned;
    if (displayNameInput) displayNameInput.value = cleaned;
    chrome.storage.local.set({ [STORAGE_KEY_NAME]: cleaned }).catch(() => {});
    sendPeerCmd('UPDATE_CONFIG', { displayName: cleaned });
  }

  function persistSarvamApiKey(rawKey) {
    const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (trimmed) {
      chrome.storage.local.set({ [STORAGE_KEY_SARVAM_API]: trimmed }).catch(() => {});
    } else {
      chrome.storage.local.remove([STORAGE_KEY_SARVAM_API]).catch(() => {});
    }
  }

  async function saveTurnSettingsFromInputs() {
    const urls = turnUrlsInput.value.trim();
    const username = turnUsernameInput.value.trim();
    const credential = turnCredentialInput.value.trim();
    const anyFilled = Boolean(urls || username || credential);
    const allFilled = Boolean(urls && username && credential);

    if (anyFilled && !allFilled) {
      setSettingsFeedback('Enter TURN URL, username, and credential.', 'error');
      return;
    }
    const parsedUrls = parseTurnUrls(urls);
    if (anyFilled && parsedUrls.some((item) => /\s/.test(item))) {
      setSettingsFeedback('Invalid TURN URL format.', 'error');
      return;
    }

    turnSettings = { urls, username, credential };
    try {
      await chrome.storage.local.set({ [STORAGE_KEY_TURN]: turnSettings });
      updateIceBadgeUI();
      await sendPeerCmd('UPDATE_CONFIG', { turnSettings });
      setSettingsFeedback(allFilled ? 'Saved STUN + Metered TURN.' : 'Saved (Google STUN only).', 'saved');
    } catch (_err) {
      setSettingsFeedback('Failed to save to storage.', 'error');
    }
  }

  async function clearTurnSettings() {
    turnSettings = { urls: '', username: '', credential: '' };
    turnUrlsInput.value = '';
    turnUsernameInput.value = '';
    turnCredentialInput.value = '';
    await chrome.storage.local.remove([STORAGE_KEY_TURN]).catch(() => {});
    updateIceBadgeUI();
    await sendPeerCmd('UPDATE_CONFIG', { turnSettings });
    setSettingsFeedback('TURN cleared. Using Google STUN.', 'saved');
  }

  // --- Media Permissions ---

  async function queryMediaPermissionState(name) {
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

  async function refreshMediaPermissionsUI() {
    if (!mediaPermDotEl || !grantMediaBtn) return;
    const [micState, camState] = await Promise.all([
      queryMediaPermissionState('microphone'),
      queryMediaPermissionState('camera'),
    ]);

    mediaPermDotEl.className = 'media-perm-dot';
    if (micState === 'granted' && camState === 'granted') {
      mediaPermDotEl.classList.add('is-granted');
      grantMediaBtn.title = 'Microphone and camera access allowed (click to manage)';
    } else if (micState === 'granted') {
      mediaPermDotEl.classList.add('is-granted');
      grantMediaBtn.title = 'Microphone allowed; click to manage camera access';
    } else if (micState === 'denied' || camState === 'denied') {
      mediaPermDotEl.classList.add('is-denied');
      grantMediaBtn.title = 'Microphone or camera blocked — click to open permissions page';
    } else {
      mediaPermDotEl.classList.add('is-prompt');
      grantMediaBtn.title = 'Click to allow microphone and camera access';
    }
  }

  async function openPermissionsPage() {
    const baseUrl = chrome.runtime.getURL('permissions.html');
    const autoUrl = `${baseUrl}?auto=1`;
    try {
      if (chrome.tabs && chrome.tabs.query && chrome.tabs.create) {
        const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
        if (existingTabs && existingTabs.length > 0 && typeof existingTabs[0].id === 'number') {
          await chrome.tabs.update(existingTabs[0].id, { active: true });
          if (typeof existingTabs[0].windowId === 'number' && chrome.windows && chrome.windows.update) {
            await chrome.windows.update(existingTabs[0].windowId, { focused: true });
          }
          return;
        }
        await chrome.tabs.create({ url: autoUrl });
        return;
      }
    } catch (_err) {}
    window.open(autoUrl, '_blank', 'noopener');
  }

  async function ensureMediaPermissionPromptIfNeeded() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return;
    }
    const [micState, camState] = await Promise.all([
      queryMediaPermissionState('microphone'),
      queryMediaPermissionState('camera'),
    ]);
    if (micState === 'granted' || micState === 'denied') {
      return;
    }
    // Offscreen documents cannot display interactive permission popups; trigger the
    // prompt from this extension page first and immediately release temporary tracks.
    let tempStream = null;
    try {
      tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    } catch (_err) {
      if (camState !== 'denied') {
        try {
          tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } catch (_audioErr) {}
      }
    }
    if (tempStream) {
      for (const track of tempStream.getTracks()) {
        try {
          track.stop();
        } catch (_stopErr) {}
      }
      await refreshMediaPermissionsUI();
    }
  }

  // --- Video Preview Loopback (Offscreen -> UI Drawer) ---

  function stopLoopbackStreamsAndPc() {
    if (loopbackPc) {
      try {
        loopbackPc.ontrack = null;
        loopbackPc.onicecandidate = null;
        loopbackPc.close();
      } catch (_err) {}
      loopbackPc = null;
    }
    loopbackUiSessionId = null;
    if (loopbackLocalStream) {
      for (const t of loopbackLocalStream.getTracks()) {
        try {
          t.stop();
        } catch (_err) {}
      }
      loopbackLocalStream = null;
    }
    if (loopbackRemoteStream) {
      for (const t of loopbackRemoteStream.getTracks()) {
        try {
          t.stop();
        } catch (_err) {}
      }
      loopbackRemoteStream = null;
    }
    if (localVideoEl && localVideoEl.srcObject) localVideoEl.srcObject = null;
    if (remoteVideoEl && remoteVideoEl.srcObject) remoteVideoEl.srcObject = null;
  }

  async function ensureVideoLoopback(force = false) {
    const needsVideoLoopback = Boolean(
      (uiState.callActive && uiState.hasLocalVideo) || (uiState.hasRemoteStream && uiState.hasRemoteVideo)
    );
    if (!needsVideoLoopback) {
      if (loopbackPc || loopbackLocalStream || loopbackRemoteStream) {
        stopLoopbackStreamsAndPc();
      }
      loopbackMediaVersion = -1;
      return;
    }
    if (loopbackNegotiating) return;
    if (!force && loopbackPc && loopbackMediaVersion === uiState.callMediaVersion) {
      return;
    }

    loopbackNegotiating = true;
    const targetVersion = uiState.callMediaVersion;
    try {
      stopLoopbackStreamsAndPc();
      const uiSessionId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const res = await sendPeerCmd('LOOPBACK_REQUEST', { uiSessionId });
      if (!res || !res.ok || res.empty || !res.sdp) {
        return;
      }

      const pc = new RTCPeerConnection({ iceServers: [] });
      loopbackPc = pc;
      loopbackUiSessionId = uiSessionId;
      loopbackMediaVersion = targetVersion;

      pc.onicecandidate = (ev) => {
        if (ev.candidate && loopbackUiSessionId === uiSessionId) {
          sendPeerCmd('LOOPBACK_ICE', {
            uiSessionId,
            candidate: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate,
          });
        }
      };

      let trackIndex = 0;
      pc.ontrack = (ev) => {
        if (loopbackPc !== pc) return;
        const stream = ev.streams && ev.streams[0];
        const streamId = stream ? stream.id : '';
        const isLocal =
          res.localStreamId && streamId
            ? streamId === res.localStreamId
            : res.remoteStreamId && streamId === res.remoteStreamId
              ? false
              : uiState.hasLocalVideo && trackIndex === 0;
        trackIndex += 1;

        if (isLocal) {
          loopbackLocalStream = stream || new MediaStream([ev.track]);
          if (localVideoEl) {
            localVideoEl.muted = true;
            localVideoEl.srcObject = loopbackLocalStream;
            localVideoEl.play().catch(() => {});
          }
        } else {
          loopbackRemoteStream = stream || new MediaStream([ev.track]);
          if (remoteVideoEl) {
            // Audio already plays continuously inside offscreen.html so tab changes never interrupt it.
            remoteVideoEl.muted = true;
            remoteVideoEl.srcObject = loopbackRemoteStream;
            remoteVideoEl.play().catch(() => {});
          }
        }
        updateCallPreviewsUI();
      };

      await pc.setRemoteDescription(new RTCSessionDescription(res.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendPeerCmd('LOOPBACK_ANSWER', {
        uiSessionId,
        sdp: { type: answer.type, sdp: answer.sdp },
      });
    } catch (_err) {
      stopLoopbackStreamsAndPc();
    } finally {
      loopbackNegotiating = false;
      updateCallPreviewsUI();
    }
  }

  // --- Call UI Rendering ---

  function renderStateBadges(containerEl, { micMuted, camOff }) {
    if (!containerEl) return;
    containerEl.textContent = '';
    if (micMuted) {
      const micTag = document.createElement('span');
      micTag.className = 'state-pill';
      micTag.textContent = 'Muted';
      containerEl.appendChild(micTag);
    }
    if (camOff) {
      const camTag = document.createElement('span');
      camTag.className = 'state-pill';
      camTag.textContent = 'No Cam';
      containerEl.appendChild(camTag);
    }
  }

  function updateCallPreviewsUI() {
    if (localVideoEl) localVideoEl.muted = true;
    if (remoteVideoEl) remoteVideoEl.muted = true;

    // Local preview tile
    if (!uiState.callActive) {
      if (localVideoEl && localVideoEl.srcObject) localVideoEl.srcObject = null;
      localVideoTileEl.classList.remove('is-active');
      localVideoPlaceholderEl.classList.remove('hidden');
      localVideoPlaceholderEl.textContent = 'Me (Muted)';
      renderStateBadges(localStateBadgesEl, { micMuted: false, camOff: false });
    } else {
      localVideoTileEl.classList.add('is-active');
      if (!uiState.hasLocalVideo) {
        localVideoPlaceholderEl.classList.remove('hidden');
        localVideoPlaceholderEl.textContent = 'Voice Only';
      } else if (uiState.isCamOff) {
        localVideoPlaceholderEl.classList.remove('hidden');
        localVideoPlaceholderEl.textContent = 'Cam Off';
      } else if (loopbackLocalStream && localVideoEl && localVideoEl.srcObject === loopbackLocalStream) {
        localVideoPlaceholderEl.classList.add('hidden');
      } else {
        localVideoPlaceholderEl.classList.remove('hidden');
        localVideoPlaceholderEl.textContent = 'Camera Active';
      }
      renderStateBadges(localStateBadgesEl, {
        micMuted: Boolean(uiState.isMicMuted),
        camOff: !uiState.hasLocalVideo || Boolean(uiState.isCamOff),
      });
    }

    // Remote preview tile
    if (!uiState.hasRemoteCallEntry) {
      if (remoteVideoEl && remoteVideoEl.srcObject) remoteVideoEl.srcObject = null;
      remoteVideoTileEl.classList.remove('is-active');
      remoteVideoLabelEl.textContent = 'Partner';
      remoteVideoPlaceholderEl.classList.remove('hidden');
      remoteVideoPlaceholderEl.textContent = uiState.callActive ? 'Calling...' : 'Partner';
      renderStateBadges(remoteStateBadgesEl, { micMuted: false, camOff: false });
    } else {
      const peerLabel = uiState.remotePeerName || 'Partner';
      remoteVideoLabelEl.textContent = peerLabel;
      remoteVideoTileEl.classList.add('is-active');
      const rState = uiState.remoteState || { micMuted: false, camOff: false };

      if (!uiState.hasRemoteStream) {
        if (remoteVideoEl && remoteVideoEl.srcObject) remoteVideoEl.srcObject = null;
        remoteVideoPlaceholderEl.classList.remove('hidden');
        remoteVideoPlaceholderEl.textContent = 'Connecting...';
      } else if (!uiState.hasRemoteVideo) {
        if (remoteVideoEl && remoteVideoEl.srcObject) remoteVideoEl.srcObject = null;
        remoteVideoPlaceholderEl.classList.remove('hidden');
        remoteVideoPlaceholderEl.textContent = `${peerLabel} (Voice)`;
      } else if (rState.camOff) {
        remoteVideoPlaceholderEl.classList.remove('hidden');
        remoteVideoPlaceholderEl.textContent = 'Cam Off';
      } else if (loopbackRemoteStream && remoteVideoEl && remoteVideoEl.srcObject === loopbackRemoteStream) {
        remoteVideoPlaceholderEl.classList.add('hidden');
      } else {
        remoteVideoPlaceholderEl.classList.remove('hidden');
        remoteVideoPlaceholderEl.textContent = `${peerLabel} (Video)`;
      }
      renderStateBadges(remoteStateBadgesEl, {
        micMuted: Boolean(rState.micMuted),
        camOff: !uiState.hasRemoteVideo || Boolean(rState.camOff),
      });
    }
  }

  function updateCallControlsUI() {
    const hasOpenPeers = (uiState.peerCount || 0) > 0;
    const isInCall = Boolean(uiState.callActive || uiState.shouldMaintainCall);
    const hasAudio = Boolean(uiState.hasLocalAudio);
    const hasVideo = Boolean(uiState.hasLocalVideo);

    if (isInCall) {
      callToggleLabelEl.textContent = 'Hangup';
      callToggleBtn.className = 'btn btn-danger btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = Boolean(uiState.isCallTransitioning);
      callToggleBtn.title = 'End voice and video call';
    } else if (uiState.pendingIncomingCall) {
      callToggleLabelEl.textContent = 'Answer';
      callToggleBtn.className = 'btn btn-primary btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = Boolean(uiState.isCallTransitioning);
      callToggleBtn.title = 'Answer incoming call';
    } else {
      callToggleLabelEl.textContent = 'Call';
      callToggleBtn.className = 'btn btn-primary btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = Boolean(uiState.isCallTransitioning);
      callToggleBtn.title = hasOpenPeers
        ? 'Start P2P voice & video call with connected peer'
        : 'Connect with a peer in a room to start a call';
    }

    muteMicBtn.disabled = !uiState.callActive || !hasAudio;
    muteMicBtn.setAttribute('aria-pressed', String(uiState.callActive && uiState.isMicMuted));
    muteMicBtn.classList.toggle('btn-toggle-active', uiState.callActive && uiState.isMicMuted);
    muteMicLabelEl.textContent = !uiState.callActive
      ? 'Mic'
      : !hasAudio
        ? 'No Mic'
        : uiState.isMicMuted
          ? 'Muted'
          : 'Mic';

    toggleCamBtn.disabled = !uiState.callActive || !hasVideo;
    toggleCamBtn.setAttribute('aria-pressed', String(uiState.callActive && uiState.isCamOff));
    toggleCamBtn.classList.toggle('btn-toggle-active', uiState.callActive && uiState.isCamOff);
    toggleCamLabelEl.textContent = !uiState.callActive
      ? 'Cam'
      : !hasVideo
        ? 'No Cam'
        : uiState.isCamOff
          ? 'Cam Off'
          : 'Cam';

    // Incoming bar
    if (uiState.pendingIncomingCall) {
      incomingCallTextEl.textContent = `Incoming call from ${uiState.pendingIncomingPeerName || 'Peer'}…`;
      incomingCallBarEl.classList.remove('hidden');
    } else {
      incomingCallBarEl.classList.add('hidden');
    }

    // Status pill
    if (callStatusTextEl) {
      const cs = uiState.callStatus || { text: 'Idle', tone: 'idle' };
      callStatusTextEl.className = 'call-status-pill';
      callStatusTextEl.textContent = cs.text || 'Idle';
      if (cs.tone === 'live') callStatusTextEl.classList.add('is-live');
      else if (cs.tone === 'ringing') callStatusTextEl.classList.add('is-ringing');
    }
  }

  // --- Chat & Receipt Rendering ---

  function updateChatSoundBtnUI() {
    if (!chatSoundBtn) return;
    chatSoundBtn.classList.toggle('is-muted', isChatSoundMuted);
    chatSoundBtn.setAttribute('aria-pressed', String(isChatSoundMuted));
    const title = isChatSoundMuted ? 'Unmute message notification sounds' : 'Mute message notification sounds';
    chatSoundBtn.title = title;
    chatSoundBtn.setAttribute('aria-label', title);
    const bellOn = chatSoundBtn.querySelector('.bell-icon-on');
    const bellOff = chatSoundBtn.querySelector('.bell-icon-off');
    if (bellOn) bellOn.classList.toggle('hidden', isChatSoundMuted);
    if (bellOff) bellOff.classList.toggle('hidden', !isChatSoundMuted);
  }

  function updateReceiptsFromIds(latestOutgoingId, latestSeenOutgoingId) {
    if (sentReceiptEl && sentReceiptEl.parentElement) sentReceiptEl.remove();
    if (seenReceiptEl && seenReceiptEl.parentElement) seenReceiptEl.remove();

    if (latestSeenOutgoingId && outgoingMessageRows.has(latestSeenOutgoingId)) {
      const seenRow = outgoingMessageRows.get(latestSeenOutgoingId);
      if (seenRow && document.contains(seenRow)) {
        if (!seenReceiptEl) {
          seenReceiptEl = document.createElement('div');
          seenReceiptEl.className = 'chat-seen-label';
          seenReceiptEl.textContent = 'Seen';
        }
        seenRow.appendChild(seenReceiptEl);
      }
    }

    if (latestOutgoingId && latestOutgoingId !== latestSeenOutgoingId && outgoingMessageRows.has(latestOutgoingId)) {
      const latestIdx = outgoingMessageOrder.indexOf(latestOutgoingId);
      const seenIdx = latestSeenOutgoingId ? outgoingMessageOrder.indexOf(latestSeenOutgoingId) : -1;
      if (latestIdx > seenIdx) {
        const sentRow = outgoingMessageRows.get(latestOutgoingId);
        if (sentRow && document.contains(sentRow)) {
          if (!sentReceiptEl) {
            sentReceiptEl = document.createElement('div');
            sentReceiptEl.className = 'chat-seen-label chat-sent-label';
            sentReceiptEl.textContent = 'Sent';
          }
          sentRow.appendChild(sentReceiptEl);
        }
      }
    }
  }

  function setChatRowGifData(messageId, dataUrl, altText) {
    const row = Array.from(chatMessagesEl.querySelectorAll('.chat-bubble-row')).find(
      (candidate) => candidate.dataset.messageId === messageId
    );
    if (!row) return;
    const bubble = row.querySelector('.chat-bubble');
    if (!bubble) return;
    let img = bubble.querySelector('.chat-gif-img');
    if (!img) {
      bubble.replaceChildren();
      bubble.classList.add('has-gif');
      img = document.createElement('img');
      img.className = 'chat-gif-img';
      bubble.appendChild(img);
    }
    img.alt = altText || 'GIF';
    img.src = dataUrl;
  }

  function appendHistoryItem(item) {
    if (!item || typeof item !== 'object') return;
    const kind = item.kind || item.type || '';
    const itemKey = item.id ? `${kind}:${item.id}` : null;
    if (itemKey && renderedItemKeys.has(itemKey)) {
      return;
    }
    if (itemKey) renderedItemKeys.add(itemKey);

    if (chatEmptyStateEl) chatEmptyStateEl.classList.add('hidden');
    const wasNearBottom = chatMessagesEl.scrollHeight - chatMessagesEl.scrollTop - chatMessagesEl.clientHeight <= 140;

    if (kind === 'system') {
      const el = document.createElement('div');
      el.className = 'chat-system';
      el.textContent = item.text || '';
      chatMessagesEl.appendChild(el);
    } else if (kind === 'toast') {
      const el = document.createElement('div');
      el.className = 'chat-system chat-toast';
      el.textContent = `Switched video to: ${String(item.title || '').slice(0, 160)}`;
      chatMessagesEl.appendChild(el);
    } else if (kind === 'share') {
      const card = document.createElement('div');
      card.className = 'chat-share-card';
      const label = document.createElement('span');
      label.className = 'chat-share-label';
      const timeLabel =
        typeof item.currentTime === 'number' && item.currentTime > 0 ? ` (${formatDuration(item.currentTime)})` : '';
      label.textContent = `${item.senderName || 'Peer'}: ${item.title || item.url}${timeLabel}`;
      label.title = item.url || '';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-primary btn-xxs';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => {
        if (!isInjectableUrl(item.url)) return;
        sendPeerCmd('NAVIGATE_TO_URL', { url: item.url });
      });

      card.appendChild(label);
      card.appendChild(openBtn);
      chatMessagesEl.appendChild(card);
    } else if (kind === 'chat') {
      const gif = item.gifId ? getCuratedGif(item.gifId) : null;
      const gifSrc =
        typeof item.gifDataUrl === 'string' && item.gifDataUrl.startsWith('data:image/')
          ? item.gifDataUrl
          : gif
            ? gif.src
            : '';
      const rawText = typeof item.text === 'string' ? item.text.trim() : '';
      const captionText = gifSrc && rawText === '[GIF]' ? '' : rawText;

      const row = document.createElement('div');
      row.className = `chat-bubble-row ${item.isSelf ? 'is-self' : 'is-peer'}`;
      if (item.id) row.dataset.messageId = item.id;

      const meta = document.createElement('div');
      meta.className = 'chat-meta';
      const authorSpan = document.createElement('span');
      authorSpan.className = 'chat-author';
      authorSpan.textContent = item.isSelf ? 'You' : item.author || 'Peer';
      const timeSpan = document.createElement('span');
      timeSpan.textContent = formatClockTime(item.timestamp);
      meta.appendChild(authorSpan);
      meta.appendChild(timeSpan);

      const bubble = document.createElement('div');
      bubble.className = gifSrc ? 'chat-bubble has-gif' : 'chat-bubble';
      if (gifSrc) {
        const img = document.createElement('img');
        img.className = 'chat-gif-img';
        img.alt = (gif && gif.alt) || item.gifAlt || 'GIF';
        img.src = gifSrc;
        img.addEventListener('load', () => {
          if (chatMessagesEl.scrollHeight - chatMessagesEl.scrollTop - chatMessagesEl.clientHeight <= 240) {
            chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
          }
        });
        bubble.appendChild(img);
        if (captionText) {
          const capEl = document.createElement('div');
          capEl.className = 'chat-gif-caption';
          capEl.textContent = captionText;
          bubble.appendChild(capEl);
        }
      } else {
        bubble.textContent = captionText || '';
      }

      row.appendChild(meta);
      row.appendChild(bubble);
      chatMessagesEl.appendChild(row);

      if (item.isSelf && item.id) {
        if (!outgoingMessageRows.has(item.id)) {
          outgoingMessageOrder.push(item.id);
        }
        outgoingMessageRows.set(item.id, row);
      }
    }

    if (wasNearBottom) {
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }
  }

  function hydrateChatHistory(history, latestOutgoingId, latestSeenOutgoingId) {
    if (!Array.isArray(history)) return;
    for (const item of history) {
      appendHistoryItem(item);
    }
    updateReceiptsFromIds(latestOutgoingId, latestSeenOutgoingId);
  }

  // --- GIF Picker ---

  function hideGifPicker() {
    if (gifPickerPanelEl) gifPickerPanelEl.classList.add('hidden');
    if (gifPickerBtn) gifPickerBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleGifPicker() {
    if (!gifPickerPanelEl || !gifPickerBtn) return;
    const isHidden = gifPickerPanelEl.classList.contains('hidden');
    if (isHidden) {
      if ((uiState.peerCount || 0) === 0) {
        showAlert('Connect with at least one peer before sending GIFs.', 'info');
        return;
      }
      gifPickerPanelEl.classList.remove('hidden');
      gifPickerBtn.setAttribute('aria-expanded', 'true');
    } else {
      hideGifPicker();
    }
  }

  // --- Apply Master Snapshot from Peer Engine ---

  function applySnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const prevVersion = uiState.callMediaVersion;
    uiState = { ...uiState, ...snapshot };

    // Status badge
    if (uiState.statusBadge) {
      setStatusBadge(uiState.statusBadge.tone, uiState.statusBadge.label);
    }

    // Lobby vs Active Room view
    if (uiState.inRoom && uiState.roomId && uiState.role) {
      roomLobbyEl.classList.add('hidden');
      roomActiveEl.classList.remove('hidden');
      roomRoleBadgeEl.textContent = uiState.role === 'host' ? 'Host' : 'Guest';
      activeRoomIdEl.textContent = uiState.roomId;

      const openCount = uiState.peerCount || 0;
      if (uiState.role === 'host') {
        peerCountLabelEl.textContent = openCount === 1 ? '1 peer' : `${openCount} peers`;
      } else {
        const totalPeers = Math.max(1, (uiState.peerNames || []).length);
        peerCountLabelEl.textContent = totalPeers === 1 ? '1 peer' : `${totalPeers} peers`;
      }
      if (openCount > 0 && !hasAutoCollapsedOnConnect) {
        hasAutoCollapsedOnConnect = true;
        setToolsExpanded(false);
      }
    } else {
      hasAutoCollapsedOnConnect = false;
      roomActiveEl.classList.add('hidden');
      roomLobbyEl.classList.remove('hidden');
      setToolsExpanded(true);
    }

    // Lobby busy state
    const busy = Boolean(uiState.roomBusy);
    createRoomBtn.disabled = busy;
    joinRoomBtn.disabled = busy;
    roomIdInput.disabled = busy;

    // Tools summary & sync activity
    updateToolsSummaryText();
    if (syncActivityTextEl && typeof uiState.syncActivityText === 'string') {
      syncActivityTextEl.textContent = uiState.syncActivityText;
    }

    // Alert banner
    if (uiState.alertState && uiState.alertState.message) {
      showAlert(uiState.alertState.message, uiState.alertState.tone || 'error');
    } else {
      hideAlert();
    }

    // Tab video pill
    if (uiState.tabVideoState) {
      updateTabPillUI(uiState.tabVideoState);
    }

    // Chat composer
    const canChat = (uiState.peerCount || 0) > 0;
    if (gifPickerBtn) gifPickerBtn.disabled = !canChat;
    if (!canChat) hideGifPicker();
    chatInput.disabled = !canChat;
    chatSendBtn.disabled = !canChat;
    chatInput.placeholder = canChat
      ? 'Message...'
      : uiState.role === 'host'
        ? 'Waiting for peer...'
        : 'Connect to chat...';

    // Calls & Loopback Video Preview
    updateCallControlsUI();
    updateCallPreviewsUI();
    notifyHostDockRoomState();

    if (
      uiState.callMediaVersion !== prevVersion ||
      ((uiState.callActive && uiState.hasLocalVideo) || (uiState.hasRemoteStream && uiState.hasRemoteVideo)) &&
        !loopbackPc
    ) {
      ensureVideoLoopback();
    } else if (!uiState.callActive && !uiState.hasRemoteStream && loopbackPc) {
      ensureVideoLoopback();
    }
  }

  // --- Action Handlers ---

  async function handleCallToggleClick() {
    if (uiState.isCallTransitioning) return;
    if (uiState.callActive || uiState.shouldMaintainCall) {
      await sendPeerCmd('START_CALL'); // Engine toggles Hangup
      return;
    }
    if (uiState.pendingIncomingCall) {
      await ensureMediaPermissionPromptIfNeeded();
      await sendPeerCmd('ANSWER_CALL');
      return;
    }
    await ensureMediaPermissionPromptIfNeeded();
    await sendPeerCmd('START_CALL');
  }

  async function handleAnswerCallClick() {
    await ensureMediaPermissionPromptIfNeeded();
    await sendPeerCmd('ANSWER_CALL');
  }

  async function copyActiveRoomId() {
    if (!uiState.roomId) return;
    try {
      await navigator.clipboard.writeText(uiState.roomId);
      copyRoomBtn.textContent = 'Copied!';
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyRoomBtn.textContent = 'Copy';
        copyResetTimer = null;
      }, 1600);
    } catch (_err) {
      showAlert('Clipboard write failed. Copy the Room ID manually.');
    }
  }

  // --- Event Listeners ---

  hideDrawerBtn.addEventListener('click', () => {
    if (isEmbeddedInDrawer) {
      try {
        window.parent.postMessage({ type: 'WT_CLOSE_DRAWER' }, '*');
      } catch (_err) {}
      chrome.runtime.sendMessage({ type: 'WT_CLOSE_DRAWER' }).catch(() => {});
      return;
    }
    try {
      window.close();
    } catch (_err) {}
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && gifPickerPanelEl && !gifPickerPanelEl.classList.contains('hidden')) {
      hideGifPicker();
      return;
    }
    if (
      isEmbeddedInDrawer &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.code === 'KeyW' || String(event.key || '').toLowerCase() === 'w')
    ) {
      event.preventDefault();
      postToParentDrawer({ type: 'WT_TOGGLE_DRAWER' });
    }
  });

  toggleToolsBtn.addEventListener('click', () => {
    setToolsExpanded(toolsBodyEl.classList.contains('hidden'));
  });
  toolsToggleBar.addEventListener('click', () => {
    setToolsExpanded(toolsBodyEl.classList.contains('hidden'));
  });

  toggleSettingsBtn.addEventListener('click', toggleSettingsPanel);
  settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveTurnSettingsFromInputs();
  });
  clearTurnBtn.addEventListener('click', clearTurnSettings);

  autoSyncToggle.addEventListener('change', () => {
    isAutoSyncEnabled = Boolean(autoSyncToggle.checked);
    chrome.storage.local.set({ [STORAGE_KEY_AUTO_SYNC]: isAutoSyncEnabled }).catch(() => {});
    sendPeerCmd('UPDATE_CONFIG', { isAutoSyncEnabled });
  });

  shareVideoBtn.addEventListener('click', () => sendPeerCmd('SHARE_VIDEO'));
  syncNowBtn.addEventListener('click', () => sendPeerCmd('SYNC_NOW'));
  refreshTabBtn.addEventListener('click', () => sendPeerCmd('REFRESH_TAB'));
  alertDismissBtn.addEventListener('click', () => {
    hideAlert();
    sendPeerCmd('DISMISS_ALERT');
  });

  emojiBarEl.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('.emoji-btn') : null;
    if (!btn) return;
    const emoji = btn.getAttribute('data-emoji') || btn.textContent;
    if (emoji) sendPeerCmd('SEND_EMOJI', { emoji });
  });

  grantMediaBtn.addEventListener('click', openPermissionsPage);
  callToggleBtn.addEventListener('click', handleCallToggleClick);
  muteMicBtn.addEventListener('click', () => sendPeerCmd('TOGGLE_MIC'));
  toggleCamBtn.addEventListener('click', () => sendPeerCmd('TOGGLE_CAM'));
  answerCallBtn.addEventListener('click', handleAnswerCallClick);
  declineCallBtn.addEventListener('click', () => sendPeerCmd('DECLINE_CALL'));

  createRoomBtn.addEventListener('click', () => {
    persistDisplayName(displayNameInput.value);
    sendPeerCmd('CREATE_ROOM');
  });

  joinRoomForm.addEventListener('submit', (event) => {
    event.preventDefault();
    persistDisplayName(displayNameInput.value);
    sendPeerCmd('JOIN_ROOM', { roomId: roomIdInput.value });
  });

  leaveRoomBtn.addEventListener('click', () => sendPeerCmd('LEAVE_ROOM'));
  copyRoomBtn.addEventListener('click', copyActiveRoomId);

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    chatInput.value = '';
    sendPeerCmd('SEND_CHAT', { text });
  });

  if (chatSoundBtn) {
    chatSoundBtn.addEventListener('click', () => {
      isChatSoundMuted = !isChatSoundMuted;
      updateChatSoundBtnUI();
      chrome.storage.local.set({ [STORAGE_KEY_CHAT_SOUND_MUTED]: isChatSoundMuted }).catch(() => {});
      sendPeerCmd('UPDATE_CONFIG', { isChatSoundMuted });
    });
  }

  if (gifPickerBtn) {
    gifPickerBtn.addEventListener('click', toggleGifPicker);
  }
  if (gifPickerPanelEl) {
    gifPickerPanelEl.addEventListener('click', (event) => {
      const option = event.target && event.target.closest ? event.target.closest('[data-gif-id]') : null;
      if (!option) return;
      const gifId = option.getAttribute('data-gif-id');
      hideGifPicker();
      sendPeerCmd('SEND_GIF', { gifId });
      if (chatInput && !chatInput.disabled) chatInput.focus();
    });
  }

  displayNameInput.addEventListener('change', () => persistDisplayName(displayNameInput.value));
  displayNameInput.addEventListener('blur', () => persistDisplayName(displayNameInput.value));

  // --- Typing Focus Lock (keeps Netflix/YouTube hotkeys muted while user types in drawer) ---

  function isTextEntryElement(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === 'TEXTAREA') return !el.disabled && !el.readOnly;
    if (el.tagName === 'INPUT') {
      if (el.disabled || el.readOnly) return false;
      const type = String(el.type || 'text').toLowerCase();
      return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color', 'hidden'].includes(
        type
      );
    }
    return false;
  }

  function reportDrawerTypingState(active) {
    if (!isEmbeddedInDrawer) return;
    const next = Boolean(active) && !isDrawerCollapsed;
    if (next === lastReportedTypingActive) return;
    lastReportedTypingActive = next;
    postToParentDrawer({ type: 'DRAWER_TYPING_STATE', active: next });
  }

  document.addEventListener('pointerdown', (event) => {
    if (isTextEntryElement(event.target)) {
      lastFocusedTextEntryEl = event.target;
      reportDrawerTypingState(true);
    }
  });

  document.addEventListener('focusin', (event) => {
    if (typingFocusOutTimer) {
      clearTimeout(typingFocusOutTimer);
      typingFocusOutTimer = null;
    }
    if (isTextEntryElement(event.target)) {
      lastFocusedTextEntryEl = event.target;
      reportDrawerTypingState(true);
    }
  });

  document.addEventListener('focusout', () => {
    if (typingFocusOutTimer) clearTimeout(typingFocusOutTimer);
    typingFocusOutTimer = setTimeout(() => {
      typingFocusOutTimer = null;
      const activeEl = document.activeElement;
      if (isTextEntryElement(activeEl)) {
        lastFocusedTextEntryEl = activeEl;
        reportDrawerTypingState(true);
      }
    }, 40);
  });

  window.addEventListener('focus', () => {
    if (isTextEntryElement(document.activeElement)) {
      lastFocusedTextEntryEl = document.activeElement;
      reportDrawerTypingState(true);
    }
  });

  // --- Sarvam Live Translation ---

  function setTranslationStatus(text, tone) {
    if (!translationStatusEl) return;
    translationStatusEl.textContent = text;
    translationStatusEl.classList.remove('is-active', 'is-error');
    if (tone === 'active') translationStatusEl.classList.add('is-active');
    else if (tone === 'error') translationStatusEl.classList.add('is-error');
  }

  function listeningStatusText() {
    const labels = {
      'te-IN': 'Telugu',
      'kn-IN': 'Kannada',
      'hi-IN': 'Hindi',
      auto: 'auto-detected speech',
    };
    const label = labels[sourceLangSelect.value] || sourceLangSelect.value || 'speech';
    return `Listening (${label})…`;
  }

  translateToggle.addEventListener('change', async () => {
    isTranslating = translateToggle.checked;
    if (isTranslating) {
      const apiKey = sarvamApiKeyInput.value.trim();
      if (!apiKey) {
        setTranslationStatus('Enter a Sarvam API key to enable live translation.', 'error');
        showAlert('Please enter a Sarvam API key to enable live translation.');
        translateToggle.checked = false;
        isTranslating = false;
        return;
      }
      persistSarvamApiKey(apiKey);
      setTranslationStatus('Connecting…', 'active');
      const result = await chrome.runtime.sendMessage({
        type: 'START_TRANSLATION',
        config: { sourceLang: sourceLangSelect.value, targetLang: targetLangSelect.value, apiKey },
      });
      if (!result?.ok) {
        const errorText = result?.error || 'Failed to start live translation.';
        setTranslationStatus(errorText, 'error');
        showAlert(errorText);
        translateToggle.checked = false;
        isTranslating = false;
      }
    } else {
      await chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' });
      sendToActiveTab({ type: 'CLEAR_CAPTION' });
      setTranslationStatus('Off');
    }
  });

  sourceLangSelect.addEventListener('change', () => {
    if (isTranslating) {
      chrome.runtime
        .sendMessage({ type: 'UPDATE_TRANSLATION_CONFIG', config: { sourceLang: sourceLangSelect.value } })
        .catch(() => {});
    }
  });
  targetLangSelect.addEventListener('change', () => {
    if (isTranslating) {
      chrome.runtime
        .sendMessage({ type: 'UPDATE_TRANSLATION_CONFIG', config: { targetLang: targetLangSelect.value } })
        .catch(() => {});
    }
  });
  sarvamApiKeyInput.addEventListener('change', () => persistSarvamApiKey(sarvamApiKeyInput.value));
  sarvamApiKeyInput.addEventListener('blur', () => persistSarvamApiKey(sarvamApiKeyInput.value));

  // --- Parent Drawer & Chrome Runtime Listeners ---

  window.addEventListener('message', (event) => {
    if (!isEmbeddedInDrawer || event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== 'wt-drawer-host') return;

    if (data.type === 'DRAWER_STATE') {
      isDrawerCollapsed = Boolean(data.collapsed);
      if (isDrawerCollapsed) {
        if (typingFocusOutTimer) {
          clearTimeout(typingFocusOutTimer);
          typingFocusOutTimer = null;
        }
        lastFocusedTextEntryEl = null;
        lastReportedTypingActive = false;
      } else {
        if (isTextEntryElement(document.activeElement)) {
          lastFocusedTextEntryEl = document.activeElement;
          reportDrawerTypingState(true);
        }
        ensureVideoLoopback();
      }
      notifyHostDockRoomState();
      reportUiVisibility();
      return;
    }

    if (data.type === 'HOST_TYPING_UNLOCKED') {
      if (typingFocusOutTimer) {
        clearTimeout(typingFocusOutTimer);
        typingFocusOutTimer = null;
      }
      lastFocusedTextEntryEl = null;
      lastReportedTypingActive = false;
      return;
    }

    if (data.type === 'RESTORE_INPUT_FOCUS') {
      if (
        !isDrawerCollapsed &&
        lastFocusedTextEntryEl &&
        document.contains(lastFocusedTextEntryEl) &&
        !lastFocusedTextEntryEl.disabled
      ) {
        try {
          lastFocusedTextEntryEl.focus({ preventScroll: true });
        } catch (_err) {
          lastFocusedTextEntryEl.focus();
        }
      }
      return;
    }

    if (data.type === 'WT_LEAVE_ROOM') {
      sendPeerCmd('LEAVE_ROOM');
      return;
    }
    if (data.type === 'WT_ANSWER_INCOMING_CALL') {
      handleAnswerCallClick();
      return;
    }
    if (data.type === 'WT_DECLINE_INCOMING_CALL') {
      sendPeerCmd('DECLINE_CALL');
      return;
    }
    if (data.type === 'FOCUS_ROOM_LOBBY') {
      setToolsExpanded(true);
      if (!uiState.roomId && roomIdInput) roomIdInput.focus();
      return;
    }
    if (data.type === 'WT_COPY_INVITE' && typeof data.text === 'string') {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(data.text).catch(() => {});
      }
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.fromPeerEngine) {
      if (message.type === 'PEER_STATE_SYNC' && message.state) {
        applySnapshot(message.state);
      } else if (message.type === 'PEER_CHAT_RESET') {
        renderedItemKeys.clear();
        outgoingMessageOrder.length = 0;
        outgoingMessageRows.clear();
        if (sentReceiptEl && sentReceiptEl.parentElement) sentReceiptEl.remove();
        if (seenReceiptEl && seenReceiptEl.parentElement) seenReceiptEl.remove();
        sentReceiptEl = null;
        seenReceiptEl = null;
        for (const child of Array.from(chatMessagesEl.children)) {
          if (child !== chatEmptyStateEl) {
            child.remove();
          }
        }
        if (chatEmptyStateEl) chatEmptyStateEl.classList.remove('hidden');
      } else if (message.type === 'PEER_CHAT_ITEM' && message.item) {
        appendHistoryItem(message.item);
        updateReceiptsFromIds(message.latestOutgoingId, message.latestSeenOutgoingId);
      } else if (message.type === 'PEER_CHAT_GIF_UPDATED' && message.id && message.gifDataUrl) {
        setChatRowGifData(message.id, message.gifDataUrl, message.gifAlt);
      } else if (message.type === 'PEER_SEEN_UPDATE') {
        updateReceiptsFromIds(message.latestOutgoingId, message.latestSeenOutgoingId);
      } else if (message.type === 'PEER_ALERT') {
        if (message.alertState && message.alertState.message) {
          showAlert(message.alertState.message, message.alertState.tone || 'error');
        } else {
          hideAlert();
        }
      } else if (message.type === 'PEER_SYNC_ACTIVITY' && syncActivityTextEl) {
        syncActivityTextEl.textContent = message.syncActivityText || '';
      } else if (message.type === 'PEER_TAB_VIDEO_STATUS' && message.tabVideoState) {
        updateTabPillUI(message.tabVideoState);
      } else if (message.type === 'PEER_LOOPBACK_ICE' && loopbackPc && loopbackUiSessionId === message.uiSessionId) {
        if (message.candidate) {
          loopbackPc.addIceCandidate(new RTCIceCandidate(message.candidate)).catch(() => {});
        }
      }
      return false;
    }

    if (message.type === 'MEDIA_PERMISSIONS_UPDATED') {
      refreshMediaPermissionsUI();
      return false;
    }

    if (message.type === 'WT_ANSWER_INCOMING_CALL' || message.type === 'WT_DECLINE_INCOMING_CALL') {
      const expectedTabId = getTargetTabId();
      if (typeof message.tabId === 'number' && typeof expectedTabId === 'number' && message.tabId !== expectedTabId) {
        return false;
      }
      if (message.type === 'WT_ANSWER_INCOMING_CALL') handleAnswerCallClick();
      else sendPeerCmd('DECLINE_CALL');
      return false;
    }

    if (message.type === 'TRANSLATION_STATUS') {
      if (!isTranslating) return false;
      if (message.status === 'connected') {
        setTranslationStatus(listeningStatusText(), 'active');
      } else if (message.status === 'no_audio') {
        const hint =
          message.reason === 'track_muted'
            ? 'Tab audio muted — unmute video/tab.'
            : message.reason === 'silent_frames'
              ? 'Tab audio is silent — play/unmute video.'
              : 'Connected · waiting for tab audio…';
        setTranslationStatus(hint, 'active');
      } else if (message.status === 'audio_active') {
        setTranslationStatus(`Audio active · ${listeningStatusText()}`, 'active');
      } else if (message.status === 'session_begin') {
        setTranslationStatus(`Sarvam ready · ${listeningStatusText()}`, 'active');
      } else if (message.status === 'hearing') {
        const heard = typeof message.text === 'string' ? message.text.trim() : '';
        const snippet = heard.length > 32 ? `${heard.slice(0, 32)}…` : heard;
        if (snippet) setTranslationStatus(`Heard · ${snippet}`, 'active');
      } else if (message.status === 'disconnected') {
        const reasonSuffix = message.reason ? `: ${message.reason}` : '';
        setTranslationStatus(
          `Sarvam stream disconnected (code ${message.code ?? '—'}${reasonSuffix}). Toggle Live Translate to retry.`,
          'error'
        );
        translateToggle.checked = false;
        isTranslating = false;
        chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' }).catch(() => {});
      }
      return false;
    }

    if (message.type === 'TRANSLATION_ERROR') {
      if (!isTranslating) return false;
      const errorText = message.error || 'Live translation failed.';
      setTranslationStatus(errorText, 'error');
      showAlert(errorText);
      translateToggle.checked = false;
      isTranslating = false;
      chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' }).catch(() => {});
      return false;
    }

    if (message.type === 'TRANSLATION_CAPTION') {
      if (!isTranslating) return false;
      const captionText = typeof message.text === 'string' ? message.text.trim() : '';
      if (!captionText) return false;
      const snippet = captionText.length > 38 ? `${captionText.slice(0, 38)}…` : captionText;
      setTranslationStatus(`Live · ${snippet}`, 'active');
      sendToActiveTab({ type: 'RENDER_CAPTION', text: captionText, original: message.original });
      return false;
    }

    return false;
  });

  document.addEventListener('visibilitychange', () => {
    reportUiVisibility();
    if (!document.hidden) {
      refreshMediaPermissionsUI();
      ensureVideoLoopback();
    }
  });

  window.addEventListener('pointerdown', () => {
    if (isUiVisibleNow()) {
      reportUiVisibility();
    }
  });

  window.addEventListener('beforeunload', () => {
    // Only clean up the drawer's local preview loopback; NEVER disconnect PeerJS,
    // clear chatHistory, or end the voice/video call inside peer-engine.js.
    stopLoopbackStreamsAndPc();
    sendPeerCmd('SET_UI_VISIBLE', { visible: false });
  });

  // --- Initialization ---

  async function initializeSidepanel() {
    if (isEmbeddedInDrawer) {
      postToParentDrawer({ type: 'IFRAME_READY' });
    }
    await loadSavedProfile();
    await resolveHostTabContext();
    await refreshMediaPermissionsUI();
    if (isEmbeddedInDrawer) {
      postToParentDrawer({ type: 'IFRAME_READY' });
    }

    const res = await sendPeerCmd('GET_SNAPSHOT');
    if (res && res.ok && res.state) {
      hydrateChatHistory(res.state.chatHistory, res.state.latestOutgoingId, res.state.latestSeenOutgoingId);
      applySnapshot(res.state);
    } else {
      notifyHostDockRoomState();
    }
    reportUiVisibility();
  }

  initializeSidepanel();
})();
