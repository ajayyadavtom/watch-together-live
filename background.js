/** WatchTogether Live MV3 service worker. */
const OFFSCREEN_PATH = 'offscreen.html';
const SARVAM_KEY = 'wt_sarvam_api_key';
let activeTranslationTabId = null;
let creatingOffscreenPromise = null;
const SESSION_KEYS = [
  'roomId',
  'role',
  'drawerOpen',
  'sessionTabId',
  'lastSharedUrl',
  'callActive',
  'callMicMuted',
  'callCamOff',
];
const STATE_QUERY_TIMEOUT_MS = 280;
const STATE_MULTI_FRAME_GRACE_MS = 75;
const COMMAND_TIMEOUT_MS = 380;
const NETFLIX_COMMAND_TIMEOUT_MS = 550;

// Short-lived in-flight RPC collectors (held only for <= 550ms per request).
const pendingStateQueries = new Map();
const pendingCommandRequests = new Map();
const incomingCallNotifications = new Map();

function configureExtensionEnvironment() {
  if (chrome.storage?.session?.setAccessLevel) {
    chrome.storage.session
      .setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })
      .catch((error) => {
        console.warn('[WatchTogether] Failed to set session storage access level:', error);
      });
  }
}

chrome.runtime.onInstalled.addListener(configureExtensionEnvironment);
chrome.runtime.onStartup.addListener(configureExtensionEnvironment);
configureExtensionEnvironment();

function isInjectableHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

function isNetflixUrl(url) {
  return typeof url === 'string' && /^https:\/\/www\.netflix\.com\//i.test(url);
}

async function ensureContentInjected(tabId, tabUrl = '') {
  if (!chrome.scripting?.executeScript) {
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['content.js'],
    });
  } catch (_allFramesErr) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  }
  if (isNetflixUrl(tabUrl)) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['netflix-bridge.js'],
        world: 'MAIN',
      });
    } catch (_netflixErr) {
      // Main world bridge may already be injected via manifest.
    }
  }
}

async function resolveTargetTab(explicitTabId, sender) {
  if (typeof explicitTabId === 'number') {
    try {
      const tab = await chrome.tabs.get(explicitTabId);
      if (tab && typeof tab.id === 'number') {
        return tab;
      }
    } catch (_err) {
      return null;
    }
  }
  if (sender && sender.tab && typeof sender.tab.id === 'number') {
    return sender.tab;
  }
  try {
    const winTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (winTabs[0]) {
      return winTabs[0];
    }
  } catch (_err) {
    // Fallback below.
  }
  const anyTabs = await chrome.tabs.query({ active: true });
  return anyTabs[0] || null;
}

function scoreMediaCandidate(state) {
  if (!state || !state.hasVideo) {
    return -1;
  }
  let score = 0;
  if (state.isNetflix) score += 10000;
  if (!state.paused) score += 2000;
  if (state.mediaType === 'video' && (state.area || 0) >= 100 * 60) score += 1000;
  if (state.isLive || (typeof state.duration === 'number' && state.duration > 5)) score += 500;
  if (state.mediaType === 'video') score += 200;
  if (!state.isSpotifyFallback) score += 100;
  if (state.isTopFrame) score += 10;
  if (typeof state.area === 'number' && Number.isFinite(state.area)) {
    score += Math.min(500, Math.round(state.area / 1000));
  }
  return score;
}

