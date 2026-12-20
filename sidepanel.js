/**
 * WatchTogether Live — Side Panel Controller
 * Manages PeerJS DataChannel rooms (Host/Guest), connection status, live chat,
 * and bidirectional playback sync with the active tab's content script.
 */
(() => {
  const STORAGE_KEY_NAME = 'wt_display_name';
  const STORAGE_KEY_TURN = 'wt_turn_credentials';
  const STORAGE_KEY_SARVAM_API = 'wt_sarvam_api_key';
  const STORAGE_KEY_AUTO_SYNC = 'wt_auto_sync';
  const STORAGE_KEY_CHAT_SOUND_MUTED = 'wt_chat_sound_muted';
  const GIF_CHUNK_CHARS = 12000;
  const MAX_GIF_TRANSFER_BYTES = 600 * 1024;
  const CURATED_GIFS = Object.freeze({
    'baahubali-praying': { file: 'baahubali-praying.gif', alt: 'Praying Baahubali' },
    'baahubali-shy': { file: 'baahubali-shy.gif', alt: 'Shy Baahubali' },
    'baahubali-surprised': { file: 'baahubali-surprised.gif', alt: 'Surprised Baahubali' },
    'baahubali-celebration': { file: 'baahubali-celebration.gif', alt: 'Baahubali celebration' },
    'baahubali-smile': { file: 'baahubali-smile.gif', alt: 'Smiling Baahubali' },
  });
  const GOOGLE_STUN_SERVER = { urls: 'stun:stun.l.google.com:19302' };
  const ROOM_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  const PEER_ID_REGEX = /^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/;
  const CONNECT_TIMEOUT_MS = 15000;
  const SIGNALING_RECONNECT_TIMEOUT_MS = 8000;
  const MAX_HOST_ID_RETRIES = 3;
  const MAX_REJOIN_RETRIES = 60;
  const REJOIN_RETRY_BASE_MS = 700;
  const MAX_GUEST_RECONNECT_RETRIES = 60;
  const GUEST_RECONNECT_DELAY_MS = 1500;
  const PARENT_POSTMESSAGE_TIMEOUT_MS = 1200;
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

  const chatPanelEl = document.querySelector('.chat-panel');
  const chatMessagesEl = document.getElementById('chat-messages');
  const chatEmptyStateEl = document.getElementById('chat-empty-state');
  const emojiBarEl = document.getElementById('emoji-bar');
  const chatForm = document.getElementById('chat-form');
  const gifPickerBtn = document.getElementById('gif-picker-btn');
  const gifPickerPanelEl = document.getElementById('gif-picker-panel');
  const chatInput = document.getElementById('chat-input');
  const chatSendBtn = document.getElementById('chat-send-btn');
  const chatSoundBtn = document.getElementById('chat-sound-btn');

  // Runtime State
  let peer = null;
  let role = null; // 'host' | 'guest' | null
  let currentRoomId = null;
  let activeTabId = null;
  let hostTabId = null;
  let displayName = generateDefaultName();
  let isCleaningUp = false;
  let connectTimeoutId = null;
  let reconnectTimer = null;
  let copyResetTimer = null;
  let pendingGuestConn = null;
  let roomPeerNames = [];
  let isTranslating = false;
  let isAutoSyncEnabled = true;
  let isRemoteNavigating = false;
  let remoteNavigationTimer = null;
  let isDrawerCollapsed = isEmbeddedInDrawer;
  let hasAutoCollapsedOnConnect = false;
  let parentReqCounter = 0;
  let lastSharedVideoUrl = '';

  /** @type {Map<string, (response: any) => void>} */
  const pendingParentRequests = new Map();

  /** @type {Set<string>} */
  const seenVideoEventIds = new Set();

  // Phase 2: ICE/TURN & Voice/Video Call State
  let turnSettings = {
    urls: '',
    username: '',
    credential: '',
  };
  let localStream = null;
  let isCallActive = false;
  let shouldMaintainCall = false;
  let desiredCallMicMuted = false;
  let desiredCallCamOff = false;
  let isRejoiningCall = false;
  let callReconnectTimer = null;
  let callMediaAcquireAttempts = 0;
  let hasEverConnectedInRoom = false;
  let isCallTransitioning = false;
  let isMicMuted = false;
  let isCamOff = false;
  let pendingIncomingCall = null;
  let pendingIncomingPeerName = 'Peer';
  let primaryRemotePeerId = null;
  let ringtoneCtx = null;
  let ringtoneTimer = null;

  /** @type {Map<string, { conn: any, name: string, announced: boolean }>} */
  const connections = new Map();

  /** @type {Map<string, { call: any, remoteStream: MediaStream | null, peerName: string }>} */
  const mediaCalls = new Map();

  /** @type {Map<string, { micMuted: boolean, camOff: boolean }>} */
  const remoteMediaStates = new Map();

  /** @type {Map<string, HTMLAudioElement>} */
  const extraAudioEls = new Map();

  // Chat Seen Receipts State
  let latestSeenOutgoingIndex = -1;
  let latestIncomingMessageId = null;
  let isChatSoundMuted = false;
  let seenReceiptEl = null;
  let sentReceiptEl = null;
  let ringtoneAudioEl = null;
  const outgoingMessageOrder = [];
  /** @type {Map<string, HTMLElement>} */
  const outgoingMessageRows = new Map();
  /** @type {Map<string, { id: string, sourcePeerId: string }>} */
  const pendingSeenBySender = new Map();
  const pendingGifTransfers = new Map();

  function generateDefaultName() {
    const suffix = Math.floor(100 + Math.random() * 900);
    return `Viewer-${suffix}`;
  }

  function sanitizeName(value) {
    if (typeof value !== 'string') {
      return '';
    }
    return value.trim().slice(0, 24);
  }

  function generateRoomId() {
    let suffix = '';
    for (let i = 0; i < 7; i += 1) {
      const idx = Math.floor(Math.random() * ROOM_ID_ALPHABET.length);
      suffix += ROOM_ID_ALPHABET[idx];
    }
    return `wt-${suffix}`;
  }

  function formatDuration(totalSeconds) {
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
      return '0:00';
    }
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

  function showAlert(message, tone = 'error') {
    alertBannerTextEl.textContent = message;
    alertBannerEl.classList.remove('hidden', 'alert-info');
    if (tone === 'info') {
      alertBannerEl.classList.add('alert-info');
    }
  }

  function hideAlert() {
    alertBannerEl.classList.add('hidden');
    alertBannerTextEl.textContent = '';
  }

  function setStatusBadge(state, label) {
    badgeEl.className = `status-badge status-${state}`;
    badgeTextEl.textContent = label;
  }

  function setLobbyBusy(busy) {
    createRoomBtn.disabled = busy;
    joinRoomBtn.disabled = busy;
    roomIdInput.disabled = busy;
  }

  function getOpenConnections() {
    const list = [];
    for (const entry of connections.values()) {
      if (entry.conn && entry.conn.open) {
        list.push(entry);
      }
    }
    return list;
  }

  function postToParentDrawer(payload) {
    if (!isEmbeddedInDrawer) {
      return false;
    }
    try {
      window.parent.postMessage({ source: 'wt-drawer-iframe', ...payload }, '*');
      return true;
    } catch (_err) {
      return false;
    }
  }

  function notifyHostDockRoomState() {
    postToParentDrawer({
      type: 'ROOM_STATE',
      inRoom: Boolean(currentRoomId && role),
      connected: getOpenConnections().length > 0,
      roomId: currentRoomId || null,
      role: role || null,
      peerCount: getOpenConnections().length,
    });
  }

  function extractRoomIdFromInput(raw) {
    const trimmed = String(raw || '').trim();
    const match = trimmed.match(/Room ID:\s*([A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*)/i);
    return match ? match[1].trim() : trimmed;
  }

  function sendParentVideoRequest(message) {
    return new Promise((resolve) => {
      parentReqCounter += 1;
      const requestId = `wt-req-${parentReqCounter}`;
      const timer = setTimeout(() => {
        pendingParentRequests.delete(requestId);
        resolve(null);
      }, PARENT_POSTMESSAGE_TIMEOUT_MS);

      pendingParentRequests.set(requestId, (response) => {
        clearTimeout(timer);
        resolve(response);
      });

      if (!postToParentDrawer({ ...message, requestId })) {
        clearTimeout(timer);
        pendingParentRequests.delete(requestId);
        resolve(null);
      }
    });
  }

  function setToolsExpanded(expanded) {
    const isExpanded = Boolean(expanded);
    toolsBodyEl.classList.toggle('hidden', !isExpanded);
    toggleToolsBtn.setAttribute('aria-expanded', String(isExpanded));
    toolsToggleBar.setAttribute('aria-expanded', String(isExpanded));
  }

  function updateToolsSummaryText() {
    if (!toolsSummaryTextEl) {
      return;
    }
    if (!currentRoomId) {
      toolsSummaryTextEl.textContent = 'Room & Tools';
      return;
    }
    const openCount = getOpenConnections().length;
    if (role === 'host') {
      toolsSummaryTextEl.textContent = `${currentRoomId} · ${openCount === 1 ? '1 peer' : `${openCount} peers`}`;
    } else {
      toolsSummaryTextEl.textContent = `${currentRoomId} · ${openCount > 0 ? 'Connected' : 'Connecting'}`;
    }
  }

  function updatePeerCountUI() {
    const openCount = getOpenConnections().length;
    if (role === 'host') {
      peerCountLabelEl.textContent = openCount === 1 ? '1 peer' : `${openCount} peers`;
      if (openCount > 0) {
        setStatusBadge('connected', openCount === 1 ? 'Live' : `Live · ${openCount}`);
      } else {
        setStatusBadge('waiting', 'Waiting');
      }
    } else if (role === 'guest') {
      const totalPeers = Math.max(1, roomPeerNames.length);
      peerCountLabelEl.textContent = totalPeers === 1 ? '1 peer' : `${totalPeers} peers`;
      if (openCount > 0) {
        setStatusBadge('connected', 'Live');
      }
    }
    updateToolsSummaryText();
    if (openCount > 0 && !hasAutoCollapsedOnConnect) {
      hasAutoCollapsedOnConnect = true;
      setToolsExpanded(false);
    }
    updateChatComposerState();
    notifyHostDockRoomState();
  }

  function updateChatComposerState() {
    const canChat = getOpenConnections().length > 0;
    if (gifPickerBtn) {
      gifPickerBtn.disabled = !canChat;
    }
    if (!canChat) {
      hideGifPicker();
    }
    chatInput.disabled = !canChat;
    chatSendBtn.disabled = !canChat;
    chatInput.placeholder = canChat
      ? 'Message...'
      : role === 'host'
        ? 'Waiting for peer...'
        : 'Connect to chat...';
    updateCallControlsUI();
  }

  function showLobbyView() {
    hasAutoCollapsedOnConnect = false;
    roomActiveEl.classList.add('hidden');
    roomLobbyEl.classList.remove('hidden');
    setLobbyBusy(false);
    updateToolsSummaryText();
    setToolsExpanded(true);
    updateChatComposerState();
    notifyHostDockRoomState();
  }

  function showActiveRoomView() {
    roomLobbyEl.classList.add('hidden');
    roomActiveEl.classList.remove('hidden');
    roomRoleBadgeEl.textContent = role === 'host' ? 'Host' : 'Guest';
    activeRoomIdEl.textContent = currentRoomId || '—';
    syncActivityTextEl.textContent = 'Ready to sync playback';
    updatePeerCountUI();
    notifyHostDockRoomState();
  }

  function appendSystemMessage(text) {
    if (chatEmptyStateEl) {
      chatEmptyStateEl.classList.add('hidden');
    }
    const item = document.createElement('div');
    item.className = 'chat-system';
    item.textContent = text;
    chatMessagesEl.appendChild(item);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  function appendVideoSwitchToast(title) {
    if (chatEmptyStateEl) chatEmptyStateEl.classList.add('hidden');
    const item = document.createElement('div');
    item.className = 'chat-system chat-toast';
    item.textContent = `Switched video to: ${String(title || '').slice(0, 160)}`;
    chatMessagesEl.appendChild(item);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    setTimeout(() => item.remove(), 4300);
  }

  function generateMessageId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function isChatActiveAndVisible() {
    if (document.hidden) {
      return false;
    }
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      return false;
    }
    if (isEmbeddedInDrawer && isDrawerCollapsed) {
      return false;
    }
    return true;
  }

  function updateChatSoundBtnUI() {
    if (!chatSoundBtn) {
      return;
    }
    chatSoundBtn.classList.toggle('is-muted', isChatSoundMuted);
    chatSoundBtn.setAttribute('aria-pressed', String(isChatSoundMuted));
    const title = isChatSoundMuted
      ? 'Unmute message notification sounds'
      : 'Mute message notification sounds';
    chatSoundBtn.title = title;
    chatSoundBtn.setAttribute('aria-label', title);
    const bellOn = chatSoundBtn.querySelector('.bell-icon-on');
    const bellOff = chatSoundBtn.querySelector('.bell-icon-off');
    if (bellOn) bellOn.classList.toggle('hidden', isChatSoundMuted);
    if (bellOff) bellOff.classList.toggle('hidden', !isChatSoundMuted);
  }

  function playMessageSoundSynthFallback() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    try {
      const ctx = new AudioCtx();
      ctx
        .resume()
        .then(() => {
          if (ctx.state !== 'running') {
            ctx.close().catch(() => {});
            chrome.runtime.sendMessage({ type: 'PLAY_MESSAGE_SOUND' }).catch(() => {});
            return;
          }
          const now = ctx.currentTime;
          const notes = [
            { freq: 659.25, start: 0, dur: 0.12 },
            { freq: 880, start: 0.1, dur: 0.18 },
          ];
          for (const note of notes) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(note.freq, now + note.start);
            gain.gain.setValueAtTime(0.0001, now + note.start);
            gain.gain.exponentialRampToValueAtTime(0.18, now + note.start + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + note.start);
            osc.stop(now + note.start + note.dur + 0.02);
          }
          setTimeout(() => {
            ctx.close().catch(() => {});
          }, 450);
        })
        .catch(() => {
          ctx.close().catch(() => {});
          chrome.runtime.sendMessage({ type: 'PLAY_MESSAGE_SOUND' }).catch(() => {});
        });
    } catch (_err) {
      chrome.runtime.sendMessage({ type: 'PLAY_MESSAGE_SOUND' }).catch(() => {});
    }
  }

  function playMessageSound() {
    if (isChatSoundMuted) {
      return;
    }
    try {
      const notifyUrl = chrome.runtime.getURL('assets/notify.mp3');
      const audio = new Audio(notifyUrl);
      audio.volume = 0.85;
      let handledError = false;
      audio.addEventListener('error', () => {
        if (handledError) return;
        handledError = true;
        playMessageSoundSynthFallback();
      });
      audio.play().catch((err) => {
        if (handledError) return;
        handledError = true;
        if (err && err.name === 'NotAllowedError') {
          chrome.runtime.sendMessage({ type: 'PLAY_MESSAGE_SOUND' }).catch(() => {});
        } else {
          playMessageSoundSynthFallback();
        }
      });
    } catch (_err) {
      playMessageSoundSynthFallback();
    }
  }

  function sendChatSeenReceipt(conn, msgId) {
    if (!conn || !conn.open || !msgId) {
      return false;
    }
    try {
      conn.send({
        type: 'CHAT_SEEN',
        lastSeenId: msgId,
      });
      return true;
    } catch (err) {
      console.warn('[WatchTogether] Failed sending CHAT_SEEN receipt:', err);
      return false;
    }
  }

  function flushPendingSeenReceipts() {
    if (!isChatActiveAndVisible()) {
      return;
    }
    if (pendingSeenBySender.size === 0 && !latestIncomingMessageId) {
      return;
    }
    postToParentDrawer({ type: 'CHAT_CLEAR_UNREAD' });
    let sentAny = false;
    for (const [senderKey, pending] of pendingSeenBySender.entries()) {
      const targetEntry = pending.sourcePeerId ? connections.get(pending.sourcePeerId) : null;
      if (targetEntry && targetEntry.conn && targetEntry.conn.open) {
        if (sendChatSeenReceipt(targetEntry.conn, pending.id)) {
          pendingSeenBySender.delete(senderKey);
          sentAny = true;
        }
      } else {
        const openConns = getOpenConnections();
        if (openConns.length > 0) {
          broadcastToPeers({ type: 'CHAT_SEEN', lastSeenId: pending.id });
          pendingSeenBySender.delete(senderKey);
          sentAny = true;
        }
      }
    }
    if (!sentAny && latestIncomingMessageId && getOpenConnections().length > 0) {
      broadcastToPeers({ type: 'CHAT_SEEN', lastSeenId: latestIncomingMessageId });
    }
    if (pendingSeenBySender.size === 0) {
      latestIncomingMessageId = null;
    }
  }

  function updateLatestSentReceipt(rowEl) {
    if (!rowEl) {
      return;
    }
    if (!sentReceiptEl) {
      sentReceiptEl = document.createElement('div');
      sentReceiptEl.className = 'chat-seen-label chat-sent-label';
      sentReceiptEl.textContent = 'Sent';
    }
    rowEl.appendChild(sentReceiptEl);
  }

  function updateOutgoingSeenReceipt(lastSeenId) {
    if (!lastSeenId) {
      return;
    }
    const idx = outgoingMessageOrder.indexOf(lastSeenId);
    const rowEl = outgoingMessageRows.get(lastSeenId);
    if (idx === -1 || !rowEl || !document.contains(rowEl) || idx < latestSeenOutgoingIndex) {
      return;
    }
    latestSeenOutgoingIndex = idx;

    const wasNearBottom =
      chatMessagesEl.scrollHeight - chatMessagesEl.scrollTop - chatMessagesEl.clientHeight <= 48;

    if (sentReceiptEl && sentReceiptEl.parentElement && idx >= outgoingMessageOrder.length - 1) {
      sentReceiptEl.remove();
    }

    if (!seenReceiptEl) {
      seenReceiptEl = document.createElement('div');
      seenReceiptEl.className = 'chat-seen-label';
      seenReceiptEl.textContent = 'Seen';
    }
    rowEl.appendChild(seenReceiptEl);

    if (wasNearBottom) {
      chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    }
  }

  function getCuratedGif(gifId) {
    if (typeof gifId !== 'string') return null;
    const gif = CURATED_GIFS[gifId];
    return gif
      ? { id: gifId, alt: gif.alt, src: chrome.runtime.getURL(`assets/gifs/${gif.file}`) }
      : null;
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const blockSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += blockSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + blockSize));
    }
    return btoa(binary);
  }

  function setChatRowGifData(messageId, dataUrl, altText, metadata = {}) {
    const row = Array.from(chatMessagesEl.querySelectorAll('.chat-bubble-row')).find(
      (candidate) => candidate.dataset.messageId === messageId
    );
    if (!row) {
      appendChatMessage({
        id: messageId,
        author: metadata.author || 'Peer',
        text: '[GIF]',
        gifId: metadata.gifId || '',
        gifDataUrl: dataUrl,
        gifAlt: altText,
        timestamp: metadata.timestamp || Date.now(),
        isSelf: false,
      });
      return;
    }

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

  function handleIncomingGifChunk(sourceConn, data, entry) {
    const transferId = typeof data.transferId === 'string' ? data.transferId : '';
    const index = Number(data.index);
    const total = Number(data.total);
    const chunk = typeof data.chunk === 'string' ? data.chunk : '';
    if (
      !transferId ||
      !Number.isInteger(index) ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > Math.ceil((MAX_GIF_TRANSFER_BYTES * 4 / 3) / GIF_CHUNK_CHARS) ||
      index < 0 ||
      index >= total ||
      !chunk ||
      chunk.length > GIF_CHUNK_CHARS
    ) {
      return;
    }

    if (role === 'host') {
      broadcastToPeers(data, sourceConn.peer);
    }

    const key = `${sourceConn.peer}:${transferId}`;
    let transfer = pendingGifTransfers.get(key);
    if (!transfer) {
      transfer = {
        total,
        parts: new Array(total),
        received: 0,
        author: sanitizeName(data.author) || (entry ? entry.name : 'Peer'),
        gifId: typeof data.gifId === 'string' ? data.gifId : '',
        gifAlt: typeof data.gifAlt === 'string' ? data.gifAlt : 'GIF',
        timestamp: typeof data.timestamp === 'number' ? data.timestamp : Date.now(),
        timeout: setTimeout(() => pendingGifTransfers.delete(key), 60000),
      };
      pendingGifTransfers.set(key, transfer);
    }
    if (transfer.total !== total || transfer.parts[index] !== undefined) return;
    transfer.parts[index] = chunk;
    transfer.received += 1;
    if (transfer.received !== transfer.total) return;

    clearTimeout(transfer.timeout);
    pendingGifTransfers.delete(key);
    const base64 = transfer.parts.join('');
    if (base64.length > MAX_GIF_TRANSFER_BYTES * 4 / 3 + 8) return;
    setChatRowGifData(
      transferId,
      `data:image/gif;base64,${base64}`,
      transfer.gifAlt,
      transfer
    );
  }

  function appendChatMessage({
    id = null,
    author,
    text = '',
    gifId = '',
    gifDataUrl = '',
    gifAlt = 'GIF',
    timestamp,
    isSelf,
  }) {
    const gif = getCuratedGif(gifId);
    const safeGifDataUrl =
      typeof gifDataUrl === 'string' && /^data:image\/gif;base64,[A-Za-z0-9+/=]+$/i.test(gifDataUrl)
        ? gifDataUrl
        : '';
    const gifSrc = safeGifDataUrl || (gif && gif.src) || '';
    const rawText = typeof text === 'string' ? text.trim() : '';
    const captionText =
      gif && rawText === '[GIF]' ? '' : rawText;

    if (!captionText && !gifSrc) {
      return;
    }

    if (chatEmptyStateEl) {
      chatEmptyStateEl.classList.add('hidden');
    }

    const row = document.createElement('div');
    row.className = `chat-bubble-row ${isSelf ? 'is-self' : 'is-peer'}`;
    if (id) {
      row.dataset.messageId = id;
    }

    const meta = document.createElement('div');
    meta.className = 'chat-meta';

    const authorSpan = document.createElement('span');
    authorSpan.className = 'chat-author';
    authorSpan.textContent = isSelf ? 'You' : author || 'Peer';

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatClockTime(timestamp);

    meta.appendChild(authorSpan);
    meta.appendChild(timeSpan);

    const bubble = document.createElement('div');
    bubble.className = gifSrc ? 'chat-bubble has-gif' : 'chat-bubble';

    if (gifSrc) {
      const img = document.createElement('img');
      img.className = 'chat-gif-img';
      img.alt = (gif && gif.alt) || (typeof gifAlt === 'string' && gifAlt.trim() ? gifAlt.trim() : 'GIF');
      img.src = gifSrc;

      img.addEventListener('load', () => {
        const nearBottom =
          chatMessagesEl.scrollHeight - chatMessagesEl.scrollTop - chatMessagesEl.clientHeight <= 240;
        if (nearBottom) {
          chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
        }
      });

      img.addEventListener('error', () => {
        if (!img.parentElement) {
          return;
        }
        img.remove();
        bubble.classList.remove('has-gif');
        if (!captionText) {
          bubble.textContent = '[GIF failed to load]';
        }
      });

      bubble.appendChild(img);

      if (captionText) {
        const captionEl = document.createElement('div');
        captionEl.className = 'chat-gif-caption';
        captionEl.textContent = captionText;
        bubble.appendChild(captionEl);
      }
    } else {
      bubble.textContent = captionText;
    }

    row.appendChild(meta);
    row.appendChild(bubble);

    if (isSelf && id) {
      outgoingMessageOrder.push(id);
      outgoingMessageRows.set(id, row);
      updateLatestSentReceipt(row);
      if (outgoingMessageOrder.length > 500) {
        const droppedId = outgoingMessageOrder.shift();
        if (droppedId) {
          outgoingMessageRows.delete(droppedId);
        }
        if (latestSeenOutgoingIndex > 0) {
          latestSeenOutgoingIndex -= 1;
        }
      }
    }

    chatMessagesEl.appendChild(row);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  function clearConnectTimeout() {
    if (connectTimeoutId) {
      clearTimeout(connectTimeoutId);
      connectTimeoutId = null;
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  async function saveRoomSession(roomIdToSave, roleToSave) {
    if (!roomIdToSave || !roleToSave) {
      return;
    }
    const patch = {
      roomId: roomIdToSave,
      role: roleToSave,
    };
    if (isEmbeddedInDrawer && typeof hostTabId === 'number') {
      patch.sessionTabId = hostTabId;
    } else if (!isEmbeddedInDrawer) {
      patch.sessionTabId = null;
    }
    try {
      await chrome.storage.session.set(patch);
    } catch (_err) {
      try {
        await chrome.runtime.sendMessage({ type: 'SET_SESSION_STATE', ...patch });
      } catch (_msgErr) {
        // Ignore session persistence failures.
      }
    }
  }

  async function clearRoomSession() {
    clearReconnectTimer();
    hasEverConnectedInRoom = false;
    shouldMaintainCall = false;
    desiredCallMicMuted = false;
    desiredCallCamOff = false;
    lastSharedVideoUrl = '';
    try {
      await chrome.storage.session.remove([
        'roomId',
        'role',
        'lastSharedUrl',
        'callActive',
        'callMicMuted',
        'callCamOff',
      ]);
    } catch (_err) {
      try {
        await chrome.runtime.sendMessage({ type: 'CLEAR_SESSION_ROOM' });
      } catch (_msgErr) {
        // Ignore session clear failures.
      }
    }
  }

  async function saveCallSession(active, micMuted = false, camOff = false) {
    const patch = {
      callActive: Boolean(active),
      callMicMuted: Boolean(micMuted),
      callCamOff: Boolean(camOff),
    };
    try {
      await chrome.storage.session.set(patch);
    } catch (_err) {
      try {
        await chrome.runtime.sendMessage({ type: 'SET_SESSION_STATE', ...patch });
      } catch (_msgErr) {
        // Ignore session persistence failures.
      }
    }
  }

  async function clearCallSession() {
    try {
      await chrome.storage.session.remove(['callActive', 'callMicMuted', 'callCamOff']);
    } catch (_err) {
      try {
        await chrome.runtime.sendMessage({
          type: 'SET_SESSION_STATE',
          callActive: false,
          callMicMuted: false,
          callCamOff: false,
        });
      } catch (_msgErr) {
        // Ignore session clear failures.
      }
    }
  }

  async function saveLastSharedUrl(url) {
    lastSharedVideoUrl = url || '';
    try {
      await chrome.storage.session.set({ lastSharedUrl: lastSharedVideoUrl });
    } catch (_err) {
      try {
        await chrome.runtime.sendMessage({ type: 'SET_SESSION_STATE', lastSharedUrl: lastSharedVideoUrl });
      } catch (_msgErr) {
        // Ignore session persistence failures.
      }
    }
  }

  async function resolveHostTabContext() {
    if (!isEmbeddedInDrawer) {
      const tab = await getCurrentActiveTab();
      if (tab && typeof tab.id === 'number') {
        activeTabId = tab.id;
      }
      return;
    }
    try {
      const info = await chrome.runtime.sendMessage({ type: 'GET_CURRENT_TAB_INFO' });
      if (info && info.ok && typeof info.tabId === 'number') {
        hostTabId = info.tabId;
        activeTabId = info.tabId;
      }
    } catch (_err) {
      // Ignore tab info failures.
    }
  }

  function cleanupPeer({ preserveReconnect = false, preserveCallState = false } = {}) {
    isCleaningUp = true;
    hasAutoCollapsedOnConnect = false;
    clearConnectTimeout();
    if (!preserveReconnect) {
      clearReconnectTimer();
    }
    stopCall({ notifyPeers: false, preserveCallState });

    if (pendingGuestConn) {
      try {
        pendingGuestConn.close();
      } catch (_err) {
        // Ignore close errors during cleanup.
      }
      pendingGuestConn = null;
    }

    for (const entry of connections.values()) {
      try {
        entry.conn.close();
      } catch (_err) {
        // Ignore close errors during cleanup.
      }
    }
    connections.clear();
    roomPeerNames = [];
    pendingSeenBySender.clear();
    latestIncomingMessageId = null;

    if (peer) {
      try {
        peer.destroy();
      } catch (_err) {
        // Ignore destroy errors during cleanup.
      }
      peer = null;
    }

    role = null;
    currentRoomId = null;
    isCleaningUp = false;
  }

  function broadcastToPeers(payload, excludePeerId = null) {
    for (const [peerId, entry] of connections.entries()) {
      if (excludePeerId && peerId === excludePeerId) {
        continue;
      }
      if (entry.conn && entry.conn.open) {
        try {
          entry.conn.send(payload);
        } catch (err) {
          console.warn('[WatchTogether] Failed sending to peer:', peerId, err);
        }
      }
    }
  }

  function getHostPeerNamesList() {
    const names = [displayName];
    for (const entry of connections.values()) {
      if (entry.conn && entry.conn.open) {
        names.push(entry.name || 'Guest');
      }
    }
    return names;
  }

  function isInjectableUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
  }

  async function getCurrentActiveTab() {
    try {
      const win = await chrome.windows.getCurrent();
      const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
      return tabs[0] || null;
    } catch (_err) {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return tabs[0] || null;
    }
  }

  async function sendToActiveTab(message) {
    if (isEmbeddedInDrawer && message && typeof message.type === 'string') {
      if (
        message.type === 'EMOJI_REACTION' ||
        message.type === 'RENDER_CAPTION' ||
        message.type === 'SET_CAPTION' ||
        message.type === 'CLEAR_CAPTION'
      ) {
        if (postToParentDrawer(message)) {
          return { ok: true };
        }
      }
    }

    let targetTabId = null;
    if (isEmbeddedInDrawer) {
      if (hostTabId === null) {
        await resolveHostTabContext();
      }
      targetTabId = hostTabId;
    } else {
      const tab = await getCurrentActiveTab();
      if (!tab || typeof tab.id !== 'number') {
        activeTabId = null;
        return { ok: false, error: 'NO_TAB' };
      }
      activeTabId = tab.id;
      targetTabId = tab.id;
    }

    if (message && message.type === 'GET_VIDEO_STATE') {
      try {
        const bgState = await chrome.runtime.sendMessage({
          type: 'TAB_GET_VIDEO_STATE',
          tabId: targetTabId,
        });
        if (bgState) {
          return bgState;
        }
      } catch (_err) {
        // Fallback below.
      }
      if (isEmbeddedInDrawer) {
        const directResponse = await sendParentVideoRequest(message);
        if (directResponse) {
          return directResponse;
        }
      }
    }

    if (message && message.type === 'REMOTE_VIDEO_COMMAND') {
      try {
        const bgCmdRes = await chrome.runtime.sendMessage({
          type: 'TAB_REMOTE_VIDEO_COMMAND',
          tabId: targetTabId,
          command: message,
        });
        if (bgCmdRes) {
          return bgCmdRes;
        }
      } catch (_err) {
        // Fallback below.
      }
      if (isEmbeddedInDrawer) {
        const directResponse = await sendParentVideoRequest(message);
        if (directResponse) {
          return directResponse;
        }
      }
    }

    if (typeof targetTabId !== 'number') {
      return { ok: false, error: 'NO_TAB' };
    }

    try {
      const response = await chrome.tabs.sendMessage(targetTabId, message);
      return response || { ok: true };
    } catch (_err) {
      return {
        ok: false,
        error: 'INJECT_FAILED',
        message: 'Unable to reach page media script.',
      };
    }
  }

  function updateTabPillUI(stateResponse) {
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

  async function refreshTabVideoStatus() {
    const res = await sendToActiveTab({ type: 'GET_VIDEO_STATE' });
    updateTabPillUI(res);
    return res;
  }

  function formatPlaybackRate(rate) {
    const clean = Number.isFinite(rate) && rate > 0 ? Number(rate.toFixed(2)) : 1;
    return `${clean}x`;
  }

  async function applyIncomingVideoSync(payload) {
    const actor = payload.senderName || 'Peer';
    const actionLabel =
      payload.action === 'play'
        ? 'Played'
        : payload.action === 'pause'
          ? 'Paused'
          : payload.action === 'seek'
            ? 'Seeked'
            : payload.action === 'ratechange'
              ? `Speed ${formatPlaybackRate(payload.playbackRate)}`
              : 'Synced';

    if (!isAutoSyncEnabled && !payload.force) {
      syncActivityTextEl.textContent = `${actor}: ${actionLabel} · ${formatDuration(payload.currentTime)} (auto-sync off)`;
      return;
    }

    const res = await sendToActiveTab({
      type: 'REMOTE_VIDEO_COMMAND',
      action: payload.action,
      currentTime: payload.currentTime,
      paused: payload.paused,
      playbackRate: payload.playbackRate,
    });

    syncActivityTextEl.textContent = `${actor}: ${actionLabel} · ${formatDuration(payload.currentTime)}`;

    if (res && res.error === 'AUTOPLAY_BLOCKED') {
      showAlert('Click the video on your tab once so Chrome allows remote play sync.', 'info');
    } else if (res && res.error === 'NO_VIDEO') {
      updateTabPillUI({ ok: true, hasVideo: false });
    }
  }

  // --- Phase 2: ICE/STUN/TURN Config & Media Permissions ---

  function parseTurnUrls(rawUrls) {
    if (typeof rawUrls !== 'string') {
      return [];
    }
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

  function buildIceServers() {
    const servers = [GOOGLE_STUN_SERVER];
    if (hasValidTurnConfig()) {
      const urls = parseTurnUrls(turnSettings.urls);
      servers.push({
        urls: urls.length === 1 ? urls[0] : urls,
        username: turnSettings.username.trim(),
        credential: turnSettings.credential.trim(),
      });
    }
    return servers;
  }

  function buildPeerOptions() {
    return {
      debug: 1,
      config: {
        iceServers: buildIceServers(),
        sdpSemantics: 'unified-plan',
      },
    };
  }

  function updateIceBadgeUI() {
    if (!iceModeBadgeEl) {
      return;
    }
    if (hasValidTurnConfig()) {
      iceModeBadgeEl.textContent = 'STUN + Metered TURN';
      iceModeBadgeEl.classList.add('has-turn');
    } else {
      iceModeBadgeEl.textContent = 'STUN only';
      iceModeBadgeEl.classList.remove('has-turn');
    }
  }

  function setSettingsFeedback(message, tone = 'default') {
    if (!settingsFeedbackEl) {
      return;
    }
    settingsFeedbackEl.textContent = message;
    settingsFeedbackEl.className = 'settings-feedback';
    if (tone === 'saved') {
      settingsFeedbackEl.classList.add('is-saved');
    } else if (tone === 'error') {
      settingsFeedbackEl.classList.add('is-error');
    }
  }

  function toggleSettingsPanel() {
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

  function applyUpdatedIceConfigToActivePeer() {
    if (peer && !peer.destroyed && peer.options) {
      peer.options.config = buildPeerOptions().config;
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
      applyUpdatedIceConfigToActivePeer();
      setSettingsFeedback(
        allFilled ? 'Saved STUN + Metered TURN.' : 'Saved (Google STUN only).',
        'saved'
      );
    } catch (_err) {
      setSettingsFeedback('Failed to save to storage.', 'error');
    }
  }

  async function clearTurnSettings() {
    turnSettings = { urls: '', username: '', credential: '' };
    turnUrlsInput.value = '';
    turnUsernameInput.value = '';
    turnCredentialInput.value = '';
    try {
      await chrome.storage.local.remove([STORAGE_KEY_TURN]);
    } catch (_err) {
      // Ignore storage remove failure.
    }
    updateIceBadgeUI();
    applyUpdatedIceConfigToActivePeer();
    setSettingsFeedback('TURN cleared. Using Google STUN.', 'saved');
  }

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
    if (!mediaPermDotEl || !grantMediaBtn) {
      return;
    }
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
    } catch (_err) {
      // Fallback to window.open below.
    }
    window.open(autoUrl, '_blank', 'noopener');
  }

  // --- Phase 2: PeerJS Voice & Video Call Controls ---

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

  function renderStateBadges(containerEl, { micMuted, camOff }) {
    if (!containerEl) {
      return;
    }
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

  function updateLocalPreviewUI() {
    const hasStream = Boolean(localStream);
    const hasVideoTrack = hasStream && localStream.getVideoTracks().length > 0;
    localVideoEl.muted = true;

    if (!hasStream) {
      if (localVideoEl.srcObject) {
        localVideoEl.srcObject = null;
      }
      localVideoTileEl.classList.remove('is-active');
      localVideoPlaceholderEl.classList.remove('hidden');
      localVideoPlaceholderEl.textContent = 'Me (Muted)';
      renderStateBadges(localStateBadgesEl, { micMuted: false, camOff: false });
      return;
    }

    if (localVideoEl.srcObject !== localStream) {
      localVideoEl.srcObject = localStream;
      localVideoEl.play().catch(() => {});
    }
    localVideoTileEl.classList.add('is-active');

    if (!hasVideoTrack) {
      localVideoPlaceholderEl.classList.remove('hidden');
      localVideoPlaceholderEl.textContent = 'Voice Only';
    } else if (isCamOff) {
      localVideoPlaceholderEl.classList.remove('hidden');
      localVideoPlaceholderEl.textContent = 'Cam Off';
    } else {
      localVideoPlaceholderEl.classList.add('hidden');
    }

    renderStateBadges(localStateBadgesEl, {
      micMuted: isMicMuted,
      camOff: !hasVideoTrack || isCamOff,
    });
  }

  function updateRemotePreviewUI() {
    const entry = primaryRemotePeerId ? mediaCalls.get(primaryRemotePeerId) : null;
    remoteVideoEl.muted = false;

    if (!entry) {
      if (remoteVideoEl.srcObject) {
        remoteVideoEl.srcObject = null;
      }
      remoteVideoTileEl.classList.remove('is-active');
      remoteVideoLabelEl.textContent = 'Partner';
      remoteVideoPlaceholderEl.classList.remove('hidden');
      remoteVideoPlaceholderEl.textContent = isCallActive ? 'Calling...' : 'Partner';
      renderStateBadges(remoteStateBadgesEl, { micMuted: false, camOff: false });
      return;
    }

    remoteVideoLabelEl.textContent = entry.peerName || 'Partner';
    const stream = entry.remoteStream;
    const remoteState = remoteMediaStates.get(primaryRemotePeerId) || {
      micMuted: false,
      camOff: false,
    };

    if (!stream) {
      if (remoteVideoEl.srcObject) {
        remoteVideoEl.srcObject = null;
      }
      remoteVideoTileEl.classList.add('is-active');
      remoteVideoPlaceholderEl.classList.remove('hidden');
      remoteVideoPlaceholderEl.textContent = 'Connecting...';
      renderStateBadges(remoteStateBadgesEl, remoteState);
      return;
    }

    if (remoteVideoEl.srcObject !== stream) {
      remoteVideoEl.srcObject = stream;
      remoteVideoEl.muted = false;
      remoteVideoEl.play().catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          showAlert('Click the Partner video tile once to enable audio playback.', 'info');
        }
      });
    }

    remoteVideoTileEl.classList.add('is-active');
    const hasVideo = stream.getVideoTracks().some((track) => track.readyState !== 'ended');
    if (!hasVideo) {
      remoteVideoPlaceholderEl.classList.remove('hidden');
      remoteVideoPlaceholderEl.textContent = `${entry.peerName || 'Partner'} (Voice)`;
    } else if (remoteState.camOff) {
      remoteVideoPlaceholderEl.classList.remove('hidden');
      remoteVideoPlaceholderEl.textContent = 'Cam Off';
    } else {
      remoteVideoPlaceholderEl.classList.add('hidden');
    }

    renderStateBadges(remoteStateBadgesEl, remoteState);
  }

  function updateCallStatusText(overrideText = null, tone = 'idle') {
    if (!callStatusTextEl) {
      return;
    }
    callStatusTextEl.className = 'call-status-pill';
    if (overrideText) {
      callStatusTextEl.textContent = overrideText;
    } else if (pendingIncomingCall) {
      callStatusTextEl.textContent = 'Ringing';
      callStatusTextEl.classList.add('is-ringing');
      return;
    } else if (isCallActive) {
      const hasConnectedStream = Array.from(mediaCalls.values()).some((item) => Boolean(item.remoteStream));
      callStatusTextEl.textContent = hasConnectedStream ? 'In call' : 'Calling...';
      callStatusTextEl.classList.add(hasConnectedStream ? 'is-live' : 'is-ringing');
      return;
    } else {
      callStatusTextEl.textContent = getOpenConnections().length > 0 ? 'Ready' : 'Idle';
    }

    if (tone === 'live') {
      callStatusTextEl.classList.add('is-live');
    } else if (tone === 'ringing') {
      callStatusTextEl.classList.add('is-ringing');
    }
  }

  function updateCallControlsUI() {
    const hasOpenPeers = getOpenConnections().length > 0;
    const hasAudioTrack = Boolean(localStream && localStream.getAudioTracks().length > 0);
    const hasVideoTrack = Boolean(localStream && localStream.getVideoTracks().length > 0);

    if (isCallActive || shouldMaintainCall) {
      callToggleLabelEl.textContent = 'Hangup';
      callToggleBtn.className = 'btn btn-danger btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = isCallTransitioning;
      callToggleBtn.title = 'End voice and video call';
    } else if (pendingIncomingCall) {
      callToggleLabelEl.textContent = 'Answer';
      callToggleBtn.className = 'btn btn-primary btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = isCallTransitioning;
      callToggleBtn.title = 'Answer incoming call';
    } else {
      callToggleLabelEl.textContent = 'Call';
      callToggleBtn.className = 'btn btn-primary btn-xxs call-ctrl-btn call-toggle-btn';
      callToggleBtn.disabled = isCallTransitioning;
      callToggleBtn.title = hasOpenPeers
        ? 'Start P2P voice & video call with connected peer'
        : 'Connect with a peer in a room to start a call';
    }

    muteMicBtn.disabled = !isCallActive || !hasAudioTrack;
    muteMicBtn.setAttribute('aria-pressed', String(isCallActive && isMicMuted));
    muteMicBtn.classList.toggle('btn-toggle-active', isCallActive && isMicMuted);
    muteMicLabelEl.textContent = !isCallActive
      ? 'Mic'
      : !hasAudioTrack
        ? 'No Mic'
        : isMicMuted
          ? 'Muted'
          : 'Mic';
    muteMicBtn.title = !isCallActive
      ? 'Start a call to mute microphone'
      : !hasAudioTrack
        ? 'No microphone detected'
        : isMicMuted
          ? 'Unmute microphone'
          : 'Mute microphone';

    toggleCamBtn.disabled = !isCallActive || !hasVideoTrack;
    toggleCamBtn.setAttribute('aria-pressed', String(isCallActive && isCamOff));
    toggleCamBtn.classList.toggle('btn-toggle-active', isCallActive && isCamOff);
    toggleCamLabelEl.textContent = !isCallActive
      ? 'Cam'
      : !hasVideoTrack
        ? 'No Cam'
        : isCamOff
          ? 'Cam Off'
          : 'Cam';
    toggleCamBtn.title = !isCallActive
      ? 'Start a call to toggle camera'
      : !hasVideoTrack
        ? 'No camera detected'
        : isCamOff
          ? 'Turn camera on'
          : 'Turn camera off';

    updateCallStatusText();
    updateLocalPreviewUI();
    updateRemotePreviewUI();
  }

  function stopRingtone() {
    if (ringtoneAudioEl) {
      try {
        ringtoneAudioEl.pause();
        ringtoneAudioEl.currentTime = 0;
        ringtoneAudioEl.src = '';
      } catch (_err) {
        // Ignore audio stop errors.
      }
      ringtoneAudioEl = null;
    }
    if (ringtoneTimer) {
      clearInterval(ringtoneTimer);
      ringtoneTimer = null;
    }
    if (ringtoneCtx) {
      try {
        ringtoneCtx.close().catch(() => {});
      } catch (_err) {
        // Ignore close errors.
      }
      ringtoneCtx = null;
    }
  }

  function playRingtonePulse(ctx) {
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

  function startRingtone(callerName) {
    stopRingtone();
    try {
      const audio = new Audio(chrome.runtime.getURL('ringtone.mp3'));
      audio.loop = true;
      audio.volume = 1.0;
      ringtoneAudioEl = audio;
      audio.play().catch(() => {
        if (ringtoneAudioEl === audio) {
          ringtoneAudioEl = null;
        }
        startSynthRingtoneFallback(callerName);
      });
      return;
    } catch (_err) {
      ringtoneAudioEl = null;
    }
    startSynthRingtoneFallback(callerName);
  }

  function startSynthRingtoneFallback(callerName) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      postToParentDrawer({
        type: 'INCOMING_CALL_NOTIFY',
        callerName,
        needsHostRingtone: true,
      });
      return;
    }

    try {
      const ctx = new AudioCtx();
      ringtoneCtx = ctx;
      ctx
        .resume()
        .then(() => {
          if (ringtoneCtx !== ctx || !pendingIncomingCall) {
            return;
          }
          if (ctx.state === 'running') {
            playRingtonePulse(ctx);
          } else {
            postToParentDrawer({
              type: 'INCOMING_CALL_NOTIFY',
              callerName,
              needsHostRingtone: true,
            });
          }
        })
        .catch(() => {
          if (pendingIncomingCall) {
            postToParentDrawer({
              type: 'INCOMING_CALL_NOTIFY',
              callerName,
              needsHostRingtone: true,
            });
          }
        });

      ringtoneTimer = setInterval(() => {
        if (!pendingIncomingCall || ringtoneCtx !== ctx) {
          stopRingtone();
          return;
        }
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        playRingtonePulse(ctx);
      }, 2200);
    } catch (_err) {
      stopRingtone();
      postToParentDrawer({
        type: 'INCOMING_CALL_NOTIFY',
        callerName,
        needsHostRingtone: true,
      });
    }
  }

  function showIncomingCallUI(callerName) {
    incomingCallTextEl.textContent = `${callerName} is calling...`;
    incomingCallBarEl.classList.remove('hidden');
    updateCallControlsUI();
    postToParentDrawer({
      type: 'INCOMING_CALL_NOTIFY',
      callerName,
      needsHostRingtone: false,
    });
    chrome.runtime
      .sendMessage({
        type: 'INCOMING_CALL_NOTIFY',
        callerName,
        playRingtone: true,
        showSystemNotification: document.hidden || !isEmbeddedInDrawer,
      })
      .then((res) => {
        if (!res?.ok && pendingIncomingCall) {
          startRingtone(callerName);
        }
      })
      .catch(() => {
        if (pendingIncomingCall) {
          startRingtone(callerName);
        }
      });
  }

  function clearIncomingCallUI() {
    stopRingtone();
    incomingCallBarEl.classList.add('hidden');
    incomingCallTextEl.textContent = 'Incoming call...';
    postToParentDrawer({ type: 'INCOMING_CALL_CLEAR' });
    chrome.runtime.sendMessage({ type: 'INCOMING_CALL_CLEAR' }).catch(() => {});
  }

  function attachExtraRemoteAudio(peerId, stream) {
    let audioEl = extraAudioEls.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioEl.className = 'sr-only';
      document.body.appendChild(audioEl);
      extraAudioEls.set(peerId, audioEl);
    }
    if (audioEl.srcObject !== stream) {
      audioEl.srcObject = stream;
      audioEl.play().catch(() => {});
    }
  }

  function resumeCallMediaPlayback() {
    if (!isCallActive) {
      return;
    }
    if (localStream && localVideoEl) {
      if (localVideoEl.srcObject !== localStream) {
        localVideoEl.srcObject = localStream;
      }
      if (localVideoEl.paused) {
        localVideoEl.play().catch(() => {});
      }
    }
    const primaryEntry = primaryRemotePeerId ? mediaCalls.get(primaryRemotePeerId) : null;
    if (primaryEntry && primaryEntry.remoteStream && remoteVideoEl) {
      if (remoteVideoEl.srcObject !== primaryEntry.remoteStream) {
        remoteVideoEl.srcObject = primaryEntry.remoteStream;
      }
      remoteVideoEl.muted = false;
      if (remoteVideoEl.paused) {
        remoteVideoEl.play().catch(() => {});
      }
    }
    for (const audioEl of extraAudioEls.values()) {
      if (audioEl && audioEl.srcObject && audioEl.paused) {
        audioEl.play().catch(() => {});
      }
    }
  }

  function removeExtraRemoteAudio(peerId) {
    const audioEl = extraAudioEls.get(peerId);
    if (!audioEl) {
      return;
    }
    try {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
    } catch (_err) {
      // Ignore cleanup errors.
    }
    extraAudioEls.delete(peerId);
  }

  function removePeerCallEntry(peerId) {
    const existing = mediaCalls.get(peerId);
    if (existing) {
      mediaCalls.delete(peerId);
      try {
        existing.call.close();
      } catch (_err) {
        // Ignore close errors.
      }
    }
    remoteMediaStates.delete(peerId);
    removeExtraRemoteAudio(peerId);

    if (primaryRemotePeerId === peerId) {
      const nextPeer = mediaCalls.keys().next();
      primaryRemotePeerId = nextPeer.done ? null : nextPeer.value;
      if (primaryRemotePeerId) {
        const nextEntry = mediaCalls.get(primaryRemotePeerId);
        removeExtraRemoteAudio(primaryRemotePeerId);
        if (nextEntry && nextEntry.remoteStream) {
          remoteVideoEl.srcObject = nextEntry.remoteStream;
        }
      }
    }
  }

  function broadcastLocalMediaState() {
    if (getOpenConnections().length === 0) {
      return;
    }
    broadcastToPeers({
      type: 'CALL_MEDIA_STATE',
      micMuted: isMicMuted,
      camOff: isCamOff,
      senderName: displayName,
    });
  }

  function clearCallReconnectTimer() {
    if (callReconnectTimer) {
      clearTimeout(callReconnectTimer);
      callReconnectTimer = null;
    }
  }

  function scheduleMaintainedCallRetry(delayMs = 1200, { forceDial = false } = {}) {
    clearCallReconnectTimer();
    if (!shouldMaintainCall || isCleaningUp) {
      return;
    }
    callReconnectTimer = setTimeout(() => {
      callReconnectTimer = null;
      ensureMaintainedCallWithPeers({ forceDial });
    }, delayMs);
  }

  function stopCall({ notifyPeers = true, reason = '', preserveCallState = false } = {}) {
    clearCallReconnectTimer();
    callMediaAcquireAttempts = 0;
    if (notifyPeers && getOpenConnections().length > 0 && (isCallActive || mediaCalls.size > 0)) {
      broadcastToPeers({
        type: 'CALL_ENDED',
        senderName: displayName,
      });
    }

    if (!preserveCallState) {
      shouldMaintainCall = false;
      desiredCallMicMuted = false;
      desiredCallCamOff = false;
      clearCallSession();
    }

    if (pendingIncomingCall) {
      const pending = pendingIncomingCall;
      pendingIncomingCall = null;
      pendingIncomingPeerName = 'Peer';
      clearIncomingCallUI();
      try {
        pending.close();
      } catch (_err) {
        // Ignore close error.
      }
    }

    for (const peerId of Array.from(mediaCalls.keys())) {
      removePeerCallEntry(peerId);
    }
    mediaCalls.clear();
    remoteMediaStates.clear();
    primaryRemotePeerId = null;

    if (localStream) {
      stopMediaTracks(localStream);
      localStream = null;
    }

    isCallActive = false;
    isMicMuted = false;
    isCamOff = false;

    if (reason) {
      appendSystemMessage(reason);
    }

    updateCallControlsUI();
  }

  async function acquireLocalMediaStream() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showAlert('Media devices API is unavailable in this browser context.');
      return null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      refreshMediaPermissionsUI();
      return stream;
    } catch (err) {
      const errName = err && err.name ? err.name : '';

      // Graceful fallback when no camera is attached or video constraints fail.
      if (errName === 'NotFoundError' || errName === 'OverconstrainedError') {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          refreshMediaPermissionsUI();
          showAlert('No camera detected — joined with voice only.', 'info');
          return audioOnly;
        } catch (audioErr) {
          const audioErrName = audioErr && audioErr.name ? audioErr.name : '';
          if (audioErrName === 'NotFoundError') {
            try {
              const videoOnly = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
              refreshMediaPermissionsUI();
              showAlert('No microphone detected — joined with video only.', 'info');
              return videoOnly;
            } catch (_videoErr) {
              showAlert('No microphone or camera was found on this device.');
              return null;
            }
          }
          showMediaAccessError(audioErr);
          return null;
        }
      }

      showMediaAccessError(err);
      return null;
    }
  }

  function showMediaAccessError(err) {
    const errName = err && err.name ? err.name : '';
    refreshMediaPermissionsUI();
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      showAlert(
        'Microphone/camera permission is needed. Click "Grant Mic/Cam" to allow access in a browser tab.'
      );
    } else if (errName === 'NotReadableError' || errName === 'AbortError') {
      showAlert('Microphone or camera is busy or could not be opened. Close other apps and retry.');
    } else {
      showAlert(
        `Unable to access microphone/camera: ${err && err.message ? err.message : errName || 'Unknown error'}`
      );
    }
  }

  function wireLocalTrackEndListeners(stream) {
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (!isCallActive || localStream !== stream) {
          return;
        }
        // Netflix fullscreen/miniplayer transitions can temporarily end capture
        // tracks in Chrome. Keep PeerJS calls alive; only explicit End Call or
        // extension teardown should close the call.
        if (stream.getVideoTracks().every((t) => t.readyState === 'ended')) {
          isCamOff = true;
        }
        if (stream.getAudioTracks().every((t) => t.readyState === 'ended')) {
          isMicMuted = true;
        }
        broadcastLocalMediaState();
        updateCallControlsUI();
      });
    }
  }

  async function ensureSignalingConnected() {
    if (!peer || peer.destroyed) {
      throw new Error('Peer session is not initialized.');
    }
    if (!peer.disconnected && peer.open) {
      return;
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out reconnecting to PeerJS signaling server.'));
      }, SIGNALING_RECONNECT_TIMEOUT_MS);

      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (err) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        clearTimeout(timer);
        peer.off('open', onOpen);
        peer.off('error', onError);
      };

      peer.on('open', onOpen);
      peer.on('error', onError);
      if (peer.disconnected) {
        try {
          peer.reconnect();
        } catch (reconnectErr) {
          cleanup();
          reject(reconnectErr);
        }
      }
    });
  }

  function attachMediaCallListeners(call, peerName) {
    const remotePeerId = call.peer;

    call.on('stream', (remoteStream) => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) {
        return;
      }

      currentEntry.remoteStream = remoteStream;
      if (!primaryRemotePeerId || primaryRemotePeerId === remotePeerId) {
        primaryRemotePeerId = remotePeerId;
        updateRemotePreviewUI();
      } else {
        attachExtraRemoteAudio(remotePeerId, remoteStream);
      }

      const refreshOnTrackChange = () => {
        if (mediaCalls.get(remotePeerId)?.call === call) {
          updateRemotePreviewUI();
        }
      };
      remoteStream.addEventListener('addtrack', refreshOnTrackChange);
      remoteStream.addEventListener('removetrack', refreshOnTrackChange);

      updateCallStatusText('In call', 'live');
    });

    call.on('iceStateChanged', (state) => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) {
        return;
      }
      if (state === 'checking') {
        updateCallStatusText('Connecting media...', 'ringing');
      } else if (state === 'connected' || state === 'completed') {
        updateCallStatusText('In call', 'live');
      } else if (state === 'disconnected') {
        updateCallStatusText('Reconnecting...', 'ringing');
      }
    });

    call.on('close', () => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) {
        return;
      }
      removePeerCallEntry(remotePeerId);
      if (mediaCalls.size === 0 && isCallActive) {
        if (shouldMaintainCall) {
          // Peer likely reloaded or switched videos; keep call active until explicit CALL_ENDED.
          updateCallStatusText('Reconnecting call...', 'ringing');
          updateCallControlsUI();
          if (connections.has(remotePeerId)) {
            scheduleMaintainedCallRetry(1200);
          }
        } else {
          stopCall({ notifyPeers: false, reason: `${peerName || 'Peer'} ended the call.` });
        }
      } else {
        updateCallControlsUI();
      }
    });

    call.on('error', (err) => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) {
        return;
      }
      console.warn('[WatchTogether] MediaConnection error:', err);
      removePeerCallEntry(remotePeerId);
      if (mediaCalls.size === 0 && isCallActive) {
        if (shouldMaintainCall) {
          updateCallStatusText('Reconnecting call...', 'ringing');
          updateCallControlsUI();
          if (connections.has(remotePeerId)) {
            scheduleMaintainedCallRetry(1400);
          }
        } else {
          showAlert(
            'Media call failed to connect (NAT/firewall). Try adding free Metered TURN credentials in Settings.'
          );
          stopCall({ notifyPeers: false });
        }
      } else {
        updateCallControlsUI();
      }
    });
  }

  async function ensureMaintainedCallWithPeers({ forceDial = false } = {}) {
    if (
      !shouldMaintainCall ||
      isRejoiningCall ||
      isCallTransitioning ||
      isCleaningUp ||
      !peer ||
      peer.destroyed
    ) {
      return;
    }
    const openConns = getOpenConnections();
    if (openConns.length === 0) {
      return;
    }

    isRejoiningCall = true;
    try {
      if (!isCallActive || !localStream) {
        updateCallStatusText('Rejoining call...', 'ringing');
        const stream = await acquireLocalMediaStream();
        if (!stream) {
          callMediaAcquireAttempts += 1;
          if (callMediaAcquireAttempts <= 3 && shouldMaintainCall && !isCleaningUp) {
            scheduleMaintainedCallRetry(900);
          }
          return;
        }
        callMediaAcquireAttempts = 0;
        if (isCleaningUp || !peer || peer.destroyed || !shouldMaintainCall) {
          stopMediaTracks(stream);
          return;
        }
        localStream = stream;
        wireLocalTrackEndListeners(stream);
        isCallActive = true;
        const audioTracks = stream.getAudioTracks();
        const videoTracks = stream.getVideoTracks();
        isMicMuted = audioTracks.length === 0 || Boolean(desiredCallMicMuted);
        isCamOff = videoTracks.length === 0 || Boolean(desiredCallCamOff);
        for (const t of audioTracks) t.enabled = !isMicMuted;
        for (const t of videoTracks) t.enabled = !isCamOff;
        saveCallSession(true, isMicMuted, isCamOff);
        updateCallControlsUI();
      }

      if (pendingIncomingCall) {
        await answerIncomingCallWithStream(localStream);
      }

      const missingConns = getOpenConnections().filter((entry) => !mediaCalls.has(entry.conn.peer));
      if (missingConns.length === 0) {
        return;
      }

      await ensureSignalingConnected();
      for (const entry of missingConns) {
        if (!isCallActive || !localStream || !peer || peer.destroyed || mediaCalls.has(entry.conn.peer)) {
          continue;
        }
        // Let the lexicographically larger Peer ID initiate first to avoid dual-call glare;
        // the lower ID waits briefly once, then dials if no incoming call arrived.
        if (!forceDial && peer.id && entry.conn.peer && peer.id < entry.conn.peer) {
          scheduleMaintainedCallRetry(950, { forceDial: true });
          continue;
        }
        const call = peer.call(entry.conn.peer, localStream, {
          metadata: { name: displayName, isReconnectCall: true },
        });
        if (!call) {
          continue;
        }
        if (!primaryRemotePeerId) {
          primaryRemotePeerId = entry.conn.peer;
        }
        mediaCalls.set(entry.conn.peer, {
          call,
          remoteStream: null,
          peerName: entry.name || 'Peer',
        });
        attachMediaCallListeners(call, entry.name || 'Peer');
      }
      broadcastLocalMediaState();
      updateCallControlsUI();
    } catch (err) {
      console.warn('[WatchTogether] Failed to resume call cleanly:', err);
      if (shouldMaintainCall && !isCleaningUp && getOpenConnections().length > 0) {
        scheduleMaintainedCallRetry(1500);
      }
    } finally {
      isRejoiningCall = false;
    }
  }

  async function startCall() {
    if (isCallActive || shouldMaintainCall) {
      stopCall({ notifyPeers: true, preserveCallState: false, reason: 'You ended the call.' });
      return;
    }
    if (isCallTransitioning) {
      return;
    }
    if (pendingIncomingCall) {
      await answerIncomingCall();
      return;
    }

    const openConns = getOpenConnections();
    if (openConns.length === 0) {
      showAlert('Connect with a peer in a room before starting a call.', 'info');
      return;
    }

    isCallTransitioning = true;
    updateCallControlsUI();
    updateCallStatusText('Starting...', 'ringing');

    try {
      const stream = await acquireLocalMediaStream();
      if (!stream) {
        return;
      }

      if (isCleaningUp || !peer || peer.destroyed || getOpenConnections().length === 0) {
        stopMediaTracks(stream);
        return;
      }

      // If an incoming call arrived while acquiring permissions/camera, answer it directly.
      if (pendingIncomingCall) {
        await answerIncomingCallWithStream(stream);
        return;
      }

      await ensureSignalingConnected();

      localStream = stream;
      wireLocalTrackEndListeners(stream);
      isCallActive = true;
      shouldMaintainCall = true;
      isMicMuted = stream.getAudioTracks().length === 0;
      isCamOff = stream.getVideoTracks().length === 0;
      desiredCallMicMuted = isMicMuted;
      desiredCallCamOff = isCamOff;
      saveCallSession(true, isMicMuted, isCamOff);

      for (const entry of getOpenConnections()) {
        const call = peer.call(entry.conn.peer, localStream, {
          metadata: { name: displayName },
        });
        if (!call) {
          continue;
        }
        if (!primaryRemotePeerId) {
          primaryRemotePeerId = entry.conn.peer;
        }
        mediaCalls.set(entry.conn.peer, {
          call,
          remoteStream: null,
          peerName: entry.name || 'Peer',
        });
        attachMediaCallListeners(call, entry.name || 'Peer');
      }

      if (mediaCalls.size === 0) {
        stopCall({ notifyPeers: false });
        showAlert('Could not initiate PeerJS media call. Try again.');
        return;
      }

      broadcastLocalMediaState();
      appendSystemMessage('Started voice & video call.');
    } catch (err) {
      stopCall({ notifyPeers: false });
      showAlert(err && err.message ? err.message : 'Failed to start call.');
    } finally {
      isCallTransitioning = false;
      updateCallControlsUI();
    }
  }

  async function answerIncomingCallWithStream(stream) {
    const incoming = pendingIncomingCall;
    const callerName = pendingIncomingPeerName || 'Peer';
    if (!incoming || isCleaningUp || !peer || peer.destroyed) {
      stopMediaTracks(stream);
      return;
    }

    pendingIncomingCall = null;
    pendingIncomingPeerName = 'Peer';
    clearIncomingCallUI();

    localStream = stream;
    wireLocalTrackEndListeners(stream);
    isCallActive = true;
    shouldMaintainCall = true;
    isMicMuted = stream.getAudioTracks().length === 0 || Boolean(desiredCallMicMuted);
    isCamOff = stream.getVideoTracks().length === 0 || Boolean(desiredCallCamOff);
    for (const t of stream.getAudioTracks()) t.enabled = !isMicMuted;
    for (const t of stream.getVideoTracks()) t.enabled = !isCamOff;
    desiredCallMicMuted = isMicMuted;
    desiredCallCamOff = isCamOff;
    saveCallSession(true, isMicMuted, isCamOff);

    if (!primaryRemotePeerId) {
      primaryRemotePeerId = incoming.peer;
    }
    mediaCalls.set(incoming.peer, {
      call: incoming,
      remoteStream: null,
      peerName: callerName,
    });
    attachMediaCallListeners(incoming, callerName);
    incoming.answer(localStream);

    broadcastLocalMediaState();
    appendSystemMessage(`Joined call with ${callerName}.`);
  }

  async function answerIncomingCall() {
    if (isCallTransitioning || !pendingIncomingCall) {
      return;
    }
    isCallTransitioning = true;
    updateCallControlsUI();
    updateCallStatusText('Connecting...', 'ringing');

    try {
      const stream = await acquireLocalMediaStream();
      if (!stream) {
        return;
      }
      await answerIncomingCallWithStream(stream);
    } catch (err) {
      showAlert(err && err.message ? err.message : 'Failed to answer call.');
    } finally {
      isCallTransitioning = false;
      updateCallControlsUI();
    }
  }

  function declineIncomingCall() {
    if (!pendingIncomingCall) {
      return;
    }
    const incoming = pendingIncomingCall;
    const callerName = pendingIncomingPeerName || 'Peer';
    pendingIncomingCall = null;
    pendingIncomingPeerName = 'Peer';
    clearIncomingCallUI();

    const connEntry = connections.get(incoming.peer);
    if (connEntry && connEntry.conn && connEntry.conn.open) {
      try {
        connEntry.conn.send({
          type: 'CALL_DECLINED',
          senderName: displayName,
        });
      } catch (_err) {
        // Ignore send errors.
      }
    }

    try {
      incoming.close();
    } catch (_err) {
      // Ignore close errors.
    }

    appendSystemMessage(`Declined call from ${callerName}.`);
    updateCallControlsUI();
  }

  function handleIncomingMediaCall(expectedPeer, incomingCall) {
    if (peer !== expectedPeer || isCleaningUp) {
      try {
        incomingCall.close();
      } catch (_err) {
        // Ignore close errors.
      }
      return;
    }

    const remotePeerId = incomingCall.peer;
    const connEntry = connections.get(remotePeerId);
    const callerName =
      sanitizeName(incomingCall.metadata && incomingCall.metadata.name) ||
      (connEntry ? connEntry.name : '') ||
      'Peer';

    // Deterministic glare resolution when both peers call simultaneously.
    if (mediaCalls.has(remotePeerId)) {
      if (expectedPeer.id && expectedPeer.id < remotePeerId) {
        try {
          incomingCall.close();
        } catch (_err) {
          // Ignore close errors.
        }
        return;
      }
      removePeerCallEntry(remotePeerId);
    }

    if (isCallActive && localStream) {
      if (!primaryRemotePeerId) {
        primaryRemotePeerId = remotePeerId;
      }
      mediaCalls.set(remotePeerId, {
        call: incomingCall,
        remoteStream: null,
        peerName: callerName,
      });
      attachMediaCallListeners(incomingCall, callerName);
      incomingCall.answer(localStream);
      broadcastLocalMediaState();
      updateCallControlsUI();
      return;
    }

    if (pendingIncomingCall && pendingIncomingCall !== incomingCall) {
      try {
        pendingIncomingCall.close();
      } catch (_err) {
        // Ignore previous pending close errors.
      }
    }

    pendingIncomingCall = incomingCall;
    pendingIncomingPeerName = callerName;

    if (shouldMaintainCall && (!isCallActive || !localStream)) {
      if (!isRejoiningCall) {
        answerIncomingCall().catch(() => {});
      }
      return;
    }

    incomingCall.on('close', () => {
      if (pendingIncomingCall === incomingCall) {
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        updateCallControlsUI();
      }
    });

    incomingCall.on('error', () => {
      if (pendingIncomingCall === incomingCall) {
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        updateCallControlsUI();
      }
    });

    appendSystemMessage(`${callerName} is calling...`);
    showIncomingCallUI(callerName);
  }

  function toggleMuteMic() {
    if (!isCallActive || !localStream) {
      return;
    }
    const audioTracks = localStream.getAudioTracks();
    if (audioTracks.length === 0) {
      return;
    }
    isMicMuted = !isMicMuted;
    desiredCallMicMuted = isMicMuted;
    for (const track of audioTracks) {
      track.enabled = !isMicMuted;
    }
    if (shouldMaintainCall) {
      saveCallSession(true, isMicMuted, isCamOff);
    }
    broadcastLocalMediaState();
    updateCallControlsUI();
  }

  function toggleCamera() {
    if (!isCallActive || !localStream) {
      return;
    }
    const videoTracks = localStream.getVideoTracks();
    if (videoTracks.length === 0) {
      return;
    }
    isCamOff = !isCamOff;
    desiredCallCamOff = isCamOff;
    for (const track of videoTracks) {
      track.enabled = !isCamOff;
    }
    if (shouldMaintainCall) {
      saveCallSession(true, isMicMuted, isCamOff);
    }
    broadcastLocalMediaState();
    updateCallControlsUI();
  }

  function handlePeerData(sourceConn, data) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') {
      return;
    }

    const entry = connections.get(sourceConn.peer);

    if (data.type === 'HELLO') {
      hasEverConnectedInRoom = true;
      const peerName = sanitizeName(data.name) || 'Guest';
      if (entry) {
        entry.name = peerName;
        if (!entry.announced) {
          entry.announced = true;
          appendSystemMessage(`${peerName} joined the room.`);
        }
      }
      if (role === 'host') {
        const peerList = getHostPeerNamesList();
        broadcastToPeers({ type: 'PEER_LIST', peers: peerList });
        broadcastToPeers({ type: 'SYSTEM', text: `${peerName} joined the room.` }, sourceConn.peer);
      }
      updatePeerCountUI();
      ensureMaintainedCallWithPeers();
      return;
    }

    if (data.type === 'WELCOME') {
      hasEverConnectedInRoom = true;
      if (entry) {
        entry.name = sanitizeName(data.hostName) || 'Host';
      }
      if (Array.isArray(data.peers)) {
        roomPeerNames = data.peers;
      }
      updatePeerCountUI();

      if (data.videoState && data.videoState.hasVideo) {
        applyIncomingVideoSync({
          action: 'sync',
          currentTime: data.videoState.currentTime,
          paused: data.videoState.paused,
          playbackRate: data.videoState.playbackRate,
          senderName: sanitizeName(data.hostName) || 'Host',
        });
      }
      ensureMaintainedCallWithPeers();
      return;
    }

    if (data.type === 'ROOM_CLOSED') {
      sourceConn.__wtRoomClosed = true;
      return;
    }

    if (data.type === 'PEER_LIST') {
      if (Array.isArray(data.peers)) {
        roomPeerNames = data.peers;
        updatePeerCountUI();
      }
      return;
    }

    if (data.type === 'SYSTEM') {
      if (typeof data.text === 'string' && data.text.trim()) {
        appendSystemMessage(data.text.trim());
      }
      return;
    }

    if (data.type === 'CHAT_GIF_CHUNK') {
      handleIncomingGifChunk(sourceConn, data, entry);
      return;
    }

    if (data.type === 'CHAT') {
      const rawText = typeof data.text === 'string' ? data.text.trim() : '';
      const gifId = getCuratedGif(data.gifId)?.id || '';
      const text = rawText === '[GIF]' && gifId ? '' : rawText;

      if (!text && !gifId) {
        return;
      }

      const msgId = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : null;
      const author = sanitizeName(data.author) || (entry ? entry.name : 'Peer');
      const gifAlt = typeof data.gifAlt === 'string' && data.gifAlt.trim() ? data.gifAlt.trim() : 'GIF';
      const timestamp = typeof data.timestamp === 'number' ? data.timestamp : Date.now();

      const activeNow = isChatActiveAndVisible();
      appendChatMessage({
        id: msgId,
        author,
        text,
        gifId,
        gifAlt: gifId ? getCuratedGif(gifId).alt : gifAlt,
        timestamp,
        isSelf: false,
      });

      const notifyText = gifId
        ? text && text !== '[GIF]'
          ? text
          : 'Sent a GIF'
        : text;

      postToParentDrawer({
        type: 'CHAT_RECEIVED',
        id: msgId,
        author,
        text: notifyText,
        timestamp,
        unread: !activeNow,
      });

      if (activeNow) {
        latestIncomingMessageId = null;
        postToParentDrawer({ type: 'CHAT_CLEAR_UNREAD' });
        if (msgId) {
          const senderKey = `${sourceConn.peer}|${author}`;
          if (sendChatSeenReceipt(sourceConn, msgId)) {
            pendingSeenBySender.delete(senderKey);
          } else {
            pendingSeenBySender.set(senderKey, {
              id: msgId,
              sourcePeerId: sourceConn.peer,
            });
          }
        }
      } else {
        playMessageSound();
        if (msgId) {
          latestIncomingMessageId = msgId;
          const senderKey = `${sourceConn.peer}|${author}`;
          pendingSeenBySender.set(senderKey, {
            id: msgId,
            sourcePeerId: sourceConn.peer,
          });
        }
      }

      if (role === 'host') {
        broadcastToPeers(
          {
            type: 'CHAT',
            id: msgId,
            author,
            text,
            gifId: gifId || undefined,
            gifAlt: gifId ? getCuratedGif(gifId).alt : undefined,
            timestamp,
          },
          sourceConn.peer
        );
      }
      return;
    }

    if (data.type === 'CHAT_SEEN') {
      const lastSeenId =
        typeof data.lastSeenId === 'string' && data.lastSeenId.trim() ? data.lastSeenId.trim() : '';
      if (!lastSeenId) {
        return;
      }
      if (outgoingMessageRows.has(lastSeenId)) {
        updateOutgoingSeenReceipt(lastSeenId);
      } else if (role === 'host') {
        broadcastToPeers({ type: 'CHAT_SEEN', lastSeenId }, sourceConn.peer);
      }
      return;
    }

    if (data.type === 'EMOJI_REACTION') {
      const emoji = typeof data.emoji === 'string' ? data.emoji.trim().slice(0, 8) : '';
      if (!emoji) {
        return;
      }
      if (role === 'host') {
        broadcastToPeers({ type: 'EMOJI_REACTION', emoji, senderName: data.senderName }, sourceConn.peer);
      }
      sendToActiveTab({ type: 'EMOJI_REACTION', emoji });
      return;
    }

    if (data.type === 'SHARE_VIDEO' || data.type === 'CHANGE_VIDEO') {
      const url = typeof data.url === 'string' ? data.url.trim() : '';
      if (!isInjectableUrl(url)) {
        return;
      }
      const senderName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : url;
      if (role === 'host') {
        broadcastToPeers({ ...data, senderName }, sourceConn.peer);
      }
      if (data.type === 'CHANGE_VIDEO') {
        navigateToSharedVideo(url, title);
      } else {
        appendSharedVideoCard({ senderName, title, url, currentTime: data.currentTime });
      }
      return;
    }

    if (data.type === 'CAPTION') {
      sendToActiveTab({ type: 'RENDER_CAPTION', text: data.text, original: data.original });
      if (role === 'host') broadcastToPeers(data, sourceConn.peer);
      return;
    }

    if (data.type === 'VIDEO_EVENT' || data.type === 'SYNC_STATE') {
      const senderName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      if (role === 'host') {
        broadcastToPeers(
          {
            ...data,
            senderName,
          },
          sourceConn.peer
        );
      }
      applyIncomingVideoSync({
        ...data,
        senderName,
      });
      return;
    }

    if (data.type === 'CALL_ENDED') {
      const peerName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      if (pendingIncomingCall && pendingIncomingCall.peer === sourceConn.peer) {
        const pending = pendingIncomingCall;
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        try {
          pending.close();
        } catch (_err) {
          // Ignore close error.
        }
      }
      removePeerCallEntry(sourceConn.peer);
      if (isCallActive && mediaCalls.size === 0) {
        stopCall({ notifyPeers: false, reason: `${peerName} ended the call.` });
      } else {
        updateCallControlsUI();
      }
      return;
    }

    if (data.type === 'CALL_DECLINED') {
      const peerName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      removePeerCallEntry(sourceConn.peer);
      appendSystemMessage(`${peerName} declined the call.`);
      if (isCallActive && mediaCalls.size === 0) {
        stopCall({ notifyPeers: false });
      } else {
        updateCallControlsUI();
      }
      return;
    }

    if (data.type === 'CALL_MEDIA_STATE') {
      remoteMediaStates.set(sourceConn.peer, {
        micMuted: Boolean(data.micMuted),
        camOff: Boolean(data.camOff),
      });
      updateRemotePreviewUI();
    }
  }

  function attachHostConnection(conn) {
    const initialName = sanitizeName(conn.metadata && conn.metadata.name) || 'Guest';

    conn.on('open', async () => {
      connections.set(conn.peer, {
        conn,
        name: initialName,
        announced: false,
      });

      updatePeerCountUI();
      flushPendingSeenReceipts();

      const videoState = await refreshTabVideoStatus();
      if (conn.open) {
        conn.send({
          type: 'WELCOME',
          hostName: displayName,
          peers: getHostPeerNamesList(),
          videoState: videoState && videoState.hasVideo ? videoState : null,
        });
        if (
          isAutoSyncEnabled &&
          videoState &&
          videoState.hasVideo &&
          isInjectableUrl(videoState.url) &&
          lastSharedVideoUrl &&
          videoState.url !== lastSharedVideoUrl
        ) {
          saveLastSharedUrl(videoState.url);
          const sharePayload = {
            type: 'SHARE_VIDEO',
            url: videoState.url,
            title: videoState.title || videoState.url,
            currentTime: Number.isFinite(videoState.currentTime) ? videoState.currentTime : 0,
            paused: Boolean(videoState.paused),
            hasVideo: true,
            senderName: displayName,
            timestamp: Date.now(),
          };
          broadcastToPeers(sharePayload);
          appendSystemMessage(`Auto-shared "${sharePayload.title}" with room.`);
        }
      }
    });

    conn.on('data', (data) => {
      handlePeerData(conn, data);
    });

    conn.on('close', () => {
      const existing = connections.get(conn.peer);
      connections.delete(conn.peer);

      if (pendingIncomingCall && pendingIncomingCall.peer === conn.peer) {
        const pending = pendingIncomingCall;
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        try {
          pending.close();
        } catch (_err) {
          // Ignore close error.
        }
      }
      removePeerCallEntry(conn.peer);

      if (!isCleaningUp && existing) {
        const departedName = existing.name || 'Guest';
        appendSystemMessage(`${departedName} left the room.`);
        if (role === 'host') {
          broadcastToPeers({ type: 'PEER_LIST', peers: getHostPeerNamesList() });
          broadcastToPeers({ type: 'SYSTEM', text: `${departedName} left the room.` });
        }
        if (isCallActive && mediaCalls.size === 0) {
          if (shouldMaintainCall) {
            updateCallStatusText('Reconnecting call...', 'ringing');
            updateCallControlsUI();
          } else {
            stopCall({ notifyPeers: false, reason: 'Call ended because peer disconnected.' });
          }
        }
        updatePeerCountUI();
      }
    });

    conn.on('error', (err) => {
      console.warn('[WatchTogether] Host DataChannel error:', err);
    });
  }

  function isFatalPeerError(err) {
    const type = err && err.type ? err.type : '';
    return (
      type === 'invalid-id' ||
      type === 'unavailable-id' ||
      type === 'invalid-key' ||
      type === 'browser-incompatible' ||
      type === 'ssl-unavailable'
    );
  }

  function createRoom(attempt = 0, fixedRoomId = null) {
    if (typeof window.Peer !== 'function') {
      showAlert('PeerJS failed to load locally. Reload the extension and try again.');
      setStatusBadge('error', 'PeerJS missing');
      return;
    }

    const isHardFormatError = (err) => {
      const type = err && err.type ? err.type : '';
      return (
        type === 'invalid-id' ||
        type === 'invalid-key' ||
        type === 'browser-incompatible' ||
        type === 'ssl-unavailable'
      );
    };

    const isRejoin = Boolean(fixedRoomId);
    const shouldPersistHostRoom = () => isRejoin || opened || hasEverConnectedInRoom;
    hideAlert();
    cleanupPeer({ preserveReconnect: isRejoin, preserveCallState: isRejoin || shouldMaintainCall });
    persistDisplayName(displayNameInput.value);
    setLobbyBusy(true);
    setStatusBadge('connecting', isRejoin ? 'Reopening' : 'Creating');

    const candidateRoomId = fixedRoomId || generateRoomId();
    const hostPeer = new window.Peer(candidateRoomId, buildPeerOptions());
    peer = hostPeer;
    if (isRejoin) {
      role = 'host';
      currentRoomId = candidateRoomId;
      showActiveRoomView();
      setStatusBadge('connecting', 'Reopening');
    }

    let opened = false;

    const scheduleHostReopen = (statusLabel = 'Reconnecting', delayMs = 1500) => {
      cleanupPeer({ preserveReconnect: true, preserveCallState: true });
      role = 'host';
      currentRoomId = candidateRoomId;
      showActiveRoomView();
      setStatusBadge('connecting', statusLabel);
      reconnectTimer = setTimeout(() => createRoom(attempt + 1, candidateRoomId), delayMs);
    };

    connectTimeoutId = setTimeout(() => {
      if (peer !== hostPeer || isCleaningUp || opened) {
        return;
      }
      if (shouldPersistHostRoom()) {
        scheduleHostReopen('Reconnecting', Math.min(3000, 1200 + attempt * 250));
        return;
      }
      clearRoomSession();
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Timeout');
      showAlert('Timed out connecting to PeerJS signaling server. Check your network and try again.');
    }, CONNECT_TIMEOUT_MS);

    hostPeer.on('open', (id) => {
      if (peer !== hostPeer || isCleaningUp) {
        return;
      }
      clearConnectTimeout();
      clearReconnectTimer();
      opened = true;
      hasEverConnectedInRoom = true;
      role = 'host';
      currentRoomId = id;
      setLobbyBusy(false);
      saveRoomSession(id, 'host');
      showActiveRoomView();
      appendSystemMessage(
        isRejoin
          ? `Reconnected as Host in room ${id}.`
          : `Room ${id} created. Share the Room ID with a friend.`
      );
      refreshTabVideoStatus().then((st) => {
        if (!isRejoin && !lastSharedVideoUrl && st && st.url && isInjectableUrl(st.url)) {
          saveLastSharedUrl(st.url);
        }
      });
    });

    hostPeer.on('connection', (conn) => {
      if (peer !== hostPeer || isCleaningUp) {
        conn.close();
        return;
      }
      attachHostConnection(conn);
    });

    hostPeer.on('call', (incomingCall) => {
      handleIncomingMediaCall(hostPeer, incomingCall);
    });

    hostPeer.on('disconnected', () => {
      if (peer !== hostPeer || isCleaningUp || hostPeer.destroyed) {
        return;
      }
      // Attempt signaling reconnection while active DataChannels remain alive.
      try {
        hostPeer.reconnect();
      } catch (_err) {
        // Ignore if already destroyed.
      }
    });

    hostPeer.on('error', (err) => {
      if (peer !== hostPeer || isCleaningUp) {
        return;
      }
      if (!opened && err && err.type === 'unavailable-id') {
        if (shouldPersistHostRoom()) {
          scheduleHostReopen(
            'Reopening',
            Math.min(3000, REJOIN_RETRY_BASE_MS + attempt * 400)
          );
          return;
        }
        if (!fixedRoomId && attempt < MAX_HOST_ID_RETRIES) {
          createRoom(attempt + 1);
          return;
        }
      }
      if (shouldPersistHostRoom() && !isHardFormatError(err)) {
        if (opened && getOpenConnections().length > 0 && !isFatalPeerError(err)) {
          showAlert(describePeerError(err, candidateRoomId));
          return;
        }
        scheduleHostReopen('Reconnecting', Math.min(3000, 1500 + attempt * 250));
        return;
      }
      // Keep active DataChannel room & video sync intact on non-fatal media/signaling errors.
      if (opened && !isFatalPeerError(err) && getOpenConnections().length > 0) {
        showAlert(describePeerError(err, candidateRoomId));
        return;
      }
      clearRoomSession();
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Error');
      showAlert(describePeerError(err, candidateRoomId));
    });
  }

  function joinRoom(rawRoomId, options = {}) {
    const { isAutoReconnect = false, retryAttempt = 0 } = options;
    const targetRoomId = extractRoomIdFromInput(rawRoomId);
    if (!targetRoomId) {
      showAlert('Enter a Room ID to join.');
      roomIdInput.focus();
      return;
    }

    if (!PEER_ID_REGEX.test(targetRoomId)) {
      showAlert('Invalid Room ID format. Use letters, numbers, hyphens, or underscores.');
      roomIdInput.focus();
      return;
    }

    if (typeof window.Peer !== 'function') {
      showAlert('PeerJS failed to load locally. Reload the extension and try again.');
      setStatusBadge('error', 'PeerJS missing');
      return;
    }

    hideAlert();
    cleanupPeer({ preserveReconnect: isAutoReconnect, preserveCallState: isAutoReconnect || shouldMaintainCall });
    persistDisplayName(displayNameInput.value);
    setLobbyBusy(true);
    setStatusBadge('connecting', isAutoReconnect ? 'Reconnecting' : 'Joining');

    const guestPeer = new window.Peer(buildPeerOptions());
    peer = guestPeer;
    role = 'guest';
    currentRoomId = targetRoomId;
    saveRoomSession(targetRoomId, 'guest');
    if (isAutoReconnect) {
      hasEverConnectedInRoom = true;
      showActiveRoomView();
      setStatusBadge('connecting', 'Reconnecting');
    }
    let hasJoinedRoom = false;

    const scheduleGuestReconnect = (statusLabel = 'Reconnecting') => {
      cleanupPeer({ preserveReconnect: true, preserveCallState: true });
      role = 'guest';
      currentRoomId = targetRoomId;
      showActiveRoomView();
      setStatusBadge('connecting', statusLabel);
      const delayMs = Math.min(3000, GUEST_RECONNECT_DELAY_MS + retryAttempt * 200);
      reconnectTimer = setTimeout(() => {
        joinRoom(targetRoomId, { isAutoReconnect: true, retryAttempt: retryAttempt + 1 });
      }, delayMs);
    };

    connectTimeoutId = setTimeout(() => {
      if (peer !== guestPeer || isCleaningUp) {
        return;
      }
      if (isAutoReconnect || hasEverConnectedInRoom || hasJoinedRoom) {
        scheduleGuestReconnect();
        return;
      }
      clearRoomSession();
      cleanupPeer();
      showLobbyView();
      setStatusBadge('disconnected', 'Offline');
      showAlert('Connection timed out. Verify the Room ID and make sure the host is online.');
    }, CONNECT_TIMEOUT_MS);

    guestPeer.on('open', () => {
      if (peer !== guestPeer || isCleaningUp || hasJoinedRoom) {
        return;
      }

      const conn = guestPeer.connect(targetRoomId, {
        reliable: true,
        metadata: { name: displayName },
      });
      pendingGuestConn = conn;

      conn.on('open', () => {
        if (peer !== guestPeer || isCleaningUp) {
          return;
        }
        clearConnectTimeout();
        clearReconnectTimer();
        pendingGuestConn = null;
        hasJoinedRoom = true;
        hasEverConnectedInRoom = true;
        connections.set(conn.peer, {
          conn,
          name: 'Host',
          announced: true,
        });

        setLobbyBusy(false);
        saveRoomSession(targetRoomId, 'guest');
        showActiveRoomView();
        appendSystemMessage(
          isAutoReconnect
            ? `Reconnected to room ${targetRoomId}.`
            : `Joined room ${targetRoomId}.`
        );

        conn.send({
          type: 'HELLO',
          name: displayName,
        });

        flushPendingSeenReceipts();
        refreshTabVideoStatus();
      });

      conn.on('data', (data) => {
        handlePeerData(conn, data);
      });

      conn.on('close', () => {
        if (isCleaningUp) {
          return;
        }
        const wasOpen = connections.has(conn.peer);
        if (!conn.__wtRoomClosed && (wasOpen || isAutoReconnect || hasEverConnectedInRoom)) {
          if (wasOpen) {
            appendSystemMessage('Host navigating or reconnecting...');
          }
          scheduleGuestReconnect();
          return;
        }

        clearRoomSession();
        cleanupPeer();
        showLobbyView();
        setStatusBadge('disconnected', 'Offline');
        if (wasOpen) {
          appendSystemMessage('Host closed the room.');
          showAlert('Host disconnected from the room.', 'info');
        } else {
          showAlert('Could not establish DataChannel with the host.');
        }
      });

      conn.on('error', (err) => {
        if (isCleaningUp) {
          return;
        }
        console.warn('[WatchTogether] Guest DataChannel error:', err);
      });
    });

    guestPeer.on('call', (incomingCall) => {
      handleIncomingMediaCall(guestPeer, incomingCall);
    });

    guestPeer.on('disconnected', () => {
      if (peer !== guestPeer || isCleaningUp || guestPeer.destroyed) {
        return;
      }
      try {
        guestPeer.reconnect();
      } catch (_err) {
        // Ignore if already destroyed.
      }
    });

    guestPeer.on('error', (err) => {
      if (peer !== guestPeer || isCleaningUp) {
        return;
      }
      // Keep active DataChannel room & video sync intact on non-fatal media/signaling errors.
      if (hasJoinedRoom && !isFatalPeerError(err) && getOpenConnections().length > 0) {
        showAlert(describePeerError(err, targetRoomId));
        return;
      }
      const retryableErr =
        err &&
        (err.type === 'peer-unavailable' ||
          err.type === 'network' ||
          err.type === 'server-error' ||
          err.type === 'socket-error' ||
          err.type === 'socket-closed');
      if (!hasJoinedRoom && (isAutoReconnect || hasEverConnectedInRoom) && retryableErr) {
        scheduleGuestReconnect();
        return;
      }
      if ((hasJoinedRoom || isAutoReconnect || hasEverConnectedInRoom) && !isFatalPeerError(err)) {
        scheduleGuestReconnect();
        return;
      }
      clearRoomSession();
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Error');
      showAlert(describePeerError(err, targetRoomId));
    });
  }

  function describePeerError(err, targetId) {
    const type = err && err.type ? err.type : '';
    switch (type) {
      case 'peer-unavailable':
        return `Room "${targetId}" was not found. Check the Room ID and try again.`;
      case 'unavailable-id':
        return 'Room ID is already in use. Please try creating a new room.';
      case 'invalid-id':
        return 'Invalid Room ID format.';
      case 'network':
      case 'server-error':
      case 'socket-error':
      case 'socket-closed':
        return 'Unable to reach PeerJS signaling server. Check your internet connection.';
      case 'webrtc':
        return 'WebRTC connection failed. A firewall or strict NAT may be blocking peer connections (configure Metered TURN in Settings).';
      default:
        return err && err.message ? err.message : 'Peer connection error occurred.';
    }
  }

  async function leaveRoom() {
    const leftRoom = currentRoomId;
    if (isTranslating) {
      isTranslating = false;
      if (translateToggle) {
        translateToggle.checked = false;
      }
      setTranslationStatus('Off');
      chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' }).catch(() => {});
      sendToActiveTab({ type: 'CLEAR_CAPTION' }).catch(() => {});
    }
    if (isCallActive || mediaCalls.size > 0 || pendingIncomingCall) {
      stopCall({ notifyPeers: true });
    }
    if (role === 'host' && getOpenConnections().length > 0) {
      broadcastToPeers({ type: 'ROOM_CLOSED' });
    }
    await clearRoomSession();
    cleanupPeer();
    showLobbyView();
    setStatusBadge('disconnected', 'Offline');
    notifyHostDockRoomState();
    if (leftRoom) {
      appendSystemMessage(`Left room ${leftRoom}.`);
    }
  }

  async function copyActiveRoomId() {
    if (!currentRoomId) {
      return;
    }
    try {
      await navigator.clipboard.writeText(currentRoomId);
      copyRoomBtn.textContent = 'Copied!';
      if (copyResetTimer) {
        clearTimeout(copyResetTimer);
      }
      copyResetTimer = setTimeout(() => {
        copyRoomBtn.textContent = 'Copy';
        copyResetTimer = null;
      }, 1600);
    } catch (_err) {
      showAlert('Clipboard write failed. Copy the Room ID manually.');
    }
  }

  async function navigateToSharedVideo(url, title) {
    if (!isInjectableUrl(url)) return;
    let targetTabId = isEmbeddedInDrawer && typeof hostTabId === 'number' ? hostTabId : null;
    if (typeof targetTabId !== 'number') {
      const tab = await getCurrentActiveTab();
      if (!tab || typeof tab.id !== 'number') return;
      targetTabId = tab.id;
    }
    activeTabId = targetTabId;
    isRemoteNavigating = true;
    await saveLastSharedUrl(url);
    if (remoteNavigationTimer) clearTimeout(remoteNavigationTimer);
    remoteNavigationTimer = setTimeout(() => {
      isRemoteNavigating = false;
      remoteNavigationTimer = null;
    }, 3000);
    try {
      await chrome.tabs.update(targetTabId, { url });
      appendVideoSwitchToast(title || url);
    } catch (error) {
      showAlert(`Could not open the shared video: ${error && error.message ? error.message : 'tab update failed'}`);
    }
  }

  function appendSharedVideoCard({ senderName, title, url, currentTime }) {
    if (chatEmptyStateEl) {
      chatEmptyStateEl.classList.add('hidden');
    }
    const card = document.createElement('div');
    card.className = 'chat-share-card';

    const label = document.createElement('span');
    label.className = 'chat-share-label';
    const timeLabel = typeof currentTime === 'number' && currentTime > 0 ? ` (${formatDuration(currentTime)})` : '';
    label.textContent = `${senderName}: ${title}${timeLabel}`;
    label.title = url;

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn btn-primary btn-xxs';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', () => {
      if (!isInjectableUrl(url)) {
        return;
      }
      if (isEmbeddedInDrawer && typeof hostTabId === 'number' && chrome.tabs && chrome.tabs.update) {
        chrome.tabs.update(hostTabId, { url }).catch(() => {
          if (chrome.tabs.create) {
            chrome.tabs.create({ url }).catch(() => {
              window.open(url, '_blank', 'noopener');
            });
          }
        });
        return;
      }
      if (chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url }).catch(() => {
          window.open(url, '_blank', 'noopener');
        });
      } else {
        window.open(url, '_blank', 'noopener');
      }
    });

    card.appendChild(label);
    card.appendChild(openBtn);
    chatMessagesEl.appendChild(card);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  function sendEmojiReaction(rawEmoji) {
    const emoji = typeof rawEmoji === 'string' ? rawEmoji.trim().slice(0, 8) : '';
    if (!emoji) {
      return;
    }
    // Always spawn locally immediately, and broadcast if connected to peers.
    sendToActiveTab({ type: 'EMOJI_REACTION', emoji });
    if (getOpenConnections().length > 0) {
      broadcastToPeers({
        type: 'EMOJI_REACTION',
        emoji,
        senderName: displayName,
        timestamp: Date.now(),
      });
    }
  }

  async function shareCurrentVideo() {
    if (getOpenConnections().length === 0) {
      showAlert('Connect with at least one peer before sharing a video.', 'info');
      return;
    }
    const state = await refreshTabVideoStatus();
    if (!state || !state.hasVideo || !state.url || !isInjectableUrl(state.url)) {
      showAlert('Open an HTTP/HTTPS video page before sharing.');
      return;
    }
    await saveLastSharedUrl(state.url);
    const payload = {
      type: 'CHANGE_VIDEO',
      url: state.url,
      title: state.title || state.url,
    };
    broadcastToPeers(payload);
    appendSystemMessage(`Shared "${payload.title}" with room.`);
  }

  async function syncCurrentVideoNow() {
    if (getOpenConnections().length === 0) {
      showAlert('Connect with at least one peer before syncing playback.', 'info');
      return;
    }

    const state = await refreshTabVideoStatus();
    if (!state || !state.ok || !state.hasVideo) {
      showAlert('No video player detected on the active tab.');
      return;
    }

    const payload = {
      type: 'SYNC_STATE',
      action: 'sync',
      currentTime: state.currentTime,
      paused: state.paused,
      playbackRate: Number.isFinite(state.playbackRate) ? state.playbackRate : 1,
      force: true,
      senderName: displayName,
      timestamp: Date.now(),
    };

    broadcastToPeers(payload);
    syncActivityTextEl.textContent = `You synced · ${formatDuration(state.currentTime)}`;
  }

  function hideGifPicker() {
    if (!gifPickerPanelEl || !gifPickerBtn) {
      return;
    }
    gifPickerPanelEl.classList.add('hidden');
    gifPickerBtn.setAttribute('aria-expanded', 'false');
    gifPickerBtn.classList.remove('is-active');
  }

  function toggleGifPicker() {
    if (!gifPickerPanelEl || !gifPickerBtn || getOpenConnections().length === 0) {
      return;
    }
    const willShow = gifPickerPanelEl.classList.contains('hidden');
    gifPickerPanelEl.classList.toggle('hidden', !willShow);
    gifPickerBtn.setAttribute('aria-expanded', String(willShow));
    gifPickerBtn.classList.toggle('is-active', willShow);
  }

  async function sendGifAssetChunks(gif, messageId, timestamp) {
    const response = await fetch(gif.src);
    if (!response.ok) throw new Error('Unable to read bundled GIF.');
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_GIF_TRANSFER_BYTES) {
      throw new Error('GIF is too large to send to room peers.');
    }
    const base64 = arrayBufferToBase64(buffer);
    const total = Math.ceil(base64.length / GIF_CHUNK_CHARS);
    for (let index = 0; index < total; index += 1) {
      broadcastToPeers({
        type: 'CHAT_GIF_CHUNK',
        transferId: messageId,
        id: messageId,
        author: displayName,
        gifId: gif.id,
        gifAlt: gif.alt,
        timestamp,
        index,
        total,
        chunk: base64.slice(index * GIF_CHUNK_CHARS, (index + 1) * GIF_CHUNK_CHARS),
      });
    }
  }

  function sendGifMessage(gifId) {
    if (getOpenConnections().length === 0) {
      showAlert('Connect with a peer before sending GIFs.', 'info');
      return false;
    }
    const gif = getCuratedGif(gifId);
    if (!gif) return false;
    const id = generateMessageId();
    const timestamp = Date.now();
    const payload = {
      type: 'CHAT',
      id,
      author: displayName,
      text: '[GIF]',
      gifId: gif.id,
      gifAlt: gif.alt,
      timestamp,
    };

    broadcastToPeers(payload);
    appendChatMessage({
      id,
      author: displayName,
      text: '[GIF]',
      gifId: gif.id,
      gifAlt: gif.alt,
      timestamp,
      isSelf: true,
    });

    hideGifPicker();
    sendGifAssetChunks(gif, id, timestamp).catch((error) => {
      console.warn('[WatchTogether] Could not send GIF data to peers:', error);
      showAlert('Could not share the GIF with your room. Reload the extension and try again.');
    });
    return true;
  }

  function sendChatMessage(rawText) {
    const text = rawText.trim();
    if (!text) {
      return;
    }

    if (getOpenConnections().length === 0) {
      showAlert('Connect with a peer before sending messages.', 'info');
      return;
    }

    const id = generateMessageId();
    const timestamp = Date.now();
    const payload = {
      type: 'CHAT',
      id,
      author: displayName,
      text: text.slice(0, 1000),
      timestamp,
    };

    broadcastToPeers(payload);
    appendChatMessage({
      id,
      author: displayName,
      text: payload.text,
      timestamp,
      isSelf: true,
    });
    chatInput.value = '';
    chatInput.focus();
  }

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
      if (savedName) {
        displayName = savedName;
      }
      const savedTurn = stored[STORAGE_KEY_TURN];
      if (savedTurn && typeof savedTurn === 'object') {
        turnSettings = {
          urls: typeof savedTurn.urls === 'string' ? savedTurn.urls : '',
          username: typeof savedTurn.username === 'string' ? savedTurn.username : '',
          credential: typeof savedTurn.credential === 'string' ? savedTurn.credential : '',
        };
      }
      if (typeof stored[STORAGE_KEY_SARVAM_API] === 'string') {
        sarvamApiKeyInput.value = stored[STORAGE_KEY_SARVAM_API];
      }
      if (typeof stored[STORAGE_KEY_AUTO_SYNC] === 'boolean') {
        isAutoSyncEnabled = stored[STORAGE_KEY_AUTO_SYNC];
      }
      if (typeof stored[STORAGE_KEY_CHAT_SOUND_MUTED] === 'boolean') {
        isChatSoundMuted = stored[STORAGE_KEY_CHAT_SOUND_MUTED];
      }
    } catch (_err) {
      // Fallback to defaults.
    }
    displayNameInput.value = displayName;
    autoSyncToggle.checked = isAutoSyncEnabled;
    updateChatSoundBtnUI();
    turnUrlsInput.value = turnSettings.urls;
    turnUsernameInput.value = turnSettings.username;
    turnCredentialInput.value = turnSettings.credential;
    updateIceBadgeUI();
    applyUpdatedIceConfigToActivePeer();
  }

  function persistDisplayName(value) {
    const clean = sanitizeName(value) || generateDefaultName();
    displayName = clean;
    displayNameInput.value = clean;
    chrome.storage.local.set({ [STORAGE_KEY_NAME]: clean }).catch(() => {});
  }

  function persistSarvamApiKey(value) {
    chrome.storage.local.set({ [STORAGE_KEY_SARVAM_API]: value }).catch(() => {});
  }

  function handleLocalVideoEvent(message) {
    if (!message || message.type !== 'VIDEO_EVENT') {
      return;
    }
    if (message.eventId) {
      if (seenVideoEventIds.has(message.eventId)) {
        return;
      }
      seenVideoEventIds.add(message.eventId);
      if (seenVideoEventIds.size > 50) {
        const oldest = seenVideoEventIds.values().next().value;
        seenVideoEventIds.delete(oldest);
      }
    }
    if (!isAutoSyncEnabled || getOpenConnections().length === 0) {
      return;
    }

    const payload = {
      type: 'VIDEO_EVENT',
      action: message.action,
      currentTime: message.currentTime,
      paused: message.paused,
      playbackRate: Number.isFinite(message.playbackRate) ? message.playbackRate : 1,
      senderName: displayName,
      timestamp: Date.now(),
    };

    broadcastToPeers(payload);

    const verb =
      message.action === 'play'
        ? 'Played'
        : message.action === 'pause'
          ? 'Paused'
          : message.action === 'ratechange'
            ? `Speed ${formatPlaybackRate(message.playbackRate)}`
            : 'Seeked';
    syncActivityTextEl.textContent = `You: ${verb} · ${formatDuration(message.currentTime)}`;
  }

  // Event Listeners
  hideDrawerBtn.addEventListener('click', () => {
    if (isEmbeddedInDrawer) {
      try {
        window.parent.postMessage({ type: 'WT_CLOSE_DRAWER' }, '*');
      } catch (_err) {
        // Ignore postMessage errors.
      }
      try {
        chrome.runtime.sendMessage({ type: 'WT_CLOSE_DRAWER' }).catch(() => {});
      } catch (_err) {
        // Ignore runtime fallback errors.
      }
      return;
    }
    try {
      window.close();
    } catch (_err) {
      // Ignore close errors.
    }
  });

  document.addEventListener('keydown', (event) => {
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
    const currentlyExpanded = !toolsBodyEl.classList.contains('hidden');
    setToolsExpanded(!currentlyExpanded);
  });

  toolsToggleBar.addEventListener('click', () => {
    const currentlyExpanded = !toolsBodyEl.classList.contains('hidden');
    setToolsExpanded(!currentlyExpanded);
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
  });
  shareVideoBtn.addEventListener('click', shareCurrentVideo);

  emojiBarEl.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('.emoji-btn') : null;
    if (!btn) {
      return;
    }
    const emoji = btn.getAttribute('data-emoji') || btn.textContent;
    sendEmojiReaction(emoji);
  });

  grantMediaBtn.addEventListener('click', openPermissionsPage);
  callToggleBtn.addEventListener('click', startCall);
  muteMicBtn.addEventListener('click', toggleMuteMic);
  toggleCamBtn.addEventListener('click', toggleCamera);
  answerCallBtn.addEventListener('click', answerIncomingCall);
  declineCallBtn.addEventListener('click', declineIncomingCall);

  remoteVideoTileEl.addEventListener('click', () => {
    if (remoteVideoEl.srcObject) {
      remoteVideoEl.muted = false;
      remoteVideoEl.play().catch(() => {});
    }
  });

  createRoomBtn.addEventListener('click', () => createRoom(0));

  joinRoomForm.addEventListener('submit', (event) => {
    event.preventDefault();
    joinRoom(roomIdInput.value);
  });

  leaveRoomBtn.addEventListener('click', leaveRoom);
  copyRoomBtn.addEventListener('click', copyActiveRoomId);
  syncNowBtn.addEventListener('click', syncCurrentVideoNow);
  refreshTabBtn.addEventListener('click', refreshTabVideoStatus);
  alertDismissBtn.addEventListener('click', hideAlert);

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    sendChatMessage(chatInput.value);
  });

  if (chatSoundBtn) {
    chatSoundBtn.addEventListener('click', () => {
      isChatSoundMuted = !isChatSoundMuted;
      updateChatSoundBtnUI();
      chrome.storage.local.set({ [STORAGE_KEY_CHAT_SOUND_MUTED]: isChatSoundMuted }).catch(() => {});
    });
  }

  if (gifPickerBtn) {
    gifPickerBtn.addEventListener('click', toggleGifPicker);
  }
  if (gifPickerPanelEl) {
    gifPickerPanelEl.addEventListener('click', (event) => {
      const option = event.target && event.target.closest ? event.target.closest('[data-gif-id]') : null;
      if (option && sendGifMessage(option.getAttribute('data-gif-id')) && chatInput && !chatInput.disabled) {
        chatInput.focus();
      }
    });
  }
  function isTextEntryElement(el) {
    if (!el || !(el instanceof HTMLElement)) {
      return false;
    }
    if (el.isContentEditable) {
      return true;
    }
    const tag = el.tagName;
    if (tag === 'TEXTAREA') {
      return !el.disabled && !el.readOnly;
    }
    if (tag === 'INPUT') {
      if (el.disabled || el.readOnly) {
        return false;
      }
      const type = String(el.type || 'text').toLowerCase();
      return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color', 'hidden'].includes(type);
    }
    return false;
  }

  let lastFocusedTextEntryEl = null;
  let lastReportedTypingActive = false;
  let typingFocusOutTimer = null;

  function reportDrawerTypingState(active) {
    if (!isEmbeddedInDrawer) {
      return;
    }
    const next = Boolean(active) && !isDrawerCollapsed;
    if (next === lastReportedTypingActive) {
      return;
    }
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
    const target = event.target;
    if (isTextEntryElement(target)) {
      lastFocusedTextEntryEl = target;
      reportDrawerTypingState(true);
    }
  });

  document.addEventListener('focusout', () => {
    if (typingFocusOutTimer) {
      clearTimeout(typingFocusOutTimer);
    }
    // Keep the typing lock armed while the user stays inside the drawer (even when clicking
    // Send, Emoji, or GIF buttons); only clicking the host page or closing drawer unlocks.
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

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && gifPickerPanelEl && !gifPickerPanelEl.classList.contains('hidden')) {
      hideGifPicker();
    }
  });
  displayNameInput.addEventListener('change', () => {
    persistDisplayName(displayNameInput.value);
  });

  displayNameInput.addEventListener('blur', () => {
    persistDisplayName(displayNameInput.value);
  });

  function setTranslationStatus(text, tone) {
    if (!translationStatusEl) {
      return;
    }
    translationStatusEl.textContent = text;
    translationStatusEl.classList.remove('is-active', 'is-error');
    if (tone === 'active') {
      translationStatusEl.classList.add('is-active');
    } else if (tone === 'error') {
      translationStatusEl.classList.add('is-error');
    }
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
    if (isTranslating) chrome.runtime.sendMessage({
      type: 'UPDATE_TRANSLATION_CONFIG', config: { sourceLang: sourceLangSelect.value },
    }).catch(() => {});
  });
  targetLangSelect.addEventListener('change', () => {
    if (isTranslating) chrome.runtime.sendMessage({
      type: 'UPDATE_TRANSLATION_CONFIG', config: { targetLang: targetLangSelect.value },
    }).catch(() => {});
  });
  sarvamApiKeyInput.addEventListener('change', () => persistSarvamApiKey(sarvamApiKeyInput.value));
  sarvamApiKeyInput.addEventListener('blur', () => persistSarvamApiKey(sarvamApiKeyInput.value));

  async function handleLocalUrlChange(url, title) {
    if (isRemoteNavigating || !isInjectableUrl(url)) {
      return;
    }
    let state = await refreshTabVideoStatus();
    if (!isAutoSyncEnabled || getOpenConnections().length === 0) {
      return;
    }
    if (url === lastSharedVideoUrl) {
      return;
    }
    if (!state || !state.hasVideo) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      if (getOpenConnections().length === 0) {
        return;
      }
      state = await refreshTabVideoStatus();
    }
    if (!state || !state.hasVideo || !isInjectableUrl(state.url) || state.url !== url) {
      return;
    }
    await saveLastSharedUrl(url);
    const payload = {
      type: 'CHANGE_VIDEO',
      url,
      title: (typeof title === 'string' && title.trim()) || state.title || url,
    };
    broadcastToPeers(payload);
    appendSystemMessage(`Auto-shared "${payload.title}" with room.`);
  }

  window.addEventListener('message', (event) => {
    if (!isEmbeddedInDrawer || event.source !== window.parent) {
      return;
    }
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== 'wt-drawer-host') {
      return;
    }
    if (data.type === 'DRAWER_STATE') {
      isDrawerCollapsed = Boolean(data.collapsed);
      if (isDrawerCollapsed) {
        if (typingFocusOutTimer) {
          clearTimeout(typingFocusOutTimer);
          typingFocusOutTimer = null;
        }
        lastFocusedTextEntryEl = null;
        lastReportedTypingActive = false;
      } else if (isTextEntryElement(document.activeElement)) {
        lastFocusedTextEntryEl = document.activeElement;
        reportDrawerTypingState(true);
      }
      notifyHostDockRoomState();
      if (!isDrawerCollapsed) {
        flushPendingSeenReceipts();
        resumeCallMediaPlayback();
      }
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
      leaveRoom();
      return;
    }
    if (data.type === 'WT_ANSWER_INCOMING_CALL') {
      answerIncomingCall();
      return;
    }
    if (data.type === 'WT_DECLINE_INCOMING_CALL') {
      declineIncomingCall();
      return;
    }
    if (data.type === 'FOCUS_ROOM_LOBBY') {
      setToolsExpanded(true);
      if (!currentRoomId && roomIdInput) {
        roomIdInput.focus();
      }
      return;
    }
    if (data.type === 'WT_COPY_INVITE' && typeof data.text === 'string') {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(data.text).catch(() => {});
      }
      return;
    }
    if (data.type === 'VIDEO_RESPONSE' && data.requestId) {
      const resolver = pendingParentRequests.get(data.requestId);
      if (resolver) {
        pendingParentRequests.delete(data.requestId);
        resolver(data.response || { ok: true });
      }
      return;
    }
    if (data.type === 'VIDEO_URL_CHANGED') {
      handleLocalUrlChange(data.url, data.title);
      return;
    }
    if (data.type === 'VIDEO_EVENT') {
      handleLocalVideoEvent(data);
    }
  });

  // Listen for local video play/pause/seek events from active tab's content.js
  // and permission updates from permissions.js.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'MEDIA_PERMISSIONS_UPDATED') {
      refreshMediaPermissionsUI();
      return false;
    }

    if (message.type === 'WT_ANSWER_INCOMING_CALL' || message.type === 'WT_DECLINE_INCOMING_CALL') {
      if (typeof message.tabId === 'number') {
        const expectedTabId = isEmbeddedInDrawer ? hostTabId : activeTabId;
        if (typeof expectedTabId === 'number' && message.tabId !== expectedTabId) {
          return false;
        }
      }
      if (message.type === 'WT_ANSWER_INCOMING_CALL') {
        answerIncomingCall();
      } else {
        declineIncomingCall();
      }
      return false;
    }

    if (message.type === 'TRANSLATION_STATUS') {
      if (!isTranslating) {
        return false;
      }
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
        if (snippet) {
          setTranslationStatus(`Heard · ${snippet}`, 'active');
        }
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
      if (!isTranslating) {
        return false;
      }
      const errorText = message.error || 'Live translation failed.';
      setTranslationStatus(errorText, 'error');
      showAlert(errorText);
      translateToggle.checked = false;
      isTranslating = false;
      chrome.runtime.sendMessage({ type: 'STOP_TRANSLATION' }).catch(() => {});
      return false;
    }
    if (message.type === 'TRANSLATION_CAPTION') {
      if (!isTranslating) {
        return false;
      }
      const captionText = typeof message.text === 'string' ? message.text.trim() : '';
      if (!captionText) {
        return false;
      }
      const snippet = captionText.length > 38 ? `${captionText.slice(0, 38)}…` : captionText;
      setTranslationStatus(`Live · ${snippet}`, 'active');
      const caption = { type: 'CAPTION', text: captionText, original: message.original };
      broadcastToPeers(caption);
      sendToActiveTab({ type: 'RENDER_CAPTION', text: caption.text, original: caption.original });
      return false;
    }

    if (message.type === 'VIDEO_URL_CHANGED' || message.type === 'TAB_URL_CHANGED') {
      const msgTabId = typeof message.tabId === 'number' ? message.tabId : sender?.tab?.id ?? null;
      if (isEmbeddedInDrawer) {
        if (typeof hostTabId === 'number' && msgTabId !== null && msgTabId !== hostTabId) {
          return false;
        }
      } else if (activeTabId !== null && msgTabId !== null && msgTabId !== activeTabId) {
        return false;
      }
      handleLocalUrlChange(message.url, message.title);
      return false;
    }

    if (message.type !== 'VIDEO_EVENT') {
      return false;
    }

    if (sender && sender.tab) {
      if (isEmbeddedInDrawer) {
        if (typeof hostTabId === 'number' && sender.tab.id !== hostTabId) {
          return false;
        }
      } else {
        if (sender.tab.active === false) {
          return false;
        }
        if (activeTabId !== null && sender.tab.id !== activeTabId) {
          return false;
        }
      }
    }

    handleLocalVideoEvent(message);
    return false;
  });

  chrome.tabs.onActivated.addListener((activeInfo) => {
    if (isEmbeddedInDrawer) {
      return;
    }
    if (activeInfo && typeof activeInfo.tabId === 'number') {
      activeTabId = activeInfo.tabId;
      refreshTabVideoStatus();
      if (isAutoSyncEnabled) {
        chrome.tabs.get(activeInfo.tabId).then((tab) => handleLocalUrlChange(tab.url, tab.title)).catch(() => {});
      }
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (isEmbeddedInDrawer) {
      return;
    }
    if (tabId === activeTabId && (changeInfo.status === 'complete' || changeInfo.url)) {
      refreshTabVideoStatus();
    }
  });

  window.addEventListener('focus', () => {
    refreshMediaPermissionsUI();
    flushPendingSeenReceipts();
    resumeCallMediaPlayback();
  });

  window.addEventListener('resize', () => {
    resumeCallMediaPlayback();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshMediaPermissionsUI();
      flushPendingSeenReceipts();
      resumeCallMediaPlayback();
      if (pendingIncomingCall) {
        chrome.runtime
          .sendMessage({ type: 'INCOMING_CALL_CLEAR', notificationOnly: true })
          .catch(() => {});
      }
    } else if (pendingIncomingCall) {
      chrome.runtime
        .sendMessage({
          type: 'INCOMING_CALL_NOTIFY',
          callerName: pendingIncomingPeerName,
          playRingtone: false,
          showSystemNotification: true,
        })
        .catch(() => {});
    }
  });

  window.addEventListener('beforeunload', () => {
    cleanupPeer({ preserveReconnect: true, preserveCallState: true });
  });

  window.addEventListener('pointerdown', () => {
    flushPendingSeenReceipts();
  });

  // Initialize & auto-rejoin saved session after page reload or cross-site navigation
  async function initializeSidepanel() {
    if (isEmbeddedInDrawer) {
      postToParentDrawer({ type: 'IFRAME_READY' });
    }
    await loadSavedProfile();
    await resolveHostTabContext();
    await refreshTabVideoStatus();
    await refreshMediaPermissionsUI();
    updateChatComposerState();
    if (isEmbeddedInDrawer) {
      postToParentDrawer({ type: 'IFRAME_READY' });
    }

    try {
      let session = null;
      try {
        session = await chrome.storage.session.get([
          'roomId',
          'role',
          'drawerOpen',
          'sessionTabId',
          'lastSharedUrl',
          'callActive',
          'callMicMuted',
          'callCamOff',
        ]);
      } catch (_storageErr) {
        session = null;
      }
      if (!session || (!session.roomId && !session.role)) {
        const bgSession = await chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE' }).catch(() => null);
        if (bgSession && bgSession.ok) {
          session = bgSession;
        }
      }

      if (session && typeof session.lastSharedUrl === 'string') {
        lastSharedVideoUrl = session.lastSharedUrl;
      }

      const savedRoomId = session && typeof session.roomId === 'string' ? session.roomId.trim() : '';
      const savedRole =
        session && (session.role === 'host' || session.role === 'guest') ? session.role : null;
      const savedTabId =
        session && typeof session.sessionTabId === 'number' ? session.sessionTabId : null;

      const matchesContext = isEmbeddedInDrawer
        ? savedTabId === null || (typeof hostTabId === 'number' && savedTabId === hostTabId)
        : savedTabId === null;

      if (savedRoomId && savedRole && matchesContext) {
        hasEverConnectedInRoom = true;
        if (session.callActive) {
          shouldMaintainCall = true;
          desiredCallMicMuted = Boolean(session.callMicMuted);
          desiredCallCamOff = Boolean(session.callCamOff);
          updateCallControlsUI();
          updateCallStatusText('Rejoining call...', 'ringing');
        }
        if (savedRole === 'host') {
          createRoom(0, savedRoomId);
        } else {
          joinRoom(savedRoomId, { isAutoReconnect: true, retryAttempt: 0 });
        }
      }
    } catch (_err) {
      // Ignore transient session restoration failures.
    }
  }

  initializeSidepanel();
})();
