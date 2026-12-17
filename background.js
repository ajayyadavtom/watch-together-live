/**
 * WatchTogether Live — MV3 Service Worker
 * Configures action-click side panel behavior, coordinates the offscreen
 * audio-capture document, and brokers tabCapture streamIds for the
 * Live Translate (Sarvam) pipeline.
 */

const OFFSCREEN_PATH = 'offscreen.html';

function configureSidePanelBehavior() {
  if (!chrome.sidePanel || !chrome.sidePanel.setPanelBehavior) {
    return;
  }

  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => {
      console.error('[WatchTogether] Failed to set sidePanel behavior:', error);
    });
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
});

// Ensure panel behavior is configured whenever the service worker spins up.
configureSidePanelBehavior();

/* ── Live Translate: offscreen document + tabCapture orchestration ────── */

async function hasOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
    });
    return Array.isArray(contexts) && contexts.length > 0;
  }

  // Fallback for older Chrome builds.
  if (self.clients && self.clients.matchAll) {
    const clients = await self.clients.matchAll({ includeUncontrolled: true });
    return clients.some((client) => client.url && client.url.endsWith(OFFSCREEN_PATH));
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['AUDIO_CAPTURE'],
    justification:
      'Capture tab audio and stream 16kHz PCM to Sarvam for live translated captions.',
  });

  // Give the fresh document a moment to register its message listener.
  await new Promise((resolve) => setTimeout(resolve, 150));
}

function getTabCaptureStreamId(targetTabId) {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message || 'tabCapture failed.'));
        } else if (!streamId) {
          reject(new Error('No capture stream id was returned for this tab.'));
        } else {
          resolve(streamId);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function sendMessageToOffscreen(payload) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(payload, (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
        } else {
          resolve(response);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

async function handleLiveTranslateStart(message) {
  await ensureOffscreenDocument();
  const streamId = await getTabCaptureStreamId(message.tabId);
  return sendMessageToOffscreen({
    type: 'START_CAPTURE',
    streamId,
    language: message.language,
    subtitle: message.subtitle,
    apiKey: message.apiKey,
  });
}

async function handleLiveTranslateStop() {
  try {
    if (await hasOffscreenDocument()) {
      await sendMessageToOffscreen({ type: 'STOP_CAPTURE' });
      await chrome.offscreen.closeDocument();
    }
  } catch (err) {
    console.warn('[WatchTogether] Live translate stop issue:', err);
  }
  return { ok: true };
}

async function handleLiveTranslateConfig(message) {
  if (!(await hasOffscreenDocument())) {
    return { ok: false, error: 'NOT_CAPTURING' };
  }
  return sendMessageToOffscreen({
    type: 'LIVE_TRANSLATE_CONFIG',
    language: message.language,
    subtitle: message.subtitle,
  });
}

/* ── Message routing ──────────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'PING_BACKGROUND') {
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'LIVE_TRANSLATE_START') {
    handleLiveTranslateStart(message)
      .then(sendResponse)
      .catch((err) => {
        sendResponse({
          ok: false,
          error: 'LIVE_TRANSLATE_START_FAILED',
          message: err && err.message ? err.message : 'Failed to start live translate.',
        });
      });
    return true;
  }

  if (message.type === 'LIVE_TRANSLATE_STOP') {
    handleLiveTranslateStop()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'LIVE_TRANSLATE_CONFIG') {
    handleLiveTranslateConfig(message)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