function finalizeStateQuery(requestId) {
  const entry = pendingStateQueries.get(requestId);
  if (!entry) {
    return;
  }
  pendingStateQueries.delete(requestId);
  clearTimeout(entry.maxTimer);
  if (entry.graceTimer) {
    clearTimeout(entry.graceTimer);
  }

  let best = null;
  let bestScore = -1;
  for (const candidate of entry.candidates) {
    const score = scoreMediaCandidate(candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  if (best && best.hasVideo) {
    entry.resolve({
      ...best,
      ok: true,
      url: entry.tab.url || best.url || '',
      title: entry.tab.title || best.title || '',
    });
    return;
  }

  entry.resolve({
    ok: true,
    hasVideo: false,
    url: entry.tab.url || '',
    title: entry.tab.title || '',
  });
}

async function queryTabVideoState(explicitTabId, sender) {
  const tab = await resolveTargetTab(explicitTabId, sender);
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: 'NO_TAB' };
  }
  if (!isInjectableHttpUrl(tab.url)) {
    return { ok: false, error: 'UNSUPPORTED_TAB' };
  }

  const requestId = `wt-state-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const resultPromise = new Promise((resolve) => {
    const maxTimer = setTimeout(() => {
      finalizeStateQuery(requestId);
    }, STATE_QUERY_TIMEOUT_MS);

    pendingStateQueries.set(requestId, {
      tab,
      candidates: [],
      resolve,
      maxTimer,
      graceTimer: null,
    });
  });

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'WT_FRAME_GET_STATE', wtRequestId: requestId });
  } catch (_err) {
    try {
      await ensureContentInjected(tab.id, tab.url);
      await chrome.tabs.sendMessage(tab.id, { type: 'WT_FRAME_GET_STATE', wtRequestId: requestId });
    } catch (injectErr) {
      const entry = pendingStateQueries.get(requestId);
      if (entry) {
        pendingStateQueries.delete(requestId);
        clearTimeout(entry.maxTimer);
        if (entry.graceTimer) clearTimeout(entry.graceTimer);
      }
      return {
        ok: false,
        error: 'INJECT_FAILED',
        message: injectErr ? injectErr.message : 'Unable to reach page media script.',
      };
    }
  }

  return resultPromise;
}

function finalizeCommandRequest(requestId) {
  const entry = pendingCommandRequests.get(requestId);
  if (!entry) {
    return;
  }
  pendingCommandRequests.delete(requestId);
  clearTimeout(entry.timer);

  if (entry.succeeded) {
    entry.resolve({ ok: true });
    return;
  }
  if (entry.bestError) {
    entry.resolve(entry.bestError);
    return;
  }
  entry.resolve({
    ok: false,
    error: 'NO_VIDEO',
    message: 'No media element found on active page.',
  });
}

function getCommandErrorPriority(errorCode) {
  if (errorCode === 'AUTOPLAY_BLOCKED') return 3;
  if (errorCode === 'PLAYBACK_ERROR') return 2;
  if (errorCode === 'NO_VIDEO') return 1;
  return 0;
}

async function sendTabRemoteVideoCommand(explicitTabId, command, sender) {
  const tab = await resolveTargetTab(explicitTabId, sender);
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: 'NO_TAB' };
  }
  if (!isInjectableHttpUrl(tab.url)) {
    return { ok: false, error: 'UNSUPPORTED_TAB' };
  }

  const requestId = `wt-cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const timeoutMs = isNetflixUrl(tab.url) ? NETFLIX_COMMAND_TIMEOUT_MS : COMMAND_TIMEOUT_MS;

  const resultPromise = new Promise((resolve) => {
    const timer = setTimeout(() => {
      finalizeCommandRequest(requestId);
    }, timeoutMs);

    pendingCommandRequests.set(requestId, {
      resolve,
      timer,
      succeeded: false,
      bestError: null,
    });
  });

  const payload = {
    ...command,
    type: 'REMOTE_VIDEO_COMMAND',
    wtRequestId: requestId,
  };

  try {
    await chrome.tabs.sendMessage(tab.id, payload);
  } catch (_err) {
    try {
      await ensureContentInjected(tab.id, tab.url);
      await chrome.tabs.sendMessage(tab.id, payload);
    } catch (injectErr) {
      const entry = pendingCommandRequests.get(requestId);
      if (entry) {
        pendingCommandRequests.delete(requestId);
        clearTimeout(entry.timer);
      }
      return {
        ok: false,
        error: 'INJECT_FAILED',
        message: injectErr ? injectErr.message : 'Unable to reach page media script.',
      };
    }
  }

  return resultPromise;
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || typeof tab.id !== 'number') {
    return;
  }
  try {
    let contentState = null;
    try {
      contentState = await chrome.tabs.sendMessage(
        tab.id,
        { type: 'WT_CONTENT_PING' },
        { frameId: 0 }
      );
    } catch (_pingErr) {
      // The content script is not installed in this tab yet.
    }

    const currentBuild = chrome.runtime.getManifest().version;
    if (!contentState || contentState.build !== currentBuild) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        files: ['content.js'],
      });
    }

    await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_DRAWER' }, { frameId: 0 });
  } catch (_err) {
    if (isInjectableHttpUrl(tab.url)) {
      try {
        await ensureContentInjected(tab.id, tab.url);
        await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_DRAWER' }, { frameId: 0 });
      } catch (injectErr) {
        console.warn('[WatchTogether] Failed to toggle drawer on tab:', injectErr);
      }
    }
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo && typeof changeInfo.url === 'string' && isInjectableHttpUrl(changeInfo.url)) {
    const title = (tab && typeof tab.title === 'string' ? tab.title : '') || '';
    chrome.tabs
      .sendMessage(
        tabId,
        {
          type: 'TAB_URL_CHANGED',
          url: changeInfo.url,
          title,
        },
        { frameId: 0 }
      )
      .catch(() => {});

    chrome.runtime
      .sendMessage({
        type: 'TAB_URL_CHANGED',
        tabId,
        url: changeInfo.url,
        title,
      })
      .catch(() => {});

    chrome.runtime
      .sendMessage({
        target: 'peer-engine',
        type: 'PEER_LOCAL_URL_CHANGE',
        tabId,
        url: changeInfo.url,
        title,
      })
      .catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  const notifId = `wt-incoming-call-${closedTabId}`;
  if (incomingCallNotifications.has(notifId)) {
    incomingCallNotifications.delete(notifId);
    chrome.notifications?.clear(notifId).catch(() => {});
  }
  stopOffscreenRingtone().catch(() => {});
  try {
    const data = await chrome.storage.session.get(SESSION_KEYS);
    if (typeof data.sessionTabId === 'number' && data.sessionTabId === closedTabId) {
      if (await hasOffscreenDocument()) {
        await chrome.runtime
          .sendMessage({ target: 'peer-engine', type: 'PEER_CMD', cmd: 'LEAVE_ROOM' })
          .catch(() => {});
      }
      await chrome.storage.session.remove(SESSION_KEYS);
    }
  } catch (_err) {
    // Ignore session cleanup errors.
  }
});

