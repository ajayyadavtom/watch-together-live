/**
 * WatchTogether Live — Side Panel Controller
 * Manages PeerJS DataChannel rooms (Host/Guest), connection status, live chat,
 * and bidirectional playback sync with the active tab's content script.
 */
(() => {
  const STORAGE_KEY_NAME = 'wt_display_name';
  const STORAGE_KEY_TURN = 'wt_turn_settings';
  const STORAGE_KEY_AUTO_SYNC = 'wt_auto_sync_video';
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
  const grantMediaBtn = document.getElementById('grant-media-btn');
  const startCallBtn = document.getElementById('start-call-btn');
  const muteMicBtn = document.getElementById('mute-mic-btn');
  const cameraToggleBtn = document.getElementById('camera-toggle-btn');
  const callStatusEl = document.getElementById('call-status');
  const localVideoEl = document.getElementById('local-video');
  const remoteVideoEl = document.getElementById('remote-video');
  const turnUrlInput = document.getElementById('turn-url-input');
  const turnUsernameInput = document.getElementById('turn-username-input');
  const turnCredentialInput = document.getElementById('turn-credential-input');
  const saveTurnBtn = document.getElementById('save-turn-btn');
  const autoSyncVideoToggle = document.getElementById('auto-sync-video-toggle');
  const shareVideoBtn = document.getElementById('share-video-btn');
  const reactionButtonsEl = document.getElementById('reaction-buttons');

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
  let autoSyncVideo = true;
  let isRemoteNavigating = false;
  let remoteNavigationTimer = null;
  let lastSharedVideoUrl = '';
  let localMediaStream = null;
  let callReady = false;
  let micEnabled = true;
  let cameraEnabled = true;
  const calls = new Map();
  const pendingCalls = new Map();
  const ALLOWED_REACTIONS = new Set(['❤️', '😂', '😭', '🔥', '😱', '🥰', '👏', '🍿']);

  /** @type {Map<string, { conn: any, name: string, announced: boolean }>} */
  const connections = new Map();

  function getPeerOptions() {
    const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
    const turn = savedTurnSettings || {};
    if (turn.url && turn.username && turn.credential) {
      iceServers.push({ urls: turn.url, username: turn.username, credential: turn.credential });
    }
    return { debug: 1, config: { iceServers } };
  }

  let savedTurnSettings = null;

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
    updateCallControls();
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
    updateCallControls();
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

  function appendVideoSwitchToast(title) {
    if (chatEmptyStateEl) chatEmptyStateEl.classList.add('hidden');
    const item = document.createElement('div');
    item.className = 'chat-system chat-toast';
    item.textContent = `Switched video to: ${String(title || '').slice(0, 160)}`;
    chatMessagesEl.appendChild(item);
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
    setTimeout(() => item.remove(), 4300);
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

  function updateCallControls() {
    const connected = getOpenConnections().length > 0;
    startCallBtn.disabled = !connected;
    startCallBtn.textContent = callReady ? 'Stop Call' : 'Start Call';
    startCallBtn.classList.toggle('btn-danger', callReady);
    muteMicBtn.disabled = !localMediaStream;
    cameraToggleBtn.disabled = !localMediaStream;
    muteMicBtn.textContent = micEnabled ? 'Mute Mic' : 'Unmute Mic';
    cameraToggleBtn.textContent = cameraEnabled ? 'Camera Off' : 'Camera On';
    if (!connected) callStatusEl.textContent = 'Join a room to call';
    else if (callReady) callStatusEl.textContent = calls.size ? 'Call connected' : 'Waiting for peer call';
    else if (calls.size) callStatusEl.textContent = 'Incoming call · start to answer';
    else callStatusEl.textContent = 'Not in a call';
  }

  async function startCall() {
    if (!peer || getOpenConnections().length === 0) {
      showAlert('Join a room and connect with a peer before starting a call.', 'info');
      return;
    }
    try {
      if (!localMediaStream) {
        localMediaStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        localVideoEl.srcObject = localMediaStream;
        micEnabled = true;
        cameraEnabled = true;
      }
      callReady = true;
      for (const track of localMediaStream.getAudioTracks()) track.enabled = micEnabled;
      for (const track of localMediaStream.getVideoTracks()) track.enabled = cameraEnabled;
      for (const entry of connections.values()) {
        if (entry.conn.open) entry.conn.send({ type: 'CALL_READY' });
      }
      for (const [peerId, incoming] of pendingCalls) answerCall(peerId, incoming);
      for (const peerId of connections.keys()) maybeStartPeerCall(peerId);
      updateCallControls();
    } catch (error) {
      showAlert(`Microphone/camera access failed. Grant permission in the permissions tab and try again. ${error && error.message ? error.message : ''}`.trim());
      callReady = false;
      updateCallControls();
    }
  }

  function maybeStartPeerCall(peerId) {
    if (!callReady || !localMediaStream || !peer || !peer.id || !connections.has(peerId)) return;
    const entry = connections.get(peerId);
    if (!entry.callReady || peer.id.localeCompare(peerId) >= 0 || calls.has(peerId)) return;
    try {
      const call = peer.call(peerId, localMediaStream);
      if (call) attachCall(peerId, call, false);
    } catch (error) {
      console.warn('[WatchTogether] Could not start media call:', error);
      showAlert('Could not start the peer media call. Check camera and network settings.');
    }
  }

  function attachCall(peerId, call, incoming) {
    const previous = calls.get(peerId);
    if (previous && previous !== call) {
      try { previous.close(); } catch (_err) { /* Ignore replaced calls. */ }
    }
    calls.set(peerId, call);
    call.on('stream', (stream) => {
      remoteVideoEl.srcObject = stream;
      remoteVideoEl.play().catch(() => {});
      callStatusEl.textContent = 'Call connected';
    });
    call.on('close', () => {
      if (calls.get(peerId) === call) calls.delete(peerId);
      if (remoteVideoEl.srcObject) remoteVideoEl.srcObject = null;
      updateCallControls();
    });
    call.on('error', (error) => {
      console.warn('[WatchTogether] Media call error:', error);
      if (calls.get(peerId) === call) calls.delete(peerId);
      updateCallControls();
    });
    if (incoming) {
      if (callReady && localMediaStream) answerCall(peerId, call);
      else {
        pendingCalls.set(peerId, call);
        updateCallControls();
      }
    }
  }

  function answerCall(peerId, call) {
    if (!callReady || !localMediaStream) return;
    pendingCalls.delete(peerId);
    try {
      call.answer(localMediaStream);
      attachCall(peerId, call, false);
    } catch (error) {
      console.warn('[WatchTogether] Could not answer media call:', error);
      showAlert('Could not answer the peer media call.');
    }
  }

  function handleIncomingCall(call) {
    const existing = calls.get(call.peer);
    // Both peers use their PeerJS IDs to select one caller and avoid glare.
    if (peer && peer.id && peer.id.localeCompare(call.peer) > 0 && existing) {
      call.close();
      return;
    }
    attachCall(call.peer, call, true);
  }

  function clearCallMedia() {
    for (const call of calls.values()) {
      try { call.close(); } catch (_err) { /* Ignore call cleanup errors. */ }
    }
    for (const call of pendingCalls.values()) {
      try { call.close(); } catch (_err) { /* Ignore call cleanup errors. */ }
    }
    calls.clear();
    pendingCalls.clear();
    if (localMediaStream) {
      for (const track of localMediaStream.getTracks()) track.stop();
      localMediaStream = null;
    }
    localVideoEl.srcObject = null;
    remoteVideoEl.srcObject = null;
    callReady = false;
    updateCallControls();
  }

  function stopCall(notifyPeers = true) {
    if (notifyPeers && callReady) broadcastToPeers({ type: 'CALL_STOP' });
    for (const entry of connections.values()) entry.callReady = false;
    clearCallMedia();
  }

  function cleanupPeer() {
    isCleaningUp = true;
    clearConnectTimeout();
    if (callReady) broadcastToPeers({ type: 'CALL_STOP' });
    clearCallMedia();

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

  function publishVideoChange(url, title, force = false) {
    if (!isInjectableUrl(url) || isRemoteNavigating || (!force && !autoSyncVideo)) return false;
    if (getOpenConnections().length === 0) {
      if (force) showAlert('Connect with a peer before sharing this video.', 'info');
      return false;
    }
    if (!force && url === lastSharedVideoUrl) return false;
    lastSharedVideoUrl = url;
    broadcastToPeers({
      type: 'CHANGE_VIDEO',
      url,
      title: (typeof title === 'string' && title.trim()) || url,
    });
    return true;
  }

  async function shareActiveVideo() {
    const tab = await getCurrentActiveTab();
    if (!tab || !isInjectableUrl(tab.url)) {
      showAlert('Open a video page before sharing it.', 'info');
      return;
    }
    activeTabId = tab.id;
    const videoState = await getVideoStateForTab(tab.id);
    if (!videoState || !videoState.hasVideo) {
      showAlert('No video player was found on the active tab.', 'info');
      return;
    }
    publishVideoChange(tab.url, tab.title, true);
  }

  async function navigateToSharedVideo(url, title) {
    if (!isInjectableUrl(url)) return;
    const tab = await getCurrentActiveTab();
    if (!tab || typeof tab.id !== 'number') return;
    activeTabId = tab.id;
    isRemoteNavigating = true;
    lastSharedVideoUrl = url;
    if (remoteNavigationTimer) clearTimeout(remoteNavigationTimer);
    remoteNavigationTimer = setTimeout(() => {
      isRemoteNavigating = false;
      remoteNavigationTimer = null;
    }, 3000);
    try {
      await chrome.tabs.update(tab.id, { url });
      const cleanTitle = (typeof title === 'string' && title.trim()) || url;
      appendVideoSwitchToast(cleanTitle);
    } catch (error) {
      showAlert(`Could not open the shared video: ${error && error.message ? error.message : 'tab update failed'}`);
    }
  }

  function triggerEmojiReaction(emoji, sendToPeers = true) {
    if (!ALLOWED_REACTIONS.has(emoji)) return;
    sendToActiveTab({ type: 'SHOW_EMOJI_REACTION', emoji });
    if (sendToPeers) {
      if (getOpenConnections().length === 0) {
        showAlert('Connect with a peer to send reactions.', 'info');
      } else {
        broadcastToPeers({ type: 'EMOJI_REACTION', emoji });
      }
    }
  }

  async function getVideoStateForTab(tabId) {
    try {
      return await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_STATE' });
    } catch (_err) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !isInjectableUrl(tab.url)) return null;
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
        return await chrome.tabs.sendMessage(tabId, { type: 'GET_VIDEO_STATE' });
      } catch (_injectErr) {
        return null;
      }
    }
  }

  async function handleTabUrlChange(tabId, url, title) {
    if (tabId !== activeTabId || !isInjectableUrl(url)) return;
    if (!autoSyncVideo || isRemoteNavigating) return;
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (tabId !== activeTabId || isRemoteNavigating) return;
    let finalTitle = title;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.url && tab.url !== url) return;
      if (tab.title) finalTitle = tab.title;
    } catch (_err) {
      // Use the title delivered with the event if the tab has already closed.
    }
    const videoState = await getVideoStateForTab(tabId);
    if (!videoState || !videoState.hasVideo || tabId !== activeTabId || isRemoteNavigating) return;
    publishVideoChange(url, finalTitle);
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

    if (data.type === 'CALL_READY') {
      if (entry) {
        entry.callReady = true;
        maybeStartPeerCall(sourceConn.peer);
      }
      return;
    }

    if (data.type === 'CALL_STOP') {
      if (entry) entry.callReady = false;
      stopCall(false);
      return;
    }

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

    if (data.type === 'CHANGE_VIDEO') {
      if (!isInjectableUrl(data.url)) return;
      if (role === 'host') broadcastToPeers(data, sourceConn.peer);
      navigateToSharedVideo(data.url, data.title);
      return;
    }

    if (data.type === 'EMOJI_REACTION') {
      if (!ALLOWED_REACTIONS.has(data.emoji)) return;
      if (role === 'host') broadcastToPeers(data, sourceConn.peer);
      triggerEmojiReaction(data.emoji, false);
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
        callReady: false,
      });

      updatePeerCountUI();
      updateCallControls();

      const videoState = await refreshTabVideoStatus();
      if (conn.open) {
        conn.send({
          type: 'WELCOME',
          hostName: displayName,
          peers: getHostPeerNamesList(),
          videoState: videoState && videoState.hasVideo ? videoState : null,
        });
        if (callReady) conn.send({ type: 'CALL_READY' });
      }
    });

    conn.on('data', (data) => {
      handlePeerData(conn, data);
    });

    conn.on('close', () => {
      const existing = connections.get(conn.peer);
      connections.delete(conn.peer);
      const call = calls.get(conn.peer) || pendingCalls.get(conn.peer);
      if (call) { try { call.close(); } catch (_err) { /* Ignore closed peer calls. */ } }
      calls.delete(conn.peer);
      pendingCalls.delete(conn.peer);
      if (!isCleaningUp && existing) {
        const departedName = existing.name || 'Guest';
        appendSystemMessage(`${departedName} left the room.`);
        if (role === 'host') {
          broadcastToPeers({ type: 'PEER_LIST', peers: getHostPeerNamesList() });
          broadcastToPeers({ type: 'SYSTEM', text: `${departedName} left the room.` });
        }
        updatePeerCountUI();
        updateCallControls();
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
    const hostPeer = new window.Peer(candidateRoomId, getPeerOptions());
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

    hostPeer.on('call', handleIncomingCall);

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

    const guestPeer = new window.Peer(getPeerOptions());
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
          callReady: false,
        });
        updateCallControls();

        setLobbyBusy(false);
        showActiveRoomView();
        appendSystemMessage(`Joined room ${targetRoomId}.`);

        conn.send({
          type: 'HELLO',
          name: displayName,
        });
        if (callReady) conn.send({ type: 'CALL_READY' });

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

    guestPeer.on('call', handleIncomingCall);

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
      const stored = await chrome.storage.local.get([STORAGE_KEY_NAME, STORAGE_KEY_TURN, STORAGE_KEY_AUTO_SYNC]);
      const savedName = sanitizeName(stored[STORAGE_KEY_NAME]);
      if (savedName) {
        displayName = savedName;
      }
      savedTurnSettings = stored[STORAGE_KEY_TURN] || null;
      turnUrlInput.value = savedTurnSettings && savedTurnSettings.url || '';
      turnUsernameInput.value = savedTurnSettings && savedTurnSettings.username || '';
      turnCredentialInput.value = savedTurnSettings && savedTurnSettings.credential || '';
      autoSyncVideo = stored[STORAGE_KEY_AUTO_SYNC] !== false;
    } catch (_err) {
      // Fallback to generated default name.
    }
    displayNameInput.value = displayName;
    autoSyncVideoToggle.checked = autoSyncVideo;
  }

  function persistDisplayName(value) {
    const clean = sanitizeName(value) || generateDefaultName();
    displayName = clean;
    displayNameInput.value = clean;
    chrome.storage.local.set({ [STORAGE_KEY_NAME]: clean }).catch(() => {});
  }

  async function saveTurnSettings() {
    const url = turnUrlInput.value.trim();
    const username = turnUsernameInput.value.trim();
    const credential = turnCredentialInput.value;
    if ((url || username || credential) && !(url && username && credential)) {
      showAlert('Enter the TURN URL, username, and credential, or clear all three fields.');
      return;
    }
    if (url && !/^turns?:/i.test(url)) {
      showAlert('TURN URL must start with turn: or turns:.');
      return;
    }
    savedTurnSettings = url ? { url, username, credential } : null;
    try {
      if (savedTurnSettings) await chrome.storage.local.set({ [STORAGE_KEY_TURN]: savedTurnSettings });
      else await chrome.storage.local.remove(STORAGE_KEY_TURN);
      showAlert('TURN settings saved. Rejoin the room to apply them.', 'info');
    } catch (_err) {
      showAlert('Could not save TURN settings in extension storage.');
    }
  }

  // Event Listeners
  createRoomBtn.addEventListener('click', () => createRoom(0));

  grantMediaBtn.addEventListener('click', () => {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('permissions.html') });
    } catch (_err) {
      showAlert('Could not open the media permissions page.');
    }
  });

  startCallBtn.addEventListener('click', () => {
    if (callReady) stopCall(true);
    else startCall();
  });

  muteMicBtn.addEventListener('click', () => {
    if (!localMediaStream) return;
    micEnabled = !micEnabled;
    for (const track of localMediaStream.getAudioTracks()) track.enabled = micEnabled;
    updateCallControls();
  });

  cameraToggleBtn.addEventListener('click', () => {
    if (!localMediaStream) return;
    cameraEnabled = !cameraEnabled;
    for (const track of localMediaStream.getVideoTracks()) track.enabled = cameraEnabled;
    updateCallControls();
  });

  saveTurnBtn.addEventListener('click', saveTurnSettings);

  shareVideoBtn.addEventListener('click', shareActiveVideo);

  autoSyncVideoToggle.addEventListener('change', () => {
    autoSyncVideo = autoSyncVideoToggle.checked;
    chrome.storage.local.set({ [STORAGE_KEY_AUTO_SYNC]: autoSyncVideo }).catch(() => {});
    if (autoSyncVideo) shareActiveVideo();
  });

  reactionButtonsEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-emoji]');
    if (button) triggerEmojiReaction(button.dataset.emoji);
  });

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

  // Listen for local page URL and playback events from content.js, and for URL
  // changes observed by the service worker.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || typeof message.type !== 'string') {
      return false;
    }

    if (message.type === 'TAB_URL_CHANGED') {
      handleTabUrlChange(message.tabId, message.url, message.title);
      return false;
    }

    if (message.type === 'VIDEO_URL_CHANGED') {
      if (sender && sender.tab && sender.tab.active === false) return false;
      if (sender && sender.tab && activeTabId !== null && sender.tab.id !== activeTabId) return false;
      if (sender && sender.tab) activeTabId = sender.tab.id;
      handleTabUrlChange(sender && sender.tab ? sender.tab.id : activeTabId, message.url, message.title);
      return false;
    }

    if (message.type !== 'VIDEO_EVENT') return false;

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
      if (autoSyncVideo && !isRemoteNavigating) {
        chrome.tabs.get(activeInfo.tabId).then((tab) => {
          handleTabUrlChange(tab.id, tab.url, tab.title);
        }).catch(() => {});
      }
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (tabId === activeTabId && (changeInfo.status === 'complete' || changeInfo.url)) {
      refreshTabVideoStatus();
    }
  });

  window.addEventListener('beforeunload', () => {
    cleanupPeer();
  });

  // Initialize
  loadSavedProfile();
  refreshTabVideoStatus();
  updateChatComposerState();
})();
