/**
 * WatchTogether Live — Persistent Offscreen P2P, Chat & Call Engine
 * Lives inside offscreen.html so active PeerJS rooms, WebRTC voice/video calls,
 * and chat history never drop or reset when video tabs switch URLs or reload.
 */
(() => {
  if (self.__wtPeerEngineLoaded) {
    return;
  }
  self.__wtPeerEngineLoaded = true;
  self.__wtPeerRoomActive = false;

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
  const REJOIN_RETRY_BASE_MS = 700;
  const GUEST_RECONNECT_DELAY_MS = 1500;
  const MAX_CHAT_HISTORY = 160;
  const MAX_GIF_TRANSFER_BYTES = 1024 * 1024;
  const GIF_CHUNK_CHARS = 12000;

  // Engine runtime state
  let peer = null;
  let role = null; // 'host' | 'guest' | null
  let currentRoomId = null;
  let owningTabId = null;
  let displayName = 'Guest';
  let turnSettings = { urls: '', username: '', credential: '' };
  let isAutoSyncEnabled = true;
  let isChatSoundMuted = false;
  let isCleaningUp = false;
  let connectTimeoutId = null;
  let reconnectTimer = null;
  let pendingGuestConn = null;
  let roomPeerNames = [];
  let hasEverConnectedInRoom = false;

  let statusBadge = { tone: 'disconnected', label: 'Offline' };
  let roomBusy = false;
  let alertState = null;
  let syncActivityText = 'Waiting for playback actions...';
  let tabVideoState = { ok: false, hasVideo: false, url: '', title: '' };
  let isUiVisible = false;
  let lastSharedVideoUrl = '';
  let isRemoteNavigating = false;
  let remoteNavigationTimer = null;

  /** @type {Map<string, { conn: any, nam e: string, announced: boolean }>} */
  const connections = new Map();
  const seenVideoEventIds = new Set();

  // Chat & Receipts state (preserved across tab navigations)
  const chatHistory = [];
  const outgoingMessageOrder = [];
  let latestSeenOutgoingId = null;
  let latestIncomingMessageId = null;
  const pendingSeenBySender = new Map();
  const pendingGifTransfers = new Map();

  // Call state (WebRTC MediaConnections + continuous offscreen audio playback)
  let localStream = null;
  let isCallActive = false;
  let shouldMaintainCall = false;
  let isCallTransitioning = false;
  let isRejoiningCall = false;
  let isMicMuted = false;
  let isCamOff = false;
  let desiredCallMicMuted = false;
  let desiredCallCamOff = false;
  let callStatus = { text: 'Idle', tone: 'idle' };
  let callMediaVersion = 0;
  let callReconnectTimer = null;
  let callMediaAcquireAttempts = 0;
  let pendingIncomingCall = null;
  let pendingIncomingPeerName = 'Peer';
  let primaryRemotePeerId = null;

  /** @type {Map<string, { call: any, remoteStream: MediaStream | null, peerName: string }>} */
  const mediaCalls = new Map();
  /** @type {Map<string, { micMuted: boolean, camOff: boolean }>} */
  const remoteMediaStates = new Map();
  /** @type {Map<string, HTMLAudioElement>} */
  const extraAudioEls = new Map();
  let primaryAudioEl = null;

  // In-browser video loopback for rendering camera previews inside sidepanel.html
  let loopbackPc = null;
  let loopbackUiSessionId = null;
  let loopbackClonedTracks = [];

  function sanitizeName(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim().slice(0, 24);
  }

  function generateDefaultName() {
    return `Viewer-${Math.floor(100 + Math.random() * 900)}`;
  }

  function generateRoomId() {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    let suffix = '';
    for (let i = 0; i < bytes.length; i += 1) {
      suffix += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
    }
    return `wt-${suffix}`;
  }

  function extractRoomIdFromInput(raw) {
    if (typeof raw !== 'string') return '';
    let candidate = raw.trim();
    if (!candidate) return '';
    const labeled = candidate.match(/Room\s*ID\s*:\s*([A-Za-z0-9_-]+)/i);
    if (labeled && labeled[1]) return labeled[1].trim();
    const prefixed = candidate.match(/\b(wt-[a-z0-9]{4,16})\b/i);
    if (prefixed && prefixed[1]) return prefixed[1].trim();
    if (/\s/.test(candidate)) {
      const firstToken = candidate.split(/\s+/)[0];
      if (PEER_ID_REGEX.test(firstToken)) return firstToken;
    }
    return candidate;
  }

  function generateMessageId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function isInjectableUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
  }

  function formatDuration(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
      return '0:00';
    }
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function formatPlaybackRate(rate) {
    const clean = Number.isFinite(rate) && rate > 0 ? Number(rate.toFixed(2)) : 1;
    return `${clean}x`;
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
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + blockSize, bytes.length)));
    }
    return btoa(binary);
  }

  function getOpenConnections() {
    const list = [];
    for (const entry of connections.values()) {
      if (entry && entry.conn && entry.conn.open) {
        list.push(entry);
      }
    }
    return list;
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

  function parseTurnUrls(rawUrls) {
    if (typeof rawUrls !== 'string') return [];
    return rawUrls
      .split(/[\n,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => (/^(turns?|stuns?):/i.test(entry) ? entry : `turn:${entry}`));
  }

  function hasValidTurnConfig() {
    const urls = parseTurnUrls(turnSettings.urls);
    const username = typeof turnSettings.username === 'string' ? turnSettings.username.trim() : '';
    const credential = typeof turnSettings.credential === 'string' ? turnSettings.credential.trim() : '';
    return urls.length > 0 && Boolean(username) && Boolean(credential);
  }

  function buildPeerOptions() {
    const servers = [GOOGLE_STUN_SERVER];
    if (hasValidTurnConfig()) {
      const urls = parseTurnUrls(turnSettings.urls);
      servers.push({
        urls: urls.length === 1 ? urls[0] : urls,
        username: turnSettings.username.trim(),
        credential: turnSettings.credential.trim(),
      });
    }
    return {
      debug: 1,
      config: { iceServers: servers, sdpSemantics: 'unified-plan' },
    };
  }

  function emitUiEvent(type, extra = {}) {
    chrome.runtime
      .sendMessage({
        type,
        fromPeerEngine: true,
        ...extra,
      })
      .catch(() => {});
  }

  async function sendToOwningTab(payload) {
    if (typeof owningTabId !== 'number') return null;
    try {
      return await chrome.runtime.sendMessage({
        type: 'PEER_BG_SEND_TO_TAB',
        tabId: owningTabId,
        payload,
      });
    } catch (_err) {
      return null;
    }
  }

  function notifyHostDockRoomState() {
    const openCount = getOpenConnections().length;
    const inRoom = Boolean(currentRoomId && role);
    self.__wtPeerRoomActive = inRoom;
    sendToOwningTab({
      type: 'ROOM_STATE',
      inRoom,
      connected: inRoom && openCount > 0,
      roomId: inRoom ? currentRoomId : null,
      role: inRoom ? role : null,
      peerCount: inRoom ? 1 + openCount : 0,
    });
  }

  function computePeerSummary() {
    const openCount = getOpenConnections().length;
    if (role === 'host') {
      return {
        peerNames: getHostPeerNamesList(),
        peerCount: 1 + openCount,
        connected: openCount > 0,
      };
    }
    if (role === 'guest') {
      const names = roomPeerNames.length > 0 ? roomPeerNames : openCount > 0 ? ['Host', displayName] : [displayName];
      return {
        peerNames: names,
        peerCount: Math.max(1 + openCount, names.length),
        connected: openCount > 0,
      };
    }
    return { peerNames: [], peerCount: 0, connected: false };
  }

  function buildSnapshot() {
    const inRoom = Boolean(currentRoomId && role);
    const summary = computePeerSummary();
    const remoteEntry = primaryRemotePeerId ? mediaCalls.get(primaryRemotePeerId) : null;
    const hasLocalAudio = Boolean(localStream && localStream.getAudioTracks().length > 0);
    const hasLocalVideo = Boolean(localStream && localStream.getVideoTracks().some((t) => t.readyState !== 'ended'));
    const hasRemoteVideo = Boolean(
      remoteEntry?.remoteStream &&
        remoteEntry.remoteStream.getVideoTracks().some((t) => t.readyState !== 'ended')
    );
    const hasRemoteAudio = Boolean(
      remoteEntry?.remoteStream &&
        remoteEntry.remoteStream.getAudioTracks().some((t) => t.readyState !== 'ended')
    );
    const remoteState = primaryRemotePeerId
      ? remoteMediaStates.get(primaryRemotePeerId) || { micMuted: false, camOff: false }
      : { micMuted: false, camOff: false };

    return {
      inRoom,
      roomId: currentRoomId || null,
      role: role || null,
      owningTabId,
      roomBusy,
      statusBadge,
      alertState,
      syncActivityText,
      tabVideoState,
      connected: summary.connected,
      peerCount: summary.peerCount,
      peerNames: summary.peerNames,
      chatHistory: chatHistory.slice(),
      latestOutgoingId: outgoingMessageOrder[outgoingMessageOrder.length - 1] || null,
      latestSeenOutgoingId,
      callActive: isCallActive || shouldMaintainCall,
      shouldMaintainCall,
      isCallTransitioning,
      isMicMuted,
      isCamOff,
      hasLocalAudio,
      hasLocalVideo,
      hasRemoteCallEntry: Boolean(remoteEntry),
      remotePeerName: remoteEntry?.peerName || 'Partner',
      hasRemoteStream: Boolean(remoteEntry?.remoteStream),
      hasRemoteAudio,
      hasRemoteVideo,
      remoteState,
      pendingIncomingCall: Boolean(pendingIncomingCall),
      pendingIncomingPeerName,
      callStatus,
      callMediaVersion,
      lastSharedVideoUrl,
    };
  }

  function pushStateSync() {
    notifyHostDockRoomState();
    emitUiEvent('PEER_STATE_SYNC', { state: buildSnapshot() });
  }

  function setStatusBadge(tone, label) {
    statusBadge = { tone, label };
    pushStateSync();
  }

  function showAlert(message, tone = 'error') {
    alertState = message ? { message, tone } : null;
    emitUiEvent('PEER_ALERT', { alertState });
  }

  function hideAlert() {
    alertState = null;
    emitUiEvent('PEER_ALERT', { alertState: null });
  }

  function pushChatItem(item) {
    chatHistory.push(item);
    if (chatHistory.length > MAX_CHAT_HISTORY) {
      chatHistory.splice(0, chatHistory.length - MAX_CHAT_HISTORY);
    }
  }

  function appendSystemMessage(text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return;
    const item = { kind: 'system', id: generateMessageId(), text: clean, timestamp: Date.now() };
    pushChatItem(item);
    emitUiEvent('PEER_CHAT_ITEM', { item });
  }

  function appendChatMessage({
    id = null,
    author,
    text = '',
    gifId = '',
    gifDataUrl = '',
    gifAlt = 'GIF',
    timestamp = Date.now(),
    isSelf = false,
  }) {
    const gif = getCuratedGif(gifId);
    const captionText = gif && text === '[GIF]' ? '' : String(text || '').trim();
    if (!captionText && !gif && !gifDataUrl) return;
    const item = {
      kind: 'chat',
      id: id || generateMessageId(),
      author: author || 'Peer',
      text: captionText,
      gifId: gif?.id || gifId || '',
      gifDataUrl: gifDataUrl || '',
      gifAlt: gif?.alt || gifAlt || 'GIF',
      timestamp,
      isSelf: Boolean(isSelf),
    };
    pushChatItem(item);
    if (isSelf && item.id) {
      outgoingMessageOrder.push(item.id);
      if (outgoingMessageOrder.length > 500) {
        outgoingMessageOrder.shift();
      }
    }
    emitUiEvent('PEER_CHAT_ITEM', {
      item,
      latestOutgoingId: outgoingMessageOrder[outgoingMessageOrder.length - 1] || null,
      latestSeenOutgoingId,
    });
  }

  function appendSharedVideoCard({ senderName, title, url, currentTime }) {
    const item = {
      kind: 'share',
      id: generateMessageId(),
      senderName: senderName || 'Peer',
      title: title || url,
      url,
      currentTime: typeof currentTime === 'number' ? currentTime : 0,
      timestamp: Date.now(),
    };
    pushChatItem(item);
    emitUiEvent('PEER_CHAT_ITEM', { item });
  }

  async function saveRoomSession(roomIdToSave, roleToSave) {
    if (!roomIdToSave || !roleToSave) return;
    await chrome.runtime
      .sendMessage({
        type: 'SET_SESSION_STATE',
        roomId: roomIdToSave,
        role: roleToSave,
        sessionTabId: typeof owningTabId === 'number' ? owningTabId : null,
      })
      .catch(() => {});
  }

  async function clearRoomSession() {
    clearReconnectTimer();
    hasEverConnectedInRoom = false;
    shouldMaintainCall = false;
    desiredCallMicMuted = false;
    desiredCallCamOff = false;
    lastSharedVideoUrl = '';
    self.__wtPeerRoomActive = false;
    await chrome.runtime.sendMessage({ type: 'CLEAR_SESSION_ROOM' }).catch(() => {});
  }

  async function saveCallSession(active, micMuted = false, camOff = false) {
    await chrome.runtime
      .sendMessage({
        type: 'SET_SESSION_STATE',
        callActive: Boolean(active),
        callMicMuted: Boolean(micMuted),
        callCamOff: Boolean(camOff),
      })
      .catch(() => {});
  }

  async function saveLastSharedUrl(url) {
    lastSharedVideoUrl = url || '';
    await chrome.runtime
      .sendMessage({
        type: 'SET_SESSION_STATE',
        lastSharedUrl: lastSharedVideoUrl,
      })
      .catch(() => {});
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

  function clearCallReconnectTimer() {
    if (callReconnectTimer) {
      clearTimeout(callReconnectTimer);
      callReconnectTimer = null;
    }
  }

  function broadcastToPeers(payload, excludePeerId = null) {
    for (const [peerId, entry] of connections.entries()) {
      if (excludePeerId && peerId === excludePeerId) continue;
      if (entry.conn && entry.conn.open) {
        try {
          entry.conn.send(payload);
        } catch (err) {
          console.warn('[WatchTogether] Failed sending to peer:', peerId, err);
        }
      }
    }
  }

  function sendChatSeenReceipt(targetConn, messageId) {
    if (!isUiVisible || !messageId || !targetConn || !targetConn.open) {
      return false;
    }
    try {
      targetConn.send({ type: 'CHAT_SEEN', lastSeenId: messageId });
      return true;
    } catch (_err) {
      return false;
    }
  }

  function flushPendingSeenReceipts() {
    if (!isUiVisible) return;
    if (pendingSeenBySender.size === 0 && latestIncomingMessageId) {
      const openConns = getOpenConnections();
      if (openConns.length === 1 && sendChatSeenReceipt(openConns[0].conn, latestIncomingMessageId)) {
        latestIncomingMessageId = null;
      }
      return;
    }
    for (const [key, item] of Array.from(pendingSeenBySender.entries())) {
      const connEntry = connections.get(item.sourcePeerId);
      if (connEntry && sendChatSeenReceipt(connEntry.conn, item.id)) {
        pendingSeenBySender.delete(key);
        if (latestIncomingMessageId === item.id) {
          latestIncomingMessageId = null;
        }
      }
    }
  }

  function updateOutgoingSeenReceipt(lastSeenId) {
    if (!lastSeenId) return;
    const idx = outgoingMessageOrder.indexOf(lastSeenId);
    const curIdx = latestSeenOutgoingId ? outgoingMessageOrder.indexOf(latestSeenOutgoingId) : -1;
    if (idx === -1 || idx < curIdx) return;
    latestSeenOutgoingId = lastSeenId;
    emitUiEvent('PEER_SEEN_UPDATE', {
      latestSeenOutgoingId,
      latestOutgoingId: outgoingMessageOrder[outgoingMessageOrder.length - 1] || null,
    });
  }

  async function refreshTabVideoStatus() {
    if (typeof owningTabId !== 'number') {
      tabVideoState = { ok: false, hasVideo: false, url: '', title: '' };
      return tabVideoState;
    }
    try {
      const state = await chrome.runtime.sendMessage({
        type: 'TAB_GET_VIDEO_STATE',
        tabId: owningTabId,
      });
      if (state) {
        tabVideoState = state;
      }
    } catch (_err) {
      tabVideoState = { ok: false, hasVideo: false, url: '', title: '' };
    }
    emitUiEvent('PEER_TAB_VIDEO_STATUS', { tabVideoState });
    return tabVideoState;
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
      syncActivityText = `${actor}: ${actionLabel} · ${formatDuration(payload.currentTime)} (auto-sync off)`;
      emitUiEvent('PEER_SYNC_ACTIVITY', { syncActivityText });
      return;
    }

    if (typeof owningTabId !== 'number') return;
    const res = await chrome.runtime
      .sendMessage({
        type: 'TAB_REMOTE_VIDEO_COMMAND',
        tabId: owningTabId,
        command: {
          type: 'REMOTE_VIDEO_COMMAND',
          action: payload.action,
          currentTime: payload.currentTime,
          paused: payload.paused,
          playbackRate: payload.playbackRate,
        },
      })
      .catch(() => null);

    syncActivityText = `${actor}: ${actionLabel} · ${formatDuration(payload.currentTime)}`;
    emitUiEvent('PEER_SYNC_ACTIVITY', { syncActivityText });

    if (res && res.error === 'AUTOPLAY_BLOCKED') {
      showAlert('Click the video on your tab once so Chrome allows remote play sync.', 'info');
    } else if (res && res.error === 'NO_VIDEO') {
      tabVideoState = { ok: true, hasVideo: false, url: tabVideoState.url || '', title: tabVideoState.title || '' };
      emitUiEvent('PEER_TAB_VIDEO_STATUS', { tabVideoState });
    }
  }

  async function navigateToSharedVideo(url, title) {
    if (!isInjectableUrl(url) || typeof owningTabId !== 'number') return;
    isRemoteNavigating = true;
    await saveLastSharedUrl(url);
    if (remoteNavigationTimer) clearTimeout(remoteNavigationTimer);
    remoteNavigationTimer = setTimeout(() => {
      isRemoteNavigating = false;
      remoteNavigationTimer = null;
    }, 4000);
    try {
      await chrome.runtime.sendMessage({
        type: 'PEER_BG_NAVIGATE_TAB',
        tabId: owningTabId,
        url,
      });
      appendSystemMessage(`Switched video to "${title || url}".`);
    } catch (error) {
      showAlert(`Could not open the shared video: ${error?.message || 'tab update failed'}`);
    }
  }

  // --- Audio Playback & Loopback Video Preview ---

  function stopPrimaryAudioEl() {
    if (primaryAudioEl) {
      try {
        primaryAudioEl.pause();
        primaryAudioEl.srcObject = null;
        primaryAudioEl.remove();
      } catch (_err) {}
      primaryAudioEl = null;
    }
  }

  function attachPrimaryRemoteAudio(stream) {
    if (!stream || stream.getAudioTracks().length === 0) {
      stopPrimaryAudioEl();
      return;
    }
    if (!primaryAudioEl) {
      primaryAudioEl = document.createElement('audio');
      primaryAudioEl.autoplay = true;
      primaryAudioEl.volume = 1.0;
      document.body.appendChild(primaryAudioEl);
    }
    if (primaryAudioEl.srcObject !== stream) {
      primaryAudioEl.srcObject = stream;
    }
    primaryAudioEl.play().catch(() => {});
  }

  function attachExtraRemoteAudio(peerId, stream) {
    let audioEl = extraAudioEls.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.hidden = true;
      document.body.appendChild(audioEl);
      extraAudioEls.set(peerId, audioEl);
    }
    audioEl.srcObject = stream;
    audioEl.play().catch(() => {});
  }

  function removeExtraRemoteAudio(peerId) {
    const audioEl = extraAudioEls.get(peerId);
    if (audioEl) {
      audioEl.srcObject = null;
      audioEl.remove();
      extraAudioEls.delete(peerId);
    }
  }

  function closeLoopbackPc() {
    if (loopbackPc) {
      try {
        loopbackPc.close();
      } catch (_err) {}
      loopbackPc = null;
    }
    for (const track of loopbackClonedTracks) {
      try {
        track.stop();
      } catch (_err) {}
    }
    loopbackClonedTracks = [];
    loopbackUiSessionId = null;
  }

  async function startVideoLoopback(uiSessionId) {
    closeLoopbackPc();
    if (!uiSessionId || (!isCallActive && !shouldMaintainCall)) {
      return { ok: false };
    }
    const localVideoTrack = localStream?.getVideoTracks?.().find((t) => t.readyState !== 'ended') || null;
    const remoteEntry = primaryRemotePeerId ? mediaCalls.get(primaryRemotePeerId) : null;
    const remoteVideoTrack =
      remoteEntry?.remoteStream?.getVideoTracks?.().find((t) => t.readyState !== 'ended') || null;

    if (!localVideoTrack && !remoteVideoTrack) {
      return { ok: true, empty: true };
    }

    loopbackUiSessionId = uiSessionId;
    const pc = new RTCPeerConnection({ iceServers: [] });
    loopbackPc = pc;

    let localStreamId = null;
    let remoteStreamId = null;

    if (localVideoTrack) {
      const clonedLocal = localVideoTrack.clone();
      loopbackClonedTracks.push(clonedLocal);
      const ls = new MediaStream([clonedLocal]);
      localStreamId = ls.id;
      pc.addTrack(clonedLocal, ls);
    }
    if (remoteVideoTrack) {
      const clonedRemote = remoteVideoTrack.clone();
      loopbackClonedTracks.push(clonedRemote);
      const rs = new MediaStream([clonedRemote]);
      remoteStreamId = rs.id;
      pc.addTrack(clonedRemote, rs);
    }

    pc.onicecandidate = (event) => {
      if (pc !== loopbackPc || !event.candidate) return;
      emitUiEvent('PEER_LOOPBACK_ICE', {
        uiSessionId,
        candidate: event.candidate.toJSON(),
      });
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    return {
      ok: true,
      uiSessionId,
      sdp: pc.localDescription.toJSON(),
      localStreamId,
      remoteStreamId,
    };
  }

  async function finishVideoLoopbackAnswer(uiSessionId, sdp) {
    if (!loopbackPc || loopbackUiSessionId !== uiSessionId || !sdp) return { ok: false };
    await loopbackPc.setRemoteDescription(new RTCSessionDescription(sdp));
    return { ok: true };
  }

  async function addUiLoopbackIce(uiSessionId, candidate) {
    if (!loopbackPc || loopbackUiSessionId !== uiSessionId || !candidate) return { ok: false };
    await loopbackPc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    return { ok: true };
  }

  // --- Call Lifecycle (runs persistently inside offscreen.html) ---

  function stopMediaTracks(stream) {
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch (_err) {}
    }
  }

  function showIncomingCallUI(callerName) {
    Promise.resolve(self.__wtOffscreenAudio?.startRingtone?.()).catch(() => {});
    chrome.runtime
      .sendMessage({
        type: 'INCOMING_CALL_NOTIFY',
        tabId: owningTabId,
        callerName,
        playRingtone: false,
        showSystemNotification: true,
      })
      .catch(() => {});
    sendToOwningTab({
      type: 'INCOMING_CALL_NOTIFY',
      callerName,
      needsHostRingtone: false,
    });
    pushStateSync();
  }

  function clearIncomingCallUI() {
    Promise.resolve(self.__wtOffscreenAudio?.stopRingtone?.()).catch(() => {});
    chrome.runtime
      .sendMessage({
        type: 'INCOMING_CALL_CLEAR',
        tabId: owningTabId,
        notificationOnly: true,
      })
      .catch(() => {});
    sendToOwningTab({ type: 'INCOMING_CALL_CLEAR' });
    pushStateSync();
  }

  function removePeerCallEntry(remotePeerId) {
    const entry = mediaCalls.get(remotePeerId);
    if (!entry) return;
    try {
      entry.call.close();
    } catch (_err) {}
    mediaCalls.delete(remotePeerId);
    remoteMediaStates.delete(remotePeerId);
    removeExtraRemoteAudio(remotePeerId);

    if (primaryRemotePeerId === remotePeerId) {
      const next = mediaCalls.keys().next();
      primaryRemotePeerId = next.done ? null : next.value;
      if (primaryRemotePeerId) {
        removeExtraRemoteAudio(primaryRemotePeerId);
        attachPrimaryRemoteAudio(mediaCalls.get(primaryRemotePeerId)?.remoteStream || null);
      } else {
        stopPrimaryAudioEl();
      }
    }
    callMediaVersion += 1;
  }

  function broadcastLocalMediaState() {
    if (getOpenConnections().length === 0) return;
    broadcastToPeers({
      type: 'CALL_MEDIA_STATE',
      micMuted: isMicMuted,
      camOff: isCamOff,
      senderName: displayName,
    });
  }

  function scheduleMaintainedCallRetry(delayMs = 1200, { forceDial = false } = {}) {
    clearCallReconnectTimer();
    if (!shouldMaintainCall || isCleaningUp) return;
    callReconnectTimer = setTimeout(() => {
      callReconnectTimer = null;
      ensureMaintainedCallWithPeers({ forceDial });
    }, delayMs);
  }

  function stopCall({ notifyPeers = true, reason = '', preserveCallState = false } = {}) {
    clearCallReconnectTimer();
    callMediaAcquireAttempts = 0;

    if (notifyPeers && getOpenConnections().length > 0 && (isCallActive || mediaCalls.size > 0)) {
      broadcastToPeers({ type: 'CALL_ENDED', senderName: displayName });
    }

    if (!preserveCallState) {
      shouldMaintainCall = false;
      desiredCallMicMuted = false;
      desiredCallCamOff = false;
      saveCallSession(false, false, false);
    }

    if (pendingIncomingCall) {
      const pending = pendingIncomingCall;
      pendingIncomingCall = null;
      pendingIncomingPeerName = 'Peer';
      clearIncomingCallUI();
      try {
        pending.close();
      } catch (_err) {}
    }

    for (const peerId of Array.from(mediaCalls.keys())) {
      removePeerCallEntry(peerId);
    }
    mediaCalls.clear();
    remoteMediaStates.clear();
    primaryRemotePeerId = null;
    stopPrimaryAudioEl();
    closeLoopbackPc();

    if (localStream) {
      stopMediaTracks(localStream);
      localStream = null;
    }

    isCallActive = false;
    isMicMuted = false;
    isCamOff = false;
    callMediaVersion += 1;
    callStatus = { text: getOpenConnections().length > 0 ? 'Ready' : 'Idle', tone: 'idle' };

    if (reason) {
      appendSystemMessage(reason);
    }
    pushStateSync();
  }

  async function acquireLocalMediaStream() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showAlert('Media devices API is unavailable in this browser context.');
      return null;
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    } catch (err) {
      const errName = err?.name || '';
      if (errName === 'NotFoundError' || errName === 'OverconstrainedError') {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          showAlert('No camera detected — joined with voice only.', 'info');
          return audioOnly;
        } catch (audioErr) {
          if (audioErr?.name === 'NotFoundError') {
            try {
              const videoOnly = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
              showAlert('No microphone detected — joined with video only.', 'info');
              return videoOnly;
            } catch (_vErr) {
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
    const errName = err?.name || '';
    if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
      showAlert('Microphone/camera permission is needed. Click "Grant Mic/Cam" to allow access in a browser tab.');
    } else if (errName === 'NotReadableError' || errName === 'AbortError') {
      showAlert('Microphone or camera is busy or could not be opened. Close other apps and retry.');
    } else {
      showAlert(`Unable to access microphone/camera: ${err?.message || errName || 'Unknown error'}`);
    }
  }

  function wireLocalTrackEndListeners(stream) {
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (!isCallActive || localStream !== stream) return;
        if (stream.getVideoTracks().every((t) => t.readyState === 'ended')) {
          isCamOff = true;
        }
        if (stream.getAudioTracks().every((t) => t.readyState === 'ended')) {
          isMicMuted = true;
        }
        broadcastLocalMediaState();
        pushStateSync();
      });
    }
  }

  async function ensureSignalingConnected() {
    if (!peer || peer.destroyed) throw new Error('Peer session is not initialized.');
    if (!peer.disconnected && peer.open) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out reconnecting to PeerJS signaling server.'));
      }, SIGNALING_RECONNECT_TIMEOUT_MS);
      const onOpen = () => { cleanup(); resolve(); };
      const onError = (err) => { cleanup(); reject(err); };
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
      if (!currentEntry || currentEntry.call !== call) return;
      currentEntry.remoteStream = remoteStream;
      if (!primaryRemotePeerId || primaryRemotePeerId === remotePeerId) {
        primaryRemotePeerId = remotePeerId;
        attachPrimaryRemoteAudio(remoteStream);
      } else {
        attachExtraRemoteAudio(remotePeerId, remoteStream);
      }
      callMediaVersion += 1;
      callStatus = { text: 'In call', tone: 'live' };
      pushStateSync();

      const refreshOnTrackChange = () => {
        if (mediaCalls.get(remotePeerId)?.call === call) {
          if (primaryRemotePeerId === remotePeerId) {
            attachPrimaryRemoteAudio(remoteStream);
          }
          callMediaVersion += 1;
          pushStateSync();
        }
      };
      remoteStream.addEventListener('addtrack', refreshOnTrackChange);
      remoteStream.addEventListener('removetrack', refreshOnTrackChange);
    });

    call.on('iceStateChanged', (state) => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) return;
      if (state === 'checking') {
        callStatus = { text: 'Connecting media...', tone: 'ringing' };
      } else if (state === 'connected' || state === 'completed') {
        callStatus = { text: 'In call', tone: 'live' };
      } else if (state === 'disconnected') {
        callStatus = { text: 'Reconnecting...', tone: 'ringing' };
      }
      pushStateSync();
    });

    call.on('close', () => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) return;
      removePeerCallEntry(remotePeerId);
      if (mediaCalls.size === 0 && isCallActive) {
        if (shouldMaintainCall) {
          callStatus = { text: 'Reconnecting call...', tone: 'ringing' };
          pushStateSync();
          if (connections.has(remotePeerId)) {
            scheduleMaintainedCallRetry(1200);
          }
        } else {
          stopCall({ notifyPeers: false, reason: `${peerName || 'Peer'} ended the call.` });
        }
      } else {
        pushStateSync();
      }
    });

    call.on('error', (err) => {
      const currentEntry = mediaCalls.get(remotePeerId);
      if (!currentEntry || currentEntry.call !== call) return;
      console.warn('[WatchTogether] MediaConnection error:', err);
      removePeerCallEntry(remotePeerId);
      if (mediaCalls.size === 0 && isCallActive) {
        if (shouldMaintainCall) {
          callStatus = { text: 'Reconnecting call...', tone: 'ringing' };
          pushStateSync();
          if (connections.has(remotePeerId)) {
            scheduleMaintainedCallRetry(1400);
          }
        } else {
          showAlert('Media call failed to connect (NAT/firewall). Try adding free Metered TURN credentials in Settings.');
          stopCall({ notifyPeers: false });
        }
      } else {
        pushStateSync();
      }
    });
  }

  async function ensureMaintainedCallWithPeers({ forceDial = false } = {}) {
    if (!shouldMaintainCall || isRejoiningCall || isCallTransitioning || isCleaningUp || !peer || peer.destroyed) {
      return;
    }
    const openConns = getOpenConnections();
    if (openConns.length === 0) return;

    isRejoiningCall = true;
    try {
      if (!isCallActive || !localStream) {
        callStatus = { text: 'Rejoining call...', tone: 'ringing' };
        pushStateSync();
        const stream = await acquireLocalMediaStream();
        if (!stream) {
          callMediaAcquireAttempts += 1;
          if (callMediaAcquireAttempts <= 3 && shouldMaintainCall && !isCleaningUp) {
            scheduleMaintainedCallRetry(900, { forceDial });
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
        callMediaVersion += 1;
        saveCallSession(true, isMicMuted, isCamOff);
        pushStateSync();
      }

      if (pendingIncomingCall) {
        await answerIncomingCallWithStream(localStream);
      }

      const missingConns = getOpenConnections().filter((entry) => !mediaCalls.has(entry.conn.peer));
      if (missingConns.length === 0) return;

      await ensureSignalingConnected();
      for (const entry of missingConns) {
        if (!isCallActive || !localStream || !peer || peer.destroyed || mediaCalls.has(entry.conn.peer)) {
          continue;
        }
        if (!forceDial && peer.id && entry.conn.peer && peer.id < entry.conn.peer) {
          scheduleMaintainedCallRetry(950, { forceDial: true });
          continue;
        }
        const call = peer.call(entry.conn.peer, localStream, {
          metadata: { name: displayName, isReconnectCall: true },
        });
        if (!call) continue;
        if (!primaryRemotePeerId) primaryRemotePeerId = entry.conn.peer;
        mediaCalls.set(entry.conn.peer, { call, remoteStream: null, peerName: entry.name || 'Peer' });
        attachMediaCallListeners(call, entry.name || 'Peer');
      }
      broadcastLocalMediaState();
      pushStateSync();
    } catch (err) {
      console.warn('[WatchTogether] Failed to resume call:', err);
      if (shouldMaintainCall && !isCleaningUp && getOpenConnections().length > 0) {
        scheduleMaintainedCallRetry(1500, { forceDial: true });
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
    if (isCallTransitioning) return;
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
    callStatus = { text: 'Starting...', tone: 'ringing' };
    pushStateSync();

    try {
      const stream = await acquireLocalMediaStream();
      if (!stream) return;

      if (isCleaningUp || !peer || peer.destroyed || getOpenConnections().length === 0) {
        stopMediaTracks(stream);
        return;
      }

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
      callMediaVersion += 1;
      saveCallSession(true, isMicMuted, isCamOff);

      for (const entry of getOpenConnections()) {
        const call = peer.call(entry.conn.peer, localStream, {
          metadata: { name: displayName },
        });
        if (!call) continue;
        if (!primaryRemotePeerId) primaryRemotePeerId = entry.conn.peer;
        mediaCalls.set(entry.conn.peer, { call, remoteStream: null, peerName: entry.name || 'Peer' });
        attachMediaCallListeners(call, entry.name || 'Peer');
      }

      if (mediaCalls.size === 0) {
        stopCall({ notifyPeers: false });
        showAlert('Could not initiate PeerJS media call. Try again.');
        return;
      }

      callStatus = { text: 'Calling...', tone: 'ringing' };
      broadcastLocalMediaState();
      appendSystemMessage('Started voice & video call.');
      pushStateSync();
    } catch (err) {
      stopCall({ notifyPeers: false });
      showAlert(err?.message || 'Failed to start call.');
    } finally {
      isCallTransitioning = false;
      pushStateSync();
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
    callMediaVersion += 1;
    saveCallSession(true, isMicMuted, isCamOff);

    if (!primaryRemotePeerId) primaryRemotePeerId = incoming.peer;
    mediaCalls.set(incoming.peer, { call: incoming, remoteStream: null, peerName: callerName });
    attachMediaCallListeners(incoming, callerName);
    incoming.answer(localStream);

    callStatus = { text: 'Connecting media...', tone: 'ringing' };
    broadcastLocalMediaState();
    appendSystemMessage(`Joined call with ${callerName}.`);
    pushStateSync();
  }

  async function answerIncomingCall() {
    if (isCallTransitioning || !pendingIncomingCall) return;
    isCallTransitioning = true;
    callStatus = { text: 'Connecting...', tone: 'ringing' };
    pushStateSync();
    try {
      const stream = await acquireLocalMediaStream();
      if (!stream) return;
      await answerIncomingCallWithStream(stream);
    } catch (err) {
      showAlert(err?.message || 'Failed to answer call.');
    } finally {
      isCallTransitioning = false;
      pushStateSync();
    }
  }

  function declineIncomingCall() {
    if (!pendingIncomingCall) return;
    const incoming = pendingIncomingCall;
    const callerName = pendingIncomingPeerName || 'Peer';
    pendingIncomingCall = null;
    pendingIncomingPeerName = 'Peer';
    clearIncomingCallUI();

    const connEntry = connections.get(incoming.peer);
    if (connEntry?.conn?.open) {
      try {
        connEntry.conn.send({ type: 'CALL_DECLINED', senderName: displayName });
      } catch (_err) {}
    }
    try {
      incoming.close();
    } catch (_err) {}

    appendSystemMessage(`Declined call from ${callerName}.`);
    pushStateSync();
  }

  function handleIncomingMediaCall(expectedPeer, incomingCall) {
    if (peer !== expectedPeer || isCleaningUp) {
      try { incomingCall.close(); } catch (_err) {}
      return;
    }

    const remotePeerId = incomingCall.peer;
    const connEntry = connections.get(remotePeerId);
    const callerName =
      sanitizeName(incomingCall.metadata?.name) || (connEntry ? connEntry.name : '') || 'Peer';

    if (mediaCalls.has(remotePeerId)) {
      if (expectedPeer.id && expectedPeer.id < remotePeerId) {
        try { incomingCall.close(); } catch (_err) {}
        return;
      }
      removePeerCallEntry(remotePeerId);
    }

    if (isCallActive && localStream) {
      if (!primaryRemotePeerId) primaryRemotePeerId = remotePeerId;
      mediaCalls.set(remotePeerId, { call: incomingCall, remoteStream: null, peerName: callerName });
      attachMediaCallListeners(incomingCall, callerName);
      incomingCall.answer(localStream);
      broadcastLocalMediaState();
      pushStateSync();
      return;
    }

    if (pendingIncomingCall && pendingIncomingCall !== incomingCall) {
      try { pendingIncomingCall.close(); } catch (_err) {}
    }

    pendingIncomingCall = incomingCall;
    pendingIncomingPeerName = callerName;

    if (shouldMaintainCall) {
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
        pushStateSync();
      }
    });
    incomingCall.on('error', () => {
      if (pendingIncomingCall === incomingCall) {
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        pushStateSync();
      }
    });

    appendSystemMessage(`${callerName} is calling...`);
    callStatus = { text: 'Ringing', tone: 'ringing' };
    showIncomingCallUI(callerName);
  }

  function toggleMuteMic() {
    if (!isCallActive || !localStream) return;
    const audioTracks = localStream.getAudioTracks();
    if (audioTracks.length === 0) return;
    isMicMuted = !isMicMuted;
    desiredCallMicMuted = isMicMuted;
    for (const track of audioTracks) track.enabled = !isMicMuted;
    if (shouldMaintainCall) saveCallSession(true, isMicMuted, isCamOff);
    broadcastLocalMediaState();
    pushStateSync();
  }

  function toggleCamera() {
    if (!isCallActive || !localStream) return;
    const videoTracks = localStream.getVideoTracks();
    if (videoTracks.length === 0) return;
    isCamOff = !isCamOff;
    desiredCallCamOff = isCamOff;
    for (const track of videoTracks) track.enabled = !isCamOff;
    if (shouldMaintainCall) saveCallSession(true, isMicMuted, isCamOff);
    broadcastLocalMediaState();
    callMediaVersion += 1;
    pushStateSync();
  }

  // --- PeerJS Room Lifecycle & Data Handling ---

  function cleanupPeer({ preserveReconnect = false, preserveCallState = false } = {}) {
    isCleaningUp = true;
    clearConnectTimeout();
    if (!preserveReconnect) {
      clearReconnectTimer();
    }
    stopCall({ notifyPeers: false, preserveCallState });

    if (pendingGuestConn) {
      try { pendingGuestConn.close(); } catch (_err) {}
      pendingGuestConn = null;
    }
    for (const entry of connections.values()) {
      try { entry.conn.close(); } catch (_err) {}
    }
    connections.clear();
    roomPeerNames = [];
    pendingSeenBySender.clear();
    latestIncomingMessageId = null;

    if (peer) {
      try { peer.destroy(); } catch (_err) {}
      peer = null;
    }

    role = null;
    currentRoomId = null;
    self.__wtPeerRoomActive = false;
    isCleaningUp = false;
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
    const dataUrl = `data:image/gif;base64,${base64}`;

    const existingItem = chatHistory.find((item) => item.kind === 'chat' && item.id === transferId);
    if (existingItem) {
      existingItem.gifDataUrl = dataUrl;
      existingItem.gifAlt = transfer.gifAlt || existingItem.gifAlt;
      emitUiEvent('PEER_CHAT_GIF_UPDATED', {
        id: transferId,
        gifDataUrl: dataUrl,
        gifAlt: existingItem.gifAlt,
      });
    } else {
      appendChatMessage({
        id: transferId,
        author: transfer.author || 'Peer',
        text: '[GIF]',
        gifId: transfer.gifId || '',
        gifDataUrl: dataUrl,
        gifAlt: transfer.gifAlt,
        timestamp: transfer.timestamp,
        isSelf: false,
      });
    }
  }

  function handlePeerData(sourceConn, data) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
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
      pushStateSync();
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
      pushStateSync();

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
        pushStateSync();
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
      if (!text && !gifId) return;

      const msgId = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : null;
      const author = sanitizeName(data.author) || (entry ? entry.name : 'Peer');
      const gifAlt = typeof data.gifAlt === 'string' && data.gifAlt.trim() ? data.gifAlt.trim() : 'GIF';
      const timestamp = typeof data.timestamp === 'number' ? data.timestamp : Date.now();

      appendChatMessage({
        id: msgId,
        author,
        text,
        gifId,
        gifAlt: gifId ? getCuratedGif(gifId).alt : gifAlt,
        timestamp,
        isSelf: false,
      });

      const notifyText = gifId ? (text && text !== '[GIF]' ? text : 'Sent a GIF') : text;
      sendToOwningTab({
        type: 'CHAT_RECEIVED',
        id: msgId,
        author,
        text: notifyText,
        timestamp,
        unread: !isUiVisible,
      });

      if (!isUiVisible) {
        if (!isChatSoundMuted) {
          Promise.resolve(self.__wtOffscreenAudio?.playNotifyChime?.()).catch(() => {});
        }
        if (msgId) {
          latestIncomingMessageId = msgId;
          pendingSeenBySender.set(`${sourceConn.peer}|${author}`, {
            id: msgId,
            sourcePeerId: sourceConn.peer,
          });
        }
      } else {
        latestIncomingMessageId = null;
        sendToOwningTab({ type: 'CHAT_CLEAR_UNREAD' });
        if (msgId) {
          const senderKey = `${sourceConn.peer}|${author}`;
          if (sendChatSeenReceipt(sourceConn, msgId)) {
            pendingSeenBySender.delete(senderKey);
          } else {
            pendingSeenBySender.set(senderKey, { id: msgId, sourcePeerId: sourceConn.peer });
          }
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
      const lastSeenId = typeof data.lastSeenId === 'string' ? data.lastSeenId.trim() : '';
      if (!lastSeenId) return;
      if (outgoingMessageOrder.includes(lastSeenId)) {
        updateOutgoingSeenReceipt(lastSeenId);
      } else if (role === 'host') {
        broadcastToPeers({ type: 'CHAT_SEEN', lastSeenId }, sourceConn.peer);
      }
      return;
    }

    if (data.type === 'EMOJI_REACTION') {
      const emoji = typeof data.emoji === 'string' ? data.emoji.trim().slice(0, 8) : '';
      if (!emoji) return;
      if (role === 'host') {
        broadcastToPeers({ type: 'EMOJI_REACTION', emoji, senderName: data.senderName }, sourceConn.peer);
      }
      sendToOwningTab({ type: 'EMOJI_REACTION', emoji });
      return;
    }

    if (data.type === 'SHARE_VIDEO' || data.type === 'CHANGE_VIDEO') {
      const url = typeof data.url === 'string' ? data.url.trim() : '';
      if (!isInjectableUrl(url)) return;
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
      sendToOwningTab({ type: 'RENDER_CAPTION', text: data.text, original: data.original });
      if (role === 'host') broadcastToPeers(data, sourceConn.peer);
      return;
    }

    if (data.type === 'VIDEO_EVENT' || data.type === 'SYNC_STATE') {
      const senderName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      if (role === 'host') {
        broadcastToPeers({ ...data, senderName }, sourceConn.peer);
      }
      applyIncomingVideoSync({ ...data, senderName });
      return;
    }

    if (data.type === 'CALL_ENDED') {
      const peerName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      if (pendingIncomingCall && pendingIncomingCall.peer === sourceConn.peer) {
        const pending = pendingIncomingCall;
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        try { pending.close(); } catch (_err) {}
      }
      removePeerCallEntry(sourceConn.peer);
      if (mediaCalls.size === 0 && (isCallActive || shouldMaintainCall)) {
        stopCall({ notifyPeers: false, preserveCallState: false, reason: `${peerName} ended the call.` });
      } else {
        pushStateSync();
      }
      return;
    }

    if (data.type === 'CALL_DECLINED') {
      const peerName = sanitizeName(data.senderName) || (entry ? entry.name : 'Peer');
      removePeerCallEntry(sourceConn.peer);
      appendSystemMessage(`${peerName} declined the call.`);
      if (mediaCalls.size === 0 && (isCallActive || shouldMaintainCall)) {
        stopCall({ notifyPeers: false, preserveCallState: false });
      } else {
        pushStateSync();
      }
      return;
    }

    if (data.type === 'CALL_MEDIA_STATE') {
      remoteMediaStates.set(sourceConn.peer, {
        micMuted: Boolean(data.micMuted),
        camOff: Boolean(data.camOff),
      });
      pushStateSync();
    }
  }

  function attachHostConnection(conn) {
    const initialName = sanitizeName(conn.metadata?.name) || 'Guest';

    conn.on('open', async () => {
      connections.set(conn.peer, { conn, name: initialName, announced: false });
      pushStateSync();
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

    conn.on('data', (data) => handlePeerData(conn, data));

    conn.on('close', () => {
      const existing = connections.get(conn.peer);
      connections.delete(conn.peer);
      if (pendingIncomingCall && pendingIncomingCall.peer === conn.peer) {
        const pending = pendingIncomingCall;
        pendingIncomingCall = null;
        pendingIncomingPeerName = 'Peer';
        clearIncomingCallUI();
        try { pending.close(); } catch (_err) {}
      }
      removePeerCallEntry(conn.peer);

      if (!isCleaningUp && existing) {
        const departedName = existing.name || 'Guest';
        appendSystemMessage(`${departedName} left the room.`);
        if (role === 'host') {
          broadcastToPeers({ type: 'PEER_LIST', peers: getHostPeerNamesList() });
          broadcastToPeers({ type: 'SYSTEM', text: `${departedName} left the room.` });
        }
        if ((isCallActive || shouldMaintainCall) && mediaCalls.size === 0) {
          if (shouldMaintainCall) {
            callStatus = { text: 'Reconnecting call...', tone: 'ringing' };
          } else {
            stopCall({ notifyPeers: false, reason: 'Call ended because peer disconnected.' });
            return;
          }
        }
        pushStateSync();
      }
    });

    conn.on('error', (err) => console.warn('[WatchTogether] Host DataChannel error:', err));
  }

  function isFatalPeerError(err) {
    const type = err?.type || '';
    return (
      type === 'invalid-id' ||
      type === 'unavailable-id' ||
      type === 'invalid-key' ||
      type === 'browser-incompatible' ||
      type === 'ssl-unavailable'
    );
  }

  function isHardFormatError(err) {
    const type = err?.type || '';
    return (
      type === 'invalid-id' ||
      type === 'invalid-key' ||
      type === 'browser-incompatible' ||
      type === 'ssl-unavailable'
    );
  }

  function describePeerError(err, targetId) {
    switch (err?.type) {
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
        return err?.message || 'Peer connection error occurred.';
    }
  }

  function createRoom(attempt = 0, fixedRoomId = null) {
    if (typeof self.Peer !== 'function') {
      showAlert('PeerJS failed to load locally. Reload the extension and try again.');
      setStatusBadge('error', 'PeerJS missing');
      return;
    }

    const isRejoin = Boolean(fixedRoomId);
    const shouldPersistHostRoom = () => isRejoin || opened || hasEverConnectedInRoom;
    hideAlert();
    cleanupPeer({ preserveReconnect: isRejoin, preserveCallState: isRejoin || shouldMaintainCall });
    roomBusy = true;

    const candidateRoomId = fixedRoomId || generateRoomId();
    const hostPeer = new self.Peer(candidateRoomId, buildPeerOptions());
    peer = hostPeer;
    role = 'host';
    currentRoomId = candidateRoomId;
    self.__wtPeerRoomActive = true;
    setStatusBadge('connecting', isRejoin ? 'Reopening' : 'Creating');

    let opened = false;
    const scheduleHostReopen = (statusLabel = 'Reconnecting', delayMs = 1500) => {
      cleanupPeer({ preserveReconnect: true, preserveCallState: true });
      role = 'host';
      currentRoomId = candidateRoomId;
      self.__wtPeerRoomActive = true;
      setStatusBadge('connecting', statusLabel);
      reconnectTimer = setTimeout(() => createRoom(attempt + 1, candidateRoomId), delayMs);
    };

    connectTimeoutId = setTimeout(() => {
      if (peer !== hostPeer || isCleaningUp || opened) return;
      if (shouldPersistHostRoom()) {
        scheduleHostReopen('Reconnecting', Math.min(3000, 1200 + attempt * 250));
        return;
      }
      roomBusy = false;
      clearRoomSession();
      cleanupPeer();
      setStatusBadge('error', 'Timeout');
      showAlert('Timed out connecting to PeerJS signaling server. Check your network and try again.');
    }, CONNECT_TIMEOUT_MS);

    hostPeer.on('open', (id) => {
      if (peer !== hostPeer || isCleaningUp) return;
      clearConnectTimeout();
      clearReconnectTimer();
      opened = true;
      hasEverConnectedInRoom = true;
      role = 'host';
      currentRoomId = id;
      roomBusy = false;
      self.__wtPeerRoomActive = true;
      saveRoomSession(id, 'host');
      setStatusBadge('connected', 'Host Live');
      appendSystemMessage(
        isRejoin ? `Reconnected as Host in room ${id}.` : `Room ${id} created. Share the Room ID with a friend.`
      );
      refreshTabVideoStatus().then((st) => {
        if (!isRejoin && !lastSharedVideoUrl && st?.url && isInjectableUrl(st.url)) {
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

    hostPeer.on('call', (incomingCall) => handleIncomingMediaCall(hostPeer, incomingCall));

    hostPeer.on('disconnected', () => {
      if (peer !== hostPeer || isCleaningUp || hostPeer.destroyed) return;
      try {
        hostPeer.reconnect();
      } catch (_err) {}
    });

    hostPeer.on('error', (err) => {
      if (peer !== hostPeer || isCleaningUp) return;
      if (!opened && err?.type === 'unavailable-id') {
        if (shouldPersistHostRoom()) {
          scheduleHostReopen('Reopening', Math.min(3000, REJOIN_RETRY_BASE_MS + attempt * 400));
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
      if (opened && !isFatalPeerError(err) && getOpenConnections().length > 0) {
        showAlert(describePeerError(err, candidateRoomId));
        return;
      }
      roomBusy = false;
      clearRoomSession();
      cleanupPeer();
      setStatusBadge('error', 'Error');
      showAlert(describePeerError(err, candidateRoomId));
    });
  }

  function joinRoom(rawRoomId, options = {}) {
    const { isAutoReconnect = false, retryAttempt = 0 } = options;
    const targetRoomId = extractRoomIdFromInput(rawRoomId);
    if (!targetRoomId) {
      showAlert('Enter a Room ID to join.');
      return;
    }
    if (!PEER_ID_REGEX.test(targetRoomId)) {
      showAlert('Invalid Room ID format. Use letters, numbers, hyphens, or underscores.');
      return;
    }
    if (typeof self.Peer !== 'function') {
      showAlert('PeerJS failed to load locally. Reload the extension and try again.');
      setStatusBadge('error', 'PeerJS missing');
      return;
    }

    hideAlert();
    cleanupPeer({ preserveReconnect: isAutoReconnect, preserveCallState: isAutoReconnect || shouldMaintainCall });
    roomBusy = true;

    const guestPeer = new self.Peer(buildPeerOptions());
    peer = guestPeer;
    role = 'guest';
    currentRoomId = targetRoomId;
    self.__wtPeerRoomActive = true;
    saveRoomSession(targetRoomId, 'guest');
    if (isAutoReconnect) {
      hasEverConnectedInRoom = true;
    }
    setStatusBadge('connecting', isAutoReconnect ? 'Reconnecting' : 'Joining');

    let hasJoinedRoom = false;

    const scheduleGuestReconnect = (statusLabel = 'Reconnecting') => {
      cleanupPeer({ preserveReconnect: true, preserveCallState: true });
      role = 'guest';
      currentRoomId = targetRoomId;
      self.__wtPeerRoomActive = true;
      setStatusBadge('connecting', statusLabel);
      const delayMs = Math.min(3000, GUEST_RECONNECT_DELAY_MS + retryAttempt * 200);
      reconnectTimer = setTimeout(() => {
        joinRoom(targetRoomId, { isAutoReconnect: true, retryAttempt: retryAttempt + 1 });
      }, delayMs);
    };

    connectTimeoutId = setTimeout(() => {
      if (peer !== guestPeer || isCleaningUp) return;
      if (isAutoReconnect || hasEverConnectedInRoom || hasJoinedRoom) {
        scheduleGuestReconnect();
        return;
      }
      roomBusy = false;
      clearRoomSession();
      cleanupPeer();
      setStatusBadge('disconnected', 'Offline');
      showAlert('Connection timed out. Verify the Room ID and make sure the host is online.');
    }, CONNECT_TIMEOUT_MS);

    guestPeer.on('open', () => {
      if (peer !== guestPeer || isCleaningUp || hasJoinedRoom) return;
      const conn = guestPeer.connect(targetRoomId, {
        reliable: true,
        metadata: { name: displayName },
      });
      pendingGuestConn = conn;

      conn.on('open', () => {
        if (peer !== guestPeer || isCleaningUp) return;
        clearConnectTimeout();
        clearReconnectTimer();
        pendingGuestConn = null;
        hasJoinedRoom = true;
        hasEverConnectedInRoom = true;
        connections.set(conn.peer, { conn, name: 'Host', announced: true });
        roomBusy = false;
        saveRoomSession(targetRoomId, 'guest');
        setStatusBadge('connected', 'Connected');
        appendSystemMessage(
          isAutoReconnect ? `Reconnected to room ${targetRoomId}.` : `Joined room ${targetRoomId}.`
        );
        conn.send({ type: 'HELLO', name: displayName });
        flushPendingSeenReceipts();
        refreshTabVideoStatus();
      });

      conn.on('data', (data) => handlePeerData(conn, data));

      conn.on('close', () => {
        if (isCleaningUp) return;
        const wasOpen = connections.has(conn.peer);
        if (!conn.__wtRoomClosed && (wasOpen || isAutoReconnect || hasEverConnectedInRoom)) {
          if (wasOpen) appendSystemMessage('Host navigating or reconnecting...');
          scheduleGuestReconnect();
          return;
        }
        roomBusy = false;
        clearRoomSession();
        cleanupPeer();
        setStatusBadge('disconnected', 'Offline');
        if (wasOpen) {
          appendSystemMessage('Host closed the room.');
          showAlert('Host disconnected from the room.', 'info');
        } else {
          showAlert('Could not establish DataChannel with the host.');
        }
      });

      conn.on('error', (err) => {
        if (!isCleaningUp) console.warn('[WatchTogether] Guest DataChannel error:', err);
      });
    });

    guestPeer.on('call', (incomingCall) => handleIncomingMediaCall(guestPeer, incomingCall));

    guestPeer.on('disconnected', () => {
      if (peer !== guestPeer || isCleaningUp || guestPeer.destroyed) return;
      try {
        guestPeer.reconnect();
      } catch (_err) {}
    });

    guestPeer.on('error', (err) => {
      if (peer !== guestPeer || isCleaningUp) return;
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
      roomBusy = false;
      clearRoomSession();
      cleanupPeer();
      setStatusBadge('error', 'Error');
      showAlert(describePeerError(err, targetRoomId));
    });
  }

  async function leaveRoom() {
    const leftRoom = currentRoomId;
    roomBusy = false;
    if (isCallActive || shouldMaintainCall || mediaCalls.size > 0 || pendingIncomingCall) {
      stopCall({ notifyPeers: true, preserveCallState: false });
    }
    if (role === 'host' && getOpenConnections().length > 0) {
      broadcastToPeers({ type: 'ROOM_CLOSED' });
    }
    await clearRoomSession();
    cleanupPeer();
    chatHistory.length = 0;
    outgoingMessageOrder.length = 0;
    latestSeenOutgoingId = null;
    syncActivityText = 'Waiting for playback actions...';
    emitUiEvent('PEER_CHAT_RESET');
    setStatusBadge('disconnected', 'Offline');
    if (leftRoom) {
      appendSystemMessage(`Left room ${leftRoom}.`);
    }
    chrome.runtime.sendMessage({ type: 'PEER_BG_CLEANUP_OFFSCREEN' }).catch(() => {});
  }

  async function sendGifAssetChunks(gif, messageId, timestamp) {
    const response = await fetch(gif.src);
    if (!response.ok) throw new Error('Unable to read bundled GIF.');
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_GIF_TRANSFER_BYTES) throw new Error('GIF is too large to send.');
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

  function handleLocalVideoEvent(message, senderTabId) {
    if (!message || message.type !== 'VIDEO_EVENT') return;
    if (typeof owningTabId === 'number' && typeof senderTabId === 'number' && senderTabId !== owningTabId) {
      return;
    }
    if (message.eventId) {
      if (seenVideoEventIds.has(message.eventId)) return;
      seenVideoEventIds.add(message.eventId);
      if (seenVideoEventIds.size > 50) {
        const oldest = seenVideoEventIds.values().next().value;
        seenVideoEventIds.delete(oldest);
      }
    }
    if (!isAutoSyncEnabled || getOpenConnections().length === 0) return;

    const payload = {
      type: 'VIDEO_EVENT',
      action: message.action,
      currentTime: Number.isFinite(message.currentTime) ? message.currentTime : 0,
      paused: Boolean(message.paused),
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
    syncActivityText = `You: ${verb} · ${formatDuration(message.currentTime)}`;
    emitUiEvent('PEER_SYNC_ACTIVITY', { syncActivityText });
  }

  async function handleLocalUrlChange(senderTabId, url, title) {
    if (typeof owningTabId === 'number' && typeof senderTabId === 'number' && senderTabId !== owningTabId) {
      return;
    }
    if (isRemoteNavigating || !isInjectableUrl(url) || !role || !currentRoomId) return;
    let state = await refreshTabVideoStatus();
    if (!isAutoSyncEnabled || getOpenConnections().length === 0) return;
    if (url === lastSharedVideoUrl) return;
    if (!state || !state.hasVideo) {
      await new Promise((r) => setTimeout(r, 1100));
      if (getOpenConnections().length === 0) return;
      state = await refreshTabVideoStatus();
    }
    if (!state || !state.hasVideo || !isInjectableUrl(state.url) || state.url !== url) return;
    await saveLastSharedUrl(url);
    const payload = {
      type: 'CHANGE_VIDEO',
      url,
      title: (typeof title === 'string' && title.trim()) || state.title || url,
    };
    broadcastToPeers(payload);
    appendSystemMessage(`Auto-shared "${payload.title}" with room.`);
  }

  async function bootstrapFromBackgroundConfig(options = {}) {
    const { autoRestore = false } = options;
    const res = await chrome.runtime.sendMessage({ type: 'PEER_BG_CONFIG' }).catch(() => null);
    if (!res?.ok) return;
    const local = res.local || {};
    const session = res.session || {};
    const savedName = sanitizeName(local.wt_display_name);
    displayName = savedName || generateDefaultName();
    if (local.wt_turn_credentials && typeof local.wt_turn_credentials === 'object') {
      turnSettings = {
        urls: typeof local.wt_turn_credentials.urls === 'string' ? local.wt_turn_credentials.urls : '',
        username: typeof local.wt_turn_credentials.username === 'string' ? local.wt_turn_credentials.username : '',
        credential: typeof local.wt_turn_credentials.credential === 'string' ? local.wt_turn_credentials.credential : '',
      };
    }
    if (typeof local.wt_auto_sync === 'boolean') isAutoSyncEnabled = local.wt_auto_sync;
    if (typeof local.wt_chat_sound_muted === 'boolean') isChatSoundMuted = local.wt_chat_sound_muted;
    if (typeof session.lastSharedUrl === 'string') lastSharedVideoUrl = session.lastSharedUrl;
    if (typeof session.sessionTabId === 'number') owningTabId = session.sessionTabId;

    if (
      autoRestore &&
      !role &&
      !currentRoomId &&
      typeof session.roomId === 'string' &&
      session.roomId.trim() &&
      (session.role === 'host' || session.role === 'guest')
    ) {
      hasEverConnectedInRoom = true;
      if (session.callActive) {
        shouldMaintainCall = true;
        desiredCallMicMuted = Boolean(session.callMicMuted);
        desiredCallCamOff = Boolean(session.callCamOff);
        callStatus = { text: 'Rejoining call...', tone: 'ringing' };
      }
      if (session.role === 'host') {
        createRoom(0, session.roomId.trim());
      } else {
        joinRoom(session.roomId.trim(), { isAutoReconnect: true, retryAttempt: 0 });
      }
    }
  }

  bootstrapFromBackgroundConfig({ autoRestore: true });

  // Handle commands relayed from sidepanel.js & background.js
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'peer-engine') {
      return false;
    }

    if (message.type === 'PEER_LOCAL_VIDEO_EVENT') {
      handleLocalVideoEvent(message.event, message.tabId);
      return false;
    }

    if (message.type === 'PEER_LOCAL_URL_CHANGE') {
      handleLocalUrlChange(message.tabId, message.url, message.title);
      return false;
    }

    if (message.type !== 'PEER_CMD') {
      return false;
    }

    const cmd = message.cmd;
    if (typeof message.tabId === 'number' && (owningTabId === null || cmd === 'CREATE_ROOM' || cmd === 'JOIN_ROOM')) {
      owningTabId = message.tabId;
    }

    if (cmd === 'GET_SNAPSHOT') {
      if (typeof message.tabId === 'number' && owningTabId === null) {
        owningTabId = message.tabId;
      }
      refreshTabVideoStatus().then(() => {
        sendResponse({ ok: true, state: buildSnapshot() });
      });
      return true;
    }

    if (cmd === 'UPDATE_CONFIG') {
      if (typeof message.displayName === 'string') {
        displayName = sanitizeName(message.displayName) || displayName;
      }
      if (message.turnSettings && typeof message.turnSettings === 'object') {
        turnSettings = { ...turnSettings, ...message.turnSettings };
      }
      if (typeof message.isAutoSyncEnabled === 'boolean') {
        isAutoSyncEnabled = message.isAutoSyncEnabled;
      }
      if (typeof message.isChatSoundMuted === 'boolean') {
        isChatSoundMuted = message.isChatSoundMuted;
      }
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'SET_UI_VISIBLE') {
      isUiVisible = Boolean(message.visible);
      if (isUiVisible) {
        flushPendingSeenReceipts();
      }
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'CREATE_ROOM') {
      bootstrapFromBackgroundConfig().then(() => {
        if (typeof message.tabId === 'number') owningTabId = message.tabId;
        createRoom(0);
        sendResponse({ ok: true });
      });
      return true;
    }

    if (cmd === 'JOIN_ROOM') {
      bootstrapFromBackgroundConfig().then(() => {
        if (typeof message.tabId === 'number') owningTabId = message.tabId;
        joinRoom(message.roomId, { isAutoReconnect: false, retryAttempt: 0 });
        sendResponse({ ok: true });
      });
      return true;
    }

    if (cmd === 'LEAVE_ROOM') {
      leaveRoom().then(() => sendResponse({ ok: true }));
      return true;
    }

    if (cmd === 'SEND_CHAT') {
      const text = String(message.text || '').trim();
      if (!text) { sendResponse({ ok: false }); return false; }
      if (getOpenConnections().length === 0) {
        showAlert('Connect with a peer before sending messages.', 'info');
        sendResponse({ ok: false });
        return false;
      }
      const id = generateMessageId();
      const timestamp = Date.now();
      const payload = { type: 'CHAT', id, author: displayName, text: text.slice(0, 1000), timestamp };
      broadcastToPeers(payload);
      appendChatMessage({ id, author: displayName, text: payload.text, timestamp, isSelf: true });
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'SEND_GIF') {
      if (getOpenConnections().length === 0) {
        showAlert('Connect with a peer before sending GIFs.', 'info');
        sendResponse({ ok: false });
        return false;
      }
      const gif = getCuratedGif(message.gifId);
      if (!gif) { sendResponse({ ok: false }); return false; }
      const id = generateMessageId();
      const timestamp = Date.now();
      broadcastToPeers({
        type: 'CHAT', id, author: displayName, text: '[GIF]', gifId: gif.id, gifAlt: gif.alt, timestamp,
      });
      appendChatMessage({
        id, author: displayName, text: '[GIF]', gifId: gif.id, gifAlt: gif.alt, timestamp, isSelf: true,
      });
      sendGifAssetChunks(gif, id, timestamp).catch((err) => {
        console.warn('[WatchTogether] GIF chunk error:', err);
        showAlert('Could not share the GIF with your room.');
      });
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'SEND_EMOJI') {
      const emoji = typeof message.emoji === 'string' ? message.emoji.trim().slice(0, 8) : '';
      if (!emoji) { sendResponse({ ok: false }); return false; }
      sendToOwningTab({ type: 'EMOJI_REACTION', emoji });
      if (getOpenConnections().length > 0) {
        broadcastToPeers({ type: 'EMOJI_REACTION', emoji, senderName: displayName, timestamp: Date.now() });
      }
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'SHARE_VIDEO') {
      refreshTabVideoStatus().then((st) => {
        if (!st?.hasVideo || !isInjectableUrl(st.url)) {
          showAlert('Open a supported video or song before sharing.', 'info');
          sendResponse({ ok: false });
          return;
        }
        if (getOpenConnections().length === 0) {
          showAlert('Connect with a peer before sharing the video.', 'info');
          sendResponse({ ok: false });
          return;
        }
        const payload = {
          type: 'SHARE_VIDEO',
          url: st.url,
          title: st.title || st.url,
          currentTime: Number.isFinite(st.currentTime) ? st.currentTime : 0,
          paused: Boolean(st.paused),
          hasVideo: true,
          senderName: displayName,
          timestamp: Date.now(),
        };
        broadcastToPeers(payload);
        saveLastSharedUrl(st.url);
        appendSystemMessage(`Shared "${payload.title}" with room.`);
        sendResponse({ ok: true });
      });
      return true;
    }

    if (cmd === 'SYNC_NOW') {
      refreshTabVideoStatus().then((st) => {
        if (!st?.hasVideo) {
          showAlert('No video or audio element detected on the active tab.', 'info');
          sendResponse({ ok: false });
          return;
        }
        if (getOpenConnections().length === 0) {
          showAlert('Connect with a peer in a room before syncing playback.', 'info');
          sendResponse({ ok: false });
          return;
        }
        const time = Number.isFinite(st.currentTime) ? st.currentTime : 0;
        broadcastToPeers({
          type: 'SYNC_STATE',
          action: 'sync',
          currentTime: time,
          paused: Boolean(st.paused),
          playbackRate: Number.isFinite(st.playbackRate) ? st.playbackRate : 1,
          senderName: displayName,
          timestamp: Date.now(),
        });
        syncActivityText = `You: Synced all to ${formatDuration(time)}`;
        emitUiEvent('PEER_SYNC_ACTIVITY', { syncActivityText });
        sendResponse({ ok: true });
      });
      return true;
    }

    if (cmd === 'REFRESH_TAB') {
      refreshTabVideoStatus().then((st) => sendResponse({ ok: true, tabVideoState: st }));
      return true;
    }

    if (cmd === 'NAVIGATE_TO_URL') {
      if (typeof owningTabId === 'number' && isInjectableUrl(message.url)) {
        chrome.runtime.sendMessage({ type: 'PEER_BG_NAVIGATE_TAB', tabId: owningTabId, url: message.url }).catch(() => {});
      }
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'SEND_CAPTION' && message.text) {
      if (getOpenConnections().length > 0) {
        broadcastToPeers({ type: 'CAPTION', text: message.text, original: message.original });
      }
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'START_CALL') {
      startCall().then(() => sendResponse({ ok: true }));
      return true;
    }
    if (cmd === 'ANSWER_CALL') {
      answerIncomingCall().then(() => sendResponse({ ok: true }));
      return true;
    }
    if (cmd === 'DECLINE_CALL') {
      declineIncomingCall();
      sendResponse({ ok: true });
      return false;
    }
    if (cmd === 'TOGGLE_MIC') {
      toggleMuteMic();
      sendResponse({ ok: true });
      return false;
    }
    if (cmd === 'TOGGLE_CAM') {
      toggleCamera();
      sendResponse({ ok: true });
      return false;
    }
    if (cmd === 'DISMISS_ALERT') {
      hideAlert();
      sendResponse({ ok: true });
      return false;
    }

    if (cmd === 'LOOPBACK_REQUEST') {
      startVideoLoopback(message.uiSessionId).then(sendResponse);
      return true;
    }
    if (cmd === 'LOOPBACK_ANSWER') {
      finishVideoLoopbackAnswer(message.uiSessionId, message.sdp).then(sendResponse);
      return true;
    }
    if (cmd === 'LOOPBACK_ICE') {
      addUiLoopbackIce(message.uiSessionId, message.candidate).then(sendResponse);
      return true;
    }

    return false;
  });
})();