function getNotificationIdForTab(tabId) {
  return typeof tabId === 'number' ? `wt-incoming-call-${tabId}` : 'wt-incoming-call-global';
}

function showIncomingCallNotification(callerName, sender) {
  if (!chrome.notifications?.create) {
    return;
  }
  const tabId = sender?.tab?.id ?? null;
  const windowId = sender?.tab?.windowId ?? null;
  const notifId = getNotificationIdForTab(tabId);
  const safeCaller = String(callerName || 'Peer').trim().slice(0, 64) || 'Peer';
  incomingCallNotifications.set(notifId, { tabId, windowId });

  chrome.notifications.create(notifId, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('assets/icons/icon-128.png'),
    title: 'WatchTogether Live — Incoming Call',
    message: `${safeCaller} is calling you`,
    buttons: [{ title: 'Answer' }, { title: 'Decline' }],
    requireInteraction: true,
    priority: 2,
  });
}

function clearIncomingCallNotification(sender) {
  if (!chrome.notifications?.clear) {
    return;
  }
  const tabId = sender?.tab?.id ?? null;
  const notifId = getNotificationIdForTab(tabId);
  incomingCallNotifications.delete(notifId);
  chrome.notifications.clear(notifId).catch(() => {});
}

async function focusCallTabAndOpenDrawer(meta) {
  if (!meta || typeof meta.tabId !== 'number') {
    return;
  }
  try {
    if (typeof meta.windowId === 'number') {
      await chrome.windows.update(meta.windowId, { focused: true });
    }
    await chrome.tabs.update(meta.tabId, { active: true });
    await chrome.tabs.sendMessage(meta.tabId, { type: 'OPEN_DRAWER' }, { frameId: 0 }).catch(() => {});
  } catch (_err) {
    // Ignore if the tab was closed.
  }
}

