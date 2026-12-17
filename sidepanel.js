/**
 * WatchTogether Live — Side Panel Controller
 * Manages PeerJS DataChannel rooms (Host/Guest), connection status, live chat,
 * and bidirectional playback sync with the active tab's content script.
 */
(() => {
  const STORAGE_KEY_NAME = 'wt_display_name';
  const STORAGE_KEY_API = 'wt_sarvam_api_key';
  const STORAGE_KEY_SPOKEN = 'wt_spoken_lang';
  const STORAGE_KEY_SUBTITLE = 'wt_subtitle_lang';
  const ROOM_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  const PEER_ID_REGEX = /^[A-Za-z0-9]+(?:[ _-][A-Za-z0-9]+)*$/;
  const CONNECT_TIMEOUT_MS = 15000;
  const MAX_HOST_ID_RETRIES = 3;

  // DOM Elements
  const badgeEl = document.getElementById('connection-badge');
  const badgeTextEl = document.getElementById('connection-badge-text');
  const displayNameInput = document.getElementById('display-name-input');
  const refreshTabBtn = document.getElementById('refresh-tab-btn');
  const tabVideoStatusEl = document.getElementById('tab-video-status');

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

  const chatMessagesEl = document.getElementById('chat-messages');
  const chatEmptyStateEl = document.getElementById('chat-empty-state');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const chatSendBtn = document.getElementById('chat-send-btn');

  // Live Translate (Phase 3)
  const liveTranslateToggle = document.getElementById('live-translate-toggle');
  const liveTranslateStatusEl = document.getElementById('live-translate-status');
  const liveCaptionPreviewEl = document.getElementById('live-caption-preview');
  const spokenLangSelect = document.getElementById('spoken-lang-select');
  const subtitleLangSelect = document.getElementById('subtitle-lang-select');
  const settingsPanel = document.getElementById('settings-panel');
  const sarvamApiKeyInput = document.getElementById('sarvam-api-key-input');
  const saveApiKeyBtn = document.getElementById('save-api-key-btn');

  // Runtime State
  let peer = null;
  let role = null; // 'host' | 'guest' | null
  let currentRoomId = null;
  let activeTabId = null;
  let displayName = generateDefaultName();
  let isCleaningUp = false;
  let connectTimeoutId = null;
  let copyResetTimer = null;
  let pendingGuestConn = null;
  let roomPeerNames = [];

  /** @type {Map<string, { conn: any, name: string, announced: boolean }>} */
  const connections = new Map();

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

  function updatePeerCountUI() {
    const openCount = getOpenConnections().length;
    if (role === 'host') {
      peerCountLabelEl.textContent = openCount === 1 ? '1 peer' : `${openCount} peers`;
      if (openCount > 0) {
        setStatusBadge('connected', `Connected · ${openCount}`);
      } else {
        setStatusBadge('waiting', 'Waiting for peer');
      }
    } else if (role === 'guest') {
      const totalPeers = Math.max(1, roomPeerNames.length);
      peerCountLabelEl.textContent = totalPeers === 1 ? '1 peer' : `${totalPeers} peers`;
      if (openCount > 0) {
        setStatusBadge('connected', 'Connected');
      }
    }
    updateChatComposerState();
  }

  function updateChatComposerState() {
    const canChat = getOpenConnections().length > 0;
    chatInput.disabled = !canChat;
    chatSendBtn.disabled = !canChat;
    chatInput.placeholder = canChat
      ? 'Send a message to the room...'
      : role === 'host'
        ? 'Waiting for a peer to join...'
        : 'Connect with a peer to chat...';
  }

  function showLobbyView() {
    roomActiveEl.classList.add('hidden');
    roomLobbyEl.classList.remove('hidden');
    setLobbyBusy(false);
    updateChatComposerState();
  }

  function showActiveRoomView() {
    roomLobbyEl.classList.add('hidden');
    roomActiveEl.classList.remove('hidden');
    roomRoleBadgeEl.textContent = role === 'host' ? 'Host' : 'Guest';
    activeRoomIdEl.textContent = currentRoomId || '—';
    syncActivityTextEl.textContent = 'Ready to sync playback';
    updatePeerCountUI();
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

  function appendChatMessage({ author, text, timestamp, isSelf }) {
    if (chatEmptyStateEl) {
      chatEmptyStateEl.classList.add('hidden');
    }

    const row = document.createElement('div');
    row.className = `chat-bubble-row ${isSelf ? 'is-self' : 'is-peer'}`;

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
    bubble.className = 'chat-bubble';
    bubble.textContent = text;

    row.appendChild(meta);
    row.appendChild(bubble);
    chatMessagesEl.appendChild(row);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  function clearConnectTimeout() {
    if (connectTimeoutId) {
      clearTimeout(connectTimeoutId);
      connectTimeoutId = null;
    }
  }

  function cleanupPeer() {
    isCleaningUp = true;
    clearConnectTimeout();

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
    const tab = await getCurrentActiveTab();
    if (!tab || typeof tab.id !== 'number') {
      activeTabId = null;
      return { ok: false, error: 'NO_TAB' };
    }

    activeTabId = tab.id;

    try {
      const response = await chrome.tabs.sendMessage(tab.id, message);
      return response || { ok: true };
    } catch (_err) {
      if (!isInjectableUrl(tab.url)) {
        return { ok: false, error: 'UNSUPPORTED_TAB' };
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js'],
        });
        const retryResponse = await chrome.tabs.sendMessage(tab.id, message);
        return retryResponse || { ok: true };
      } catch (injectErr) {
        return {
          ok: false,
          error: 'INJECT_FAILED',
          message: injectErr ? injectErr.message : 'Unable to reach page video script.',
        };
      }
    }
  }

  function updateTabPillUI(stateResponse) {
    refreshTabBtn.classList.remove('tab-pill-ready', 'tab-pill-none');
    if (stateResponse && stateResponse.ok && stateResponse.hasVideo) {
      refreshTabBtn.classList.add('tab-pill-ready');
      tabVideoStatusEl.textContent = 'Video ready';
    } else if (stateResponse && stateResponse.error === 'UNSUPPORTED_TAB') {
      refreshTabBtn.classList.add('tab-pill-none');
      tabVideoStatusEl.textContent = 'Open video tab';
    } else {
      refreshTabBtn.classList.add('tab-pill-none');
      tabVideoStatusEl.textContent = 'No video found';
    }
  }

  async function refreshTabVideoStatus() {
    const res = await sendToActiveTab({ type: 'GET_VIDEO_STATE' });
    updateTabPillUI(res);
    return res;
  }

  async function applyIncomingVideoSync(payload) {
    const res = await sendToActiveTab({
      type: 'REMOTE_VIDEO_COMMAND',
      action: payload.action,
      currentTime: payload.currentTime,
      paused: payload.paused,
    });

    const actor = payload.senderName || 'Peer';
    const actionLabel =
      payload.action === 'play'
        ? 'Played'
        : payload.action === 'pause'
          ? 'Paused'
          : payload.action === 'seek'
            ? 'Seeked'
            : 'Synced';

    syncActivityTextEl.textContent = `${actor}: ${actionLabel} · ${formatDuration(payload.currentTime)}`;

    if (res && res.error === 'AUTOPLAY_BLOCKED') {
      showAlert('Click the video on your tab once so Chrome allows remote play sync.', 'info');
    } else if (res && res.error === 'NO_VIDEO') {
      updateTabPillUI({ ok: true, hasVideo: false });
    }
  }

  function handlePeerData(sourceConn, data) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') {
      return;
    }

    const entry = connections.get(sourceConn.peer);

    if (data.type === 'HELLO') {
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
      return;
    }

    if (data.type === 'WELCOME') {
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
          senderName: sanitizeName(data.hostName) || 'Host',
        });
      }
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

    if (data.type === 'CHAT') {
      const text = typeof data.text === 'string' ? data.text.trim() : '';
      if (!text) {
        return;
      }
      const author = sanitizeName(data.author) || (entry ? entry.name : 'Peer');
      const timestamp = typeof data.timestamp === 'number' ? data.timestamp : Date.now();

      appendChatMessage({
        author,
        text,
        timestamp,
        isSelf: false,
      });

      if (role === 'host') {
        broadcastToPeers(
          {
            type: 'CHAT',
            author,
            text,
            timestamp,
          },
          sourceConn.peer
        );
      }
      return;
    }

    if (data.type === 'CAPTION') {
      const senderName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      handlePeerCaption(data, senderName);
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

      const videoState = await refreshTabVideoStatus();
      if (conn.open) {
        conn.send({
          type: 'WELCOME',
          hostName: displayName,
          peers: getHostPeerNamesList(),
          videoState: videoState && videoState.hasVideo ? videoState : null,
        });
      }
    });

    conn.on('data', (data) => {
      handlePeerData(conn, data);
    });

    conn.on('close', () => {
      const existing = connections.get(conn.peer);
      connections.delete(conn.peer);
      if (!isCleaningUp && existing) {
        const departedName = existing.name || 'Guest';
        appendSystemMessage(`${departedName} left the room.`);
        if (role === 'host') {
          broadcastToPeers({ type: 'PEER_LIST', peers: getHostPeerNamesList() });
          broadcastToPeers({ type: 'SYSTEM', text: `${departedName} left the room.` });
        }
        updatePeerCountUI();
      }
    });

    conn.on('error', (err) => {
      console.warn('[WatchTogether] Host DataChannel error:', err);
    });
  }

  function createRoom(attempt = 0) {
    if (typeof window.Peer !== 'function') {
      showAlert('PeerJS failed to load locally. Reload the extension and try again.');
      setStatusBadge('error', 'PeerJS missing');
      return;
    }

    hideAlert();
    cleanupPeer();
    persistDisplayName(displayNameInput.value);
    setLobbyBusy(true);
    setStatusBadge('connecting', 'Creating room...');

    const candidateRoomId = generateRoomId();
    const hostPeer = new window.Peer(candidateRoomId, { debug: 1 });
    peer = hostPeer;

    let opened = false;

    connectTimeoutId = setTimeout(() => {
      if (peer !== hostPeer || isCleaningUp || opened) {
        return;
      }
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Connection timeout');
      showAlert('Timed out connecting to PeerJS signaling server. Check your network and try again.');
    }, CONNECT_TIMEOUT_MS);

    hostPeer.on('open', (id) => {
      if (peer !== hostPeer || isCleaningUp) {
        return;
      }
      clearConnectTimeout();
      opened = true;
      role = 'host';
      currentRoomId = id;
      setLobbyBusy(false);
      showActiveRoomView();
      appendSystemMessage(`Room ${id} created. Share the Room ID with a friend.`);
      refreshTabVideoStatus();
    });

    hostPeer.on('connection', (conn) => {
      if (peer !== hostPeer || isCleaningUp) {
        conn.close();
        return;
      }
      attachHostConnection(conn);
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
      if (!opened && err && err.type === 'unavailable-id' && attempt < MAX_HOST_ID_RETRIES) {
        createRoom(attempt + 1);
        return;
      }
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Connection error');
      showAlert(describePeerError(err, candidateRoomId));
    });
  }

  function joinRoom(rawRoomId) {
    const targetRoomId = rawRoomId.trim();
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
    cleanupPeer();
    persistDisplayName(displayNameInput.value);
    setLobbyBusy(true);
    setStatusBadge('connecting', 'Connecting...');

    const guestPeer = new window.Peer({ debug: 1 });
    peer = guestPeer;
    role = 'guest';
    currentRoomId = targetRoomId;

    connectTimeoutId = setTimeout(() => {
      if (peer !== guestPeer || isCleaningUp) {
        return;
      }
      cleanupPeer();
      showLobbyView();
      setStatusBadge('disconnected', 'Disconnected');
      showAlert('Connection timed out. Verify the Room ID and make sure the host is online.');
    }, CONNECT_TIMEOUT_MS);

    guestPeer.on('open', () => {
      if (peer !== guestPeer || isCleaningUp) {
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
        pendingGuestConn = null;
        connections.set(conn.peer, {
          conn,
          name: 'Host',
          announced: true,
        });

        setLobbyBusy(false);
        showActiveRoomView();
        appendSystemMessage(`Joined room ${targetRoomId}.`);

        conn.send({
          type: 'HELLO',
          name: displayName,
        });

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
        cleanupPeer();
        showLobbyView();
        setStatusBadge('disconnected', 'Disconnected');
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

    guestPeer.on('error', (err) => {
      if (peer !== guestPeer || isCleaningUp) {
        return;
      }
      cleanupPeer();
      showLobbyView();
      setStatusBadge('error', 'Connection error');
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
        return 'WebRTC connection failed. A firewall or strict NAT may be blocking peer connections.';
      default:
        return err && err.message ? err.message : 'Peer connection error occurred.';
    }
  }

  function leaveRoom() {
    const leftRoom = currentRoomId;
    cleanupPeer();
    showLobbyView();
    setStatusBadge('disconnected', 'Disconnected');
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
      senderName: displayName,
      timestamp: Date.now(),
    };

    broadcastToPeers(payload);
    syncActivityTextEl.textContent = `You synced · ${formatDuration(state.currentTime)}`;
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

    const timestamp = Date.now();
    const payload = {
      type: 'CHAT',
      author: displayName,
      text,
      timestamp,
    };

    broadcastToPeers(payload);
    appendChatMessage({
      author: displayName,
      text,
      timestamp,
      isSelf: true,
    });
    chatInput.value = '';
    chatInput.focus();
  }

  async function loadSavedProfile() {
    try {
      const stored = await chrome.storage.local.get([STORAGE_KEY_NAME]);
      const savedName = sanitizeName(stored[STORAGE_KEY_NAME]);
      if (savedName) {
        displayName = savedName;
      }
    } catch (_err) {
      // Fallback to generated default name.
    }
    displayNameInput.value = displayName;

    // Phase 3: restore Live Translate preferences.
    try {
      const stored = await chrome.storage.local.get([
        STORAGE_KEY_API,
        STORAGE_KEY_SPOKEN,
        STORAGE_KEY_SUBTITLE,
      ]);
      if (typeof stored[STORAGE_KEY_API] === 'string' && stored[STORAGE_KEY_API]) {
        sarvamApiKeyInput.value = stored[STORAGE_KEY_API];
      }
      if (typeof stored[STORAGE_KEY_SPOKEN] === 'string' && stored[STORAGE_KEY_SPOKEN]) {
        spokenLangSelect.value = stored[STORAGE_KEY_SPOKEN];
      }
      if (typeof stored[STORAGE_KEY_SUBTITLE] === 'string' && stored[STORAGE_KEY_SUBTITLE]) {
        subtitleLangSelect.value = stored[STORAGE_KEY_SUBTITLE];
      }
    } catch (_err) {
      // Preferences are optional; ignore failures.
    }
  }

  function persistDisplayName(value) {
    const clean = sanitizeName(value) || generateDefaultName();
    displayName = clean;
    displayNameInput.value = clean;
    chrome.storage.local.set({ [STORAGE_KEY_NAME]: clean }).catch(() => {});
  }

  /* ── Phase 3: Live Translate (Sarvam saaras:v4 → subtitles) ────────── */

  const LIVE_STATUS_TEXT = {
    off: "Off — turn on to caption this tab's audio.",
    starting: 'Starting capture…',
    connecting: 'Connecting to Sarvam…',
    listening: 'Listening to tab audio…',
    streaming: 'Listening to tab audio…',
    reconnecting: 'Reconnecting to Sarvam…',
    translating: 'Translating…',
    stopped: 'Live translate off.',
  };

  function setLiveTranslateStatus(state, message) {
    liveTranslateStatusEl.textContent = message || LIVE_STATUS_TEXT[state] || '';
    liveTranslateStatusEl.classList.remove('lt-error', 'lt-listening');
    if (state === 'error') {
      liveTranslateStatusEl.classList.add('lt-error');
    } else if (state === 'listening' || state === 'streaming') {
      liveTranslateStatusEl.classList.add('lt-listening');
    }
  }

  function setCaptionPreview(text) {
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (!trimmed) {
      liveCaptionPreviewEl.textContent = '';
      liveCaptionPreviewEl.classList.add('hidden');
      return;
    }
    liveCaptionPreviewEl.textContent = trimmed;
    liveCaptionPreviewEl.classList.remove('hidden');
  }

  function persistTranslatePreferences() {
    chrome.storage.local
      .set({
        [STORAGE_KEY_SPOKEN]: spokenLangSelect.value,
        [STORAGE_KEY_SUBTITLE]: subtitleLangSelect.value,
      })
      .catch(() => {});
  }

  function persistSarvamApiKey(value) {
    const clean = typeof value === 'string' ? value.trim() : '';
    chrome.storage.local.set({ [STORAGE_KEY_API]: clean }).catch(() => {});
  }

  async function handleLiveTranslateToggle() {
    if (liveTranslateToggle.checked) {
      const apiKeyValue = sarvamApiKeyInput.value.trim();
      if (!apiKeyValue) {
        liveTranslateToggle.checked = false;
        setLiveTranslateStatus('error', 'Add your Sarvam API key in Settings first.');
        showAlert('Add your Sarvam API key in Settings before using Live Translate.', 'info');
        settingsPanel.open = true;
        sarvamApiKeyInput.focus();
        return;
      }
      persistSarvamApiKey(apiKeyValue);

      const tab = await getCurrentActiveTab();
      if (!tab || typeof tab.id !== 'number') {
        liveTranslateToggle.checked = false;
        setLiveTranslateStatus('error', 'No active tab to capture.');
        showAlert('Open a video tab before enabling Live Translate.', 'info');
        return;
      }

      setLiveTranslateStatus('starting', 'Starting capture…');
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'LIVE_TRANSLATE_START',
          tabId: tab.id,
          language: spokenLangSelect.value,
          subtitle: subtitleLangSelect.value,
          apiKey: apiKeyValue,
        });
        if (!res || res.ok !== true) {
          throw new Error(res && res.message ? res.message : 'Failed to start Live Translate.');
        }
        spokenLangSelect.disabled = false;
        subtitleLangSelect.disabled = false;
        setLiveTranslateStatus('starting', 'Connecting to Sarvam…');
      } catch (err) {
        liveTranslateToggle.checked = false;
        spokenLangSelect.disabled = true;
        subtitleLangSelect.disabled = true;
        const messageText = err && err.message ? err.message : 'Failed to start Live Translate.';
        setLiveTranslateStatus('error', messageText);
        showAlert(`Live Translate failed to start: ${messageText}`);
      }
    } else {
      spokenLangSelect.disabled = true;
      subtitleLangSelect.disabled = true;
      setLiveTranslateStatus('off');
      setCaptionPreview('');
      try {
        await chrome.runtime.sendMessage({ type: 'LIVE_TRANSLATE_STOP' });
      } catch (_err) {
        // Offscreen document may already be gone; ignore.
      }
      await sendToActiveTab({ type: 'CLEAR_CAPTION' });
    }
  }

  function handleTranslateConfigChange() {
    persistTranslatePreferences();
    if (!liveTranslateToggle.checked) {
      return;
    }
    try {
      const maybe = chrome.runtime.sendMessage({
        type: 'LIVE_TRANSLATE_CONFIG',
        language: spokenLangSelect.value,
        subtitle: subtitleLangSelect.value,
      });
      if (maybe && typeof maybe.catch === 'function') {
        maybe.catch(() => {});
      }
    } catch (_err) {
      // Background unavailable; ignore.
    }
  }

  async function handleLiveCaptionResult(message) {
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    const original = typeof message.original === 'string' ? message.original.trim() : '';
    if (!text) {
      return;
    }

    setCaptionPreview(text);
    await sendToActiveTab({ type: 'SET_CAPTION', text, speaker: 'Live' });

    if (getOpenConnections().length > 0) {
      broadcastToPeers({
        type: 'CAPTION',
        text,
        original,
        timestamp: Date.now(),
      });
    }
  }

  async function handlePeerCaption(message, sourceName) {
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (!text) {
      return;
    }
    // Captions are never relayed onward; only the originator broadcasts so
    // subtitles cannot echo between peers.
    setCaptionPreview(`${sourceName}: ${text}`);
    await sendToActiveTab({
      type: 'SET_CAPTION',
      text,
      speaker: sourceName,
    });
  }

  async function stopLiveTranslateOnExit() {
    if (!liveTranslateToggle.checked) {
      return;
    }
    try {
      await chrome.runtime.sendMessage({ type: 'LIVE_TRANSLATE_STOP' });
    } catch (_err) {
      // Background may already be shutting down; ignore.
    }
  }

  // Listen for Live Translate pipeline events from background/offscreen.
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'LIVE_TRANSLATE_STATUS') {
      setLiveTranslateStatus(message.state, message.message);
      return false;
    }

    if (message.type === 'LIVE_TRANSLATE_PARTIAL') {
      if (typeof message.text === 'string' && message.text.trim()) {
        setCaptionPreview(`… ${message.text.trim()}`);
      }
      return false;
    }

    if (message.type === 'LIVE_CAPTION_RESULT') {
      handleLiveCaptionResult(message);
      return false;
    }

    return false;
  });

  // Event Listeners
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

  displayNameInput.addEventListener('change', () => {
    persistDisplayName(displayNameInput.value);
  });

  displayNameInput.addEventListener('blur', () => {
    persistDisplayName(displayNameInput.value);
  });

  // Live Translate controls
  liveTranslateToggle.addEventListener('change', handleLiveTranslateToggle);
  spokenLangSelect.addEventListener('change', handleTranslateConfigChange);
  subtitleLangSelect.addEventListener('change', handleTranslateConfigChange);

  saveApiKeyBtn.addEventListener('click', () => {
    persistSarvamApiKey(sarvamApiKeyInput.value);
    saveApiKeyBtn.textContent = 'Saved!';
    setTimeout(() => {
      saveApiKeyBtn.textContent = 'Save';
    }, 1400);
  });

  sarvamApiKeyInput.addEventListener('change', () => {
    persistSarvamApiKey(sarvamApiKeyInput.value);
  });

  // Listen for local video play/pause/seek events from active tab's content.js.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== 'VIDEO_EVENT') {
      return false;
    }

    if (sender && sender.tab) {
      if (sender.tab.active === false) {
        return false;
      }
      if (activeTabId !== null && sender.tab.id !== activeTabId) {
        return false;
      }
    }

    if (getOpenConnections().length === 0) {
      return false;
    }

    const payload = {
      type: 'VIDEO_EVENT',
      action: message.action,
      currentTime: message.currentTime,
      paused: message.paused,
      senderName: displayName,
      timestamp: Date.now(),
    };

    broadcastToPeers(payload);

    const verb =
      message.action === 'play'
        ? 'Played'
        : message.action === 'pause'
          ? 'Paused'
          : 'Seeked';
    syncActivityTextEl.textContent = `You: ${verb} · ${formatDuration(message.currentTime)}`;
    return false;
  });

  chrome.tabs.onActivated.addListener((activeInfo) => {
    if (activeInfo && typeof activeInfo.tabId === 'number') {
      activeTabId = activeInfo.tabId;
      refreshTabVideoStatus();
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (tabId === activeTabId && (changeInfo.status === 'complete' || changeInfo.url)) {
      refreshTabVideoStatus();
    }
  });

  window.addEventListener('beforeunload', () => {
    stopLiveTranslateOnExit();
    cleanupPeer();
  });

  // Initialize
  loadSavedProfile();
  refreshTabVideoStatus();
  updateChatComposerState();
})();
