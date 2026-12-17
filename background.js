/** WatchTogether Live MV3 service worker. */
const OFFSCREEN_PATH = 'offscreen.html';
const SARVAM_KEY = 'wt_sarvam_api_key';

function configureSidePanelBehavior() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch((error) => {
      console.error('[WatchTogether] Failed to set sidePanel behavior:', error);
    });
  }
}

chrome.runtime.onInstalled.addListener(configureSidePanelBehavior);
chrome.runtime.onStartup.addListener(configureSidePanelBehavior);
configureSidePanelBehavior();

// Report full-page URL changes to the side panel. YouTube SPA changes are
// reported directly by content.js through the same URL-change message path.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo || (!changeInfo.url && changeInfo.status !== 'complete')) return;
  const url = changeInfo.url || (tab && tab.url);
  if (!url) return;
  chrome.runtime.sendMessage({
    type: 'TAB_URL_CHANGED',
    tabId,
    url,
    title: tab && tab.title ? tab.title : '',
  }).catch(() => {
    // The side panel may not be open.
  });
});
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || typeof tab.id !== 'number') {
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_DRAWER' });
  } catch (_err) {
    if (/^https?:\/\//i.test(tab.url || '') && chrome.scripting?.executeScript) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js'],
        });
        await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_DRAWER' });
      } catch (injectErr) {
        console.warn('[WatchTogether] Failed to toggle drawer on tab:', injectErr);
      }
    }
  }
});

async function ensureOffscreenDocument() {
  if (chrome.offscreen.hasDocument && await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA'],
    justification: 'Capture the active tab audio for live speech translation and play it through to preserve movie audio.',
  });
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
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  const config = {
    streamId,
    apiKey,
    sourceLang: message.config?.sourceLang || 'te-IN',
    targetLang: message.config?.targetLang || 'tl',
  };
  const result = await chrome.runtime.sendMessage({ type: 'OFFSCREEN_START', config });
  if (!result?.ok) throw new Error(result?.error || 'Offscreen audio capture could not start.');
  return { ok: true };
}

async function stopTranslation() {
  if (chrome.offscreen?.hasDocument && await chrome.offscreen.hasDocument()) {
    try {
      await chrome.runtime.sendMessage({ type: 'OFFSCREEN_STOP' });
    } catch (_error) {
      // The offscreen page may already have been closed.
    }
    await chrome.offscreen.closeDocument();
  }
  return { ok: true };
}

async function updateTranslationConfig(config = {}) {
  if (!chrome.offscreen?.hasDocument || !await chrome.offscreen.hasDocument()) {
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
  if (message.type === 'HIDE_DRAWER' || message.type === 'OPEN_DRAWER') {
    const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    if (tabId !== null) {
      chrome.tabs.sendMessage(tabId, { type: message.type }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'START_TRANSLATION') {
    startTranslation(message, sender).then(sendResponse).catch((error) => {
      console.error('[WatchTogether] Failed to start translation:', error);
      sendResponse({ ok: false, error: error.message || 'Failed to start live translation.' });
    });
    return true;
  }
  if (message.type === 'STOP_TRANSLATION') {
    stopTranslation().then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: error.message || 'Failed to stop live translation.' });
    });
    return true;
  }
  if (message.type === 'UPDATE_TRANSLATION_CONFIG') {
    updateTranslationConfig(message.config).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: error.message || 'Failed to update translation settings.' });
    });
    return true;
  }
  return false;
});