if (chrome.notifications) {
  chrome.notifications.onClicked.addListener(async (notifId) => {
    const meta = incomingCallNotifications.get(notifId);
    incomingCallNotifications.delete(notifId);
    chrome.notifications.clear(notifId).catch(() => {});
    await focusCallTabAndOpenDrawer(meta);
  });

  chrome.notifications.onButtonClicked.addListener(async (notifId, buttonIndex) => {
    const meta = incomingCallNotifications.get(notifId);
    incomingCallNotifications.delete(notifId);
    chrome.notifications.clear(notifId).catch(() => {});
    stopOffscreenRingtone().catch(() => {});

    if (buttonIndex === 0) {
      await focusCallTabAndOpenDrawer(meta);
      if (meta && typeof meta.tabId === 'number') {
        chrome.tabs
          .sendMessage(meta.tabId, { type: 'WT_ANSWER_INCOMING_CALL' }, { frameId: 0 })
          .catch(() => {});
      }
      chrome.runtime
        .sendMessage({ type: 'WT_ANSWER_INCOMING_CALL', tabId: meta?.tabId ?? null })
        .catch(() => {});
    } else if (buttonIndex === 1) {
      if (meta && typeof meta.tabId === 'number') {
        chrome.tabs
          .sendMessage(meta.tabId, { type: 'WT_DECLINE_INCOMING_CALL' }, { frameId: 0 })
          .catch(() => {});
      }
      chrome.runtime
        .sendMessage({ type: 'WT_DECLINE_INCOMING_CALL', tabId: meta?.tabId ?? null })
        .catch(() => {});
    }
  });

  chrome.notifications.onClosed.addListener((notifId) => {
    incomingCallNotifications.delete(notifId);
  });
}

async function hasOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
    });
    return contexts.length > 0;
  }
  if (chrome.offscreen?.hasDocument) {
    return chrome.offscreen.hasDocument();
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) {
    return;
  }
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }
  creatingOffscreenPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK', 'WEB_RTC'],
        justification: 'Keep PeerJS watch-party room, P2P WebRTC calls, and live tab audio translation running across page navigations.',
      });
    } catch (_reasonErr) {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
        justification: 'Capture active tab audio for live translation and maintain persistent media playback.',
      });
    }
  })();
  try {
    await creatingOffscreenPromise;
  } finally {
    creatingOffscreenPromise = null;
  }
}

async function startTranslation(message, sender) {
  if (!chrome.tabCapture?.getMediaStreamId || !chrome.offscreen) {
    throw new Error('This Chrome version does not support tab audio capture.');
  }
  let tab = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab : null;
  if (!tab) {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = tabs[0] || null;
  }
  if (!tab || typeof tab.id !== 'number' || !/^https?:/.test(tab.url || '')) {
    throw new Error('Open a video page in the active tab before starting translation.');
  }
  const stored = await chrome.storage.local.get(SARVAM_KEY);
  const apiKey = String(stored[SARVAM_KEY] || message.config?.apiKey || '').trim();
  if (!apiKey) throw new Error('Enter a Sarvam API key before starting translation.');

  await ensureOffscreenDocument();
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch (error) {
    const raw = String((error && error.message) || error || '').toLowerCase();
    if (
      raw.includes('invoke') ||
      raw.includes('invoked') ||
      raw.includes('active tab') ||
      raw.includes('activetab') ||
      raw.includes('user gesture') ||
      raw.includes('cannot access')
    ) {
      throw new Error(
        "Click the extension icon in Chrome's toolbar once on this video tab, then toggle Live Translate ON again."
      );
    }
    throw error;
  }
  const config = {
    streamId,
    apiKey,
    sourceLang: message.config?.sourceLang || 'te-IN',
    targetLang: message.config?.targetLang || 'tl',
  };
  const result = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_START', config });
  if (!result?.ok) throw new Error(result?.error || 'Offscreen audio capture could not start.');
  activeTranslationTabId = tab.id;
  return { ok: true };
}

