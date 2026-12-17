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
