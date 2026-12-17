# AGENTS.md — WatchTogether Live

## Project Overview
- **Project**: WatchTogether Live — a Chrome Extension (Manifest V3) for synchronized video watching, peer-to-peer room chat, and live translated/transcribed captions.
- **Tech Stack**: Vanilla HTML, CSS, and JavaScript (no build step, no bundler, no frameworks).
- **Target Browser**: Google Chrome (Manifest V3).

## File Architecture
All project files live at the root of the extension directory:
- `manifest.json` — Extension manifest (MV3) declaring permissions, side panel, service worker, and content scripts.
- `background.js` — MV3 service worker handling extension icon clicks (`sidePanel`), message routing, and offscreen/tabCapture orchestration in later phases.
- `content.js` — Content script injected into web pages (YouTube / HTML5 video players) to detect `<video>`, sync playback (`play`, `pause`, `seeked`), prevent feedback loops, and render `#wt-live-captions`.
- `sidepanel.html` — Side panel UI markup.
- `sidepanel.js` — Side panel controller managing PeerJS DataChannel rooms, connection status, chat, and message relaying to/from the active tab.
- `styles.css` — Dark-themed stylesheet for the side panel UI.
- `peerjs.min.js` — Locally bundled PeerJS library.
- `permissions.html` / `permissions.js` — *(Future phase)* Dedicated extension page for requesting microphone/media permissions if needed.
- `offscreen.html` / `offscreen.js` — *(Future phase)* MV3 Offscreen Document for `tabCapture` audio capture and WebAudio/WebSocket streaming.
- `pcm-processor.js` — *(Future phase)* `AudioWorkletProcessor` for streaming PCM audio frames.

## Mandatory Engineering Rules
1. **No Build Step**: Keep everything vanilla HTML/CSS/JS loadable directly via Chrome's "Load unpacked" feature. Do not introduce npm build scripts, TypeScript, JSX, or ES module bundlers.
2. **No Hardcoded API Keys**: Never hardcode API keys, secrets, or tokens in any source file. Always prompt the user and store user-provided keys in `chrome.storage.local`.
3. **Local Libraries Only (MV3 CSP)**: Never load remote CDN scripts (e.g., `unpkg.com`, `jsdelivr.net`, `cdnjs`) in HTML or JS. Bundle `peerjs.min.js` locally and reference it via relative paths.
4. **Loop Prevention on Playback Sync**: Remote playback commands applied in `content.js` must engage an `isRemoteAction` lock (350ms minimum) so programmatic `play()` / `pause()` / `currentTime` updates do not re-broadcast back to peers.
5. **MV3 Compatibility**:
   - `background.js` is an ephemeral service worker—do not rely on long-lived in-memory state or DOM APIs inside it.
   - Keep `sidepanel.html` inline-script free (MV3 blocks inline `<script>` tags and inline event handlers like `onclick`).
   - Guard all Chrome extension API calls cleanly and handle disconnected tabs or missing `<video>` elements gracefully.