async function playOffscreenMessageNotify() {
  if (!chrome.offscreen) {
    return { ok: false };
  }
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_PLAY_NOTIFY' });
    return res || { ok: true };
  } catch (_err) {
    return { ok: false };
  }
}

async function cleanupOffscreenIfIdle() {
  if (!(await hasOffscreenDocument())) {
    return;
  }
  try {
    const status = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_GET_STATUS' });
    if (!status?.translationActive && !status?.ringtoneActive && !status?.roomActive) {
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  } catch (_err) {
    // Offscreen page may already be closed.
  }
}

async function startOffscreenRingtone() {
  if (!chrome.offscreen) {
    return { ok: false };
  }
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_RING_START' });
    return res || { ok: true };
  } catch (_err) {
    return { ok: false };
  }
}

async function stopOffscreenRingtone() {
  if (!(await hasOffscreenDocument())) {
    return { ok: true };
  }
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_RING_STOP' });
  } catch (_err) {
    // Offscreen page may already have closed.
  }
  if (!res?.translationActive && !res?.roomActive) {
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  return { ok: true };
}

async function stopTranslation() {
  activeTranslationTabId = null;
  if (await hasOffscreenDocument()) {
    let res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_STOP' });
    } catch (_error) {
      // The offscreen page may already have been closed.
    }
    if (!res?.ringtoneActive && !res?.roomActive) {
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  }
  return { ok: true };
}

