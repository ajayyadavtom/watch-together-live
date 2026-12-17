/**
 * WatchTogether Live — MV3 Service Worker
 * Configures action-click side panel behavior and handles background coordination.
 */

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

// Notify the side panel when a tab's document URL changes. This also covers
// full-page navigation; content.js reports YouTube's in-page SPA navigation.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo || (!changeInfo.url && changeInfo.status !== 'complete')) {
    return;
  }
  const url = changeInfo.url || (tab && tab.url);
  if (!url) return;
  try {
    chrome.runtime.sendMessage({
      type: 'TAB_URL_CHANGED',
      tabId,
      url,
      title: tab && tab.title ? tab.title : '',
    }).catch(() => {
      // The side panel may not be open.
    });
  } catch (_err) {
    // Ignore extension shutdown while notifying the side panel.
  }
});

// Ensure panel behavior is configured whenever the service worker spins up.
configureSidePanelBehavior();

// Keep a lightweight listener so content.js messages do not trigger unhandled
// "Receiving end does not exist" warnings when the side panel is closed.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === 'PING_BACKGROUND') {
    sendResponse({ ok: true });
  }
  return false;
});