async function updateTranslationConfig(config = {}) {
  if (!chrome.offscreen?.hasDocument || !(await chrome.offscreen.hasDocument())) {
    return { ok: false, error: 'Translation is not running.' };
  }
  const result = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_CONFIG', config });
  return result || { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'PING_BACKGROUND') {
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'INCOMING_CALL_NOTIFY') {
    const effectiveSender =
      typeof message.tabId === 'number' ? { tab: { id: message.tabId, windowId: sender?.tab?.windowId ?? null } } : sender;
    if (message.showSystemNotification !== false) {
      showIncomingCallNotification(message.callerName, effectiveSender);
    }
    if (message.playRingtone !== false) {
      startOffscreenRingtone()
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'INCOMING_CALL_CLEAR') {
    const effectiveSender =
      typeof message.tabId === 'number' ? { tab: { id: message.tabId } } : sender;
    clearIncomingCallNotification(effectiveSender);
    if (message.notificationOnly) {
      sendResponse({ ok: true });
      return false;
    }
    stopOffscreenRingtone()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'PLAY_MESSAGE_SOUND') {
    playOffscreenMessageNotify()
      .then((res) => sendResponse(res))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'OFFSCREEN_NOTIFY_DONE') {
    cleanupOffscreenIfIdle().catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'WT_FRAME_MEDIA_DETECTED') {
    const tabId = sender?.tab?.id;
    if (typeof tabId !== 'number' || sender.frameId === 0) {
      sendResponse({ ok: false });
      return false;
    }

    const notifyTopFrame = () =>
      chrome.tabs.sendMessage(
        tabId,
        { type: 'WT_FRAME_MEDIA_DETECTED' },
        { frameId: 0 }
      );

    notifyTopFrame()
      .then(() => sendResponse({ ok: true }))
      .catch(async () => {
        try {
          await chrome.scripting.executeScript({
            target: { tabId, frameIds: [0] },
            files: ['content.js'],
          });
          await notifyTopFrame();
          sendResponse({ ok: true });
        } catch (_err) {
          sendResponse({ ok: false });
        }
      });
    return true;
  }

  if (message.type === 'GET_CURRENT_TAB_INFO') {
    sendResponse({
      ok: true,
      tabId: sender?.tab?.id ?? null,
      url: sender?.tab?.url || '',
      title: sender?.tab?.title || '',
    });
    return false;
  }

  if (message.type === 'GET_SESSION_STATE') {
    chrome.storage.session
      .get(SESSION_KEYS)
      .then((stored) => {
        sendResponse({
          ok: true,
          tabId: sender?.tab?.id ?? null,
          roomId: stored.roomId || null,
          role: stored.role || null,
          drawerOpen: Boolean(stored.drawerOpen),
          sessionTabId: typeof stored.sessionTabId === 'number' ? stored.sessionTabId : null,
          lastSharedUrl: typeof stored.lastSharedUrl === 'string' ? stored.lastSharedUrl : '',
          callActive: Boolean(stored.callActive),
          callMicMuted: Boolean(stored.callMicMuted),
          callCamOff: Boolean(stored.callCamOff),
        });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error?.message || 'Failed to read session storage.' });
      });
    return true;
  }

  if (message.type === 'SET_SESSION_STATE') {
    const patch = {};
    if ('roomId' in message) patch.roomId = message.roomId || null;
    if ('role' in message) patch.role = message.role || null;
    if ('drawerOpen' in message) patch.drawerOpen = Boolean(message.drawerOpen);
    if ('lastSharedUrl' in message) patch.lastSharedUrl = typeof message.lastSharedUrl === 'string' ? message.lastSharedUrl : '';
    if ('callActive' in message) patch.callActive = Boolean(message.callActive);
    if ('callMicMuted' in message) patch.callMicMuted = Boolean(message.callMicMuted);
    if ('callCamOff' in message) patch.callCamOff = Boolean(message.callCamOff);
    if ('sessionTabId' in message) {
      patch.sessionTabId = typeof message.sessionTabId === 'number' ? message.sessionTabId : null;
    } else if (sender?.tab && typeof sender.tab.id === 'number') {
      patch.sessionTabId = sender.tab.id;
    }

    chrome.storage.session
      .set(patch)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Failed to save session state.' }));
    return true;
  }

  if (message.type === 'CLEAR_SESSION_ROOM') {
    chrome.storage.session
      .remove(['roomId', 'role', 'lastSharedUrl', 'callActive', 'callMicMuted', 'callCamOff'])
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || 'Failed to clear room session.' }));
    return true;
  }

  if (message.type === 'HIDE_DRAWER' || message.type === 'WT_CLOSE_DRAWER' || message.type === 'OPEN_DRAWER' || message.type === 'TOGGLE_DRAWER') {
    const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    if (tabId !== null) {
      chrome.tabs.sendMessage(tabId, { type: message.type }, { frameId: 0 }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  // Relay child-iframe & top-frame media events to owning top frame and persistent peer-engine.
  if (message.type === 'VIDEO_EVENT') {
    if (sender && sender.tab && typeof sender.tab.id === 'number') {
      if (sender.frameId !== 0) {
        chrome.tabs
          .sendMessage(
            sender.tab.id,
            {
              ...message,
              type: 'CHILD_FRAME_VIDEO_EVENT',
              tabId: sender.tab.id,
              frameId: sender.frameId,
            },
            { frameId: 0 }
          )
          .catch(() => {});
      }
      chrome.runtime
        .sendMessage({
          target: 'peer-engine',
          type: 'PEER_LOCAL_VIDEO_EVENT',
          event: message,
          tabId: sender.tab.id,
        })
        .catch(() => {});
    }
    return false;
  }

  if (message.type === 'VIDEO_URL_CHANGED' && sender?.tab && typeof sender.tab.id === 'number') {
    chrome.runtime
      .sendMessage({
        target: 'peer-engine',
        type: 'PEER_LOCAL_URL_CHANGE',
        tabId: sender.tab.id,
        url: message.url,
        title: message.title,
      })
      .catch(() => {});
    return false;
  }

  if (message.type === 'PEER_CMD') {
    (async () => {
      const senderTabId = typeof sender?.tab?.id === 'number' ? sender.tab.id : message.tabId ?? null;
      await ensureOffscreenDocument();
      const response = await chrome.runtime.sendMessage({
        ...message,
        target: 'peer-engine',
        tabId: senderTabId,
      });
      sendResponse(response || { ok: true });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || 'Peer engine command failed.' });
    });
    return true;
  }

  if (message.type === 'PEER_BG_CONFIG') {
    (async () => {
      const [localData, sessionData] = await Promise.all([
        chrome.storage.local.get(['wt_display_name', 'wt_turn_credentials', 'wt_auto_sync', 'wt_chat_sound_muted']),
        chrome.storage.session.get(SESSION_KEYS),
      ]);
      sendResponse({
        ok: true,
        local: localData || {},
        session: sessionData || {},
      });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || 'Failed to read background config.' });
    });
    return true;
  }

  if (message.type === 'PEER_BG_NAVIGATE_TAB' && typeof message.tabId === 'number' && isInjectableHttpUrl(message.url)) {
    chrome.tabs
      .update(message.tabId, { url: message.url })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Tab update failed.' }));
    return true;
  }

  if (message.type === 'PEER_BG_SEND_TO_TAB' && typeof message.tabId === 'number' && message.payload) {
    chrome.tabs
      .sendMessage(message.tabId, message.payload, { frameId: 0 })
      .then((res) => sendResponse(res || { ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'PEER_BG_CLEANUP_OFFSCREEN') {
    cleanupOffscreenIfIdle().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'WT_FRAME_STATE_RESULT' && message.wtRequestId) {
    const entry = pendingStateQueries.get(message.wtRequestId);
    if (entry) {
      entry.candidates.push({
        ...(message.state || {}),
        isTopFrame: sender?.frameId === 0,
      });
      if (message.state && message.state.hasVideo && !entry.graceTimer) {
        entry.graceTimer = setTimeout(() => {
          finalizeStateQuery(message.wtRequestId);
        }, STATE_MULTI_FRAME_GRACE_MS);
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'WT_COMMAND_RESULT' && message.wtRequestId) {
    const entry = pendingCommandRequests.get(message.wtRequestId);
    if (entry) {
      const res = message.result || { ok: false, error: 'NO_VIDEO' };
      if (res.ok) {
        entry.succeeded = true;
        finalizeCommandRequest(message.wtRequestId);
      } else {
        const currentPriority = getCommandErrorPriority(entry.bestError?.error);
        const nextPriority = getCommandErrorPriority(res.error);
        if (nextPriority > currentPriority) {
          entry.bestError = res;
        }
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'TAB_GET_VIDEO_STATE') {
    queryTabVideoState(message.tabId, sender)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          ok: false,
          error: 'STATE_QUERY_FAILED',
          message: error ? error.message : 'Failed to inspect tab media state.',
        });
      });
    return true;
  }

  if (message.type === 'TAB_REMOTE_VIDEO_COMMAND') {
    sendTabRemoteVideoCommand(message.tabId, message.command || message, sender)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          ok: false,
          error: 'PLAYBACK_ERROR',
          message: error ? error.message : 'Failed to relay remote media command.',
        });
      });
    return true;
  }

  if (message.type === 'TRANSLATION_CAPTION' && typeof activeTranslationTabId === 'number') {
    const captionText = typeof message.text === 'string' ? message.text.trim() : '';
    if (captionText) {
      chrome.tabs
        .sendMessage(
          activeTranslationTabId,
          { type: 'RENDER_CAPTION', text: captionText, original: message.original },
          { frameId: 0 }
        )
        .catch(() => {});
      chrome.runtime
        .sendMessage({
          target: 'peer-engine',
          type: 'PEER_CMD',
          cmd: 'SEND_CAPTION',
          text: captionText,
          original: message.original,
        })
        .catch(() => {});
    }
    return false;
  }

  if (message.type === 'START_TRANSLATION') {
    startTranslation(message, sender)
      .then(sendResponse)
      .catch((error) => {
        console.error('[WatchTogether] Failed to start translation:', error);
        sendResponse({ ok: false, error: error.message || 'Failed to start live translation.' });
      });
    return true;
  }

  if (message.type === 'STOP_TRANSLATION') {
    stopTranslation()
      .then(sendResponse)
      .catch((error) => {
        sendResponse({ ok: false, error: error.message || 'Failed to stop live translation.' });
      });
    return true;
  }

  if (message.type === 'UPDATE_TRANSLATION_CONFIG') {
    updateTranslationConfig(message.config)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({ ok: false, error: error.message || 'Failed to update translation settings.' });
      });
    return true;
  }

  return false;
});
