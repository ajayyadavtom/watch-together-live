# AGENTS.md — WatchTogether Live

## Project Overview
- **Project**: WatchTogether Live — a Chrome Extension (Manifest V3) for synchronized video watching, peer-to-peer room chat, and live translated/transcribed captions.
- **Tech Stack**: Vanilla HTML, CSS, and JavaScript (no build step, no bundler, no frameworks).
- **Target Browser**: Google Chrome (Manifest V3).

## Exact File Structure
All project files live at the root of the extension directory:

### Phase 1 (Implemented)
- `AGENTS.md` — Project architecture, permissions, message contracts, and engineering rules.
- `manifest.json` — MV3 extension manifest declaring permissions, side panel, service worker, and content scripts.
- `background.js` — MV3 service worker configuring action-click side panel opening (`sidePanel.setPanelBehavior`) and handling background runtime messages.
- `content.js` — Content script injected on web pages (`http://*/*`, `https://*/*`) to detect the primary `<video>` element (YouTube / HTML5), synchronize `play`/`pause`/`seeked` events with a `350ms` `isRemoteAction` lock, and inject `#wt-live-captions`.
- `sidepanel.html` — Side panel UI markup (CSP-compliant, no inline scripts/handlers).
- `sidepanel.js` — Side panel controller managing PeerJS DataChannel rooms (Host/Guest), connection status badge, live chat, `chrome.storage.local` persistence, and tab/content-script messaging.
- `styles.css` — Dark-themed stylesheet for the side panel UI.
- `peerjs.min.js` — Locally bundled PeerJS library (`1.5.5`, UMD build exposing `window.Peer`).

### Future Phases (Planned)
- `permissions.html` / `permissions.js` — Dedicated extension page for requesting media/microphone permissions if needed.
- `offscreen.html` / `offscreen.js` — MV3 Offscreen Document for `tabCapture` audio capture and WebAudio/WebSocket streaming.
- `pcm-processor.js` — `AudioWorkletProcessor` for streaming PCM audio frames.

## Manifest V3 Configuration & Permissions
Declared in `manifest.json`:
- `"manifest_version": 3`
- `"permissions"`:
  - `"sidePanel"` — Opens `sidepanel.html` via the browser toolbar action (`background.js`).
  - `"activeTab"` — Grants temporary access to the active tab when the user invokes the extension.
  - `"tabCapture"` — Reserved for capturing tab audio in future live-caption phases.
  - `"offscreen"` — Reserved for spawning `offscreen.html` audio processing in future phases.
  - `"storage"` — Stores user preferences and user-provided API keys in `chrome.storage.local`.
  - `"scripting"` — Allows `sidepanel.js` to inject `content.js` into pre-existing tabs via `chrome.scripting.executeScript`.
- `"side_panel"`: `{ "default_path": "sidepanel.html" }`
- `"background"`: `{ "service_worker": "background.js" }`
- `"content_scripts"`: `[{ "matches": ["http://*/*", "https://*/*"], "js": ["content.js"], "run_at": "document_idle" }]`

## Message Types (`background.js`, `content.js`, `sidepanel.js`)

### Extension Runtime & Tab Messages (`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage`)
1. `PING_BACKGROUND` (**Caller → `background.js`**)
   - Purpose: Service worker health check; `background.js` responds `{ ok: true }`.
   - Note: `background.js` keeps an `onMessage` listener active so messages sent from `content.js` do not emit `Receiving end does not exist` errors when `sidepanel.html` is closed.
2. `VIDEO_EVENT` (**`content.js` → `sidepanel.js`** via `chrome.runtime.sendMessage`)
   - Fired on local `<video>` `play`, `pause`, or `seeked` events whenever `isRemoteAction === false`.
   - Payload: `{ type: 'VIDEO_EVENT', action: 'play' | 'pause' | 'seek', currentTime, duration, paused, playbackRate, url, title, timestamp }`.
   - `sidepanel.js` verifies `sender.tab` is active / matches `activeTabId` before broadcasting over PeerJS.
3. `GET_VIDEO_STATE` (**`sidepanel.js` → `content.js`** via `chrome.tabs.sendMessage`)
   - Purpose: Detects whether the active tab has a `<video>` element and retrieves current playback state.
   - Response: `{ ok: true, hasVideo, currentTime?, duration?, paused?, playbackRate?, url, title }`.
4. `REMOTE_VIDEO_COMMAND` (**`sidepanel.js` → `content.js`** via `chrome.tabs.sendMessage`)
   - Purpose: Applies a peer's playback action (`play`, `pause`, `seek`, or `sync`) to the active `<video>` while engaging the `350ms` `isRemoteAction` lock.
   - Payload: `{ type: 'REMOTE_VIDEO_COMMAND', action: 'play' | 'pause' | 'seek' | 'sync', currentTime, paused }`.
   - Response: `{ ok: true }` or `{ ok: false, error: 'NO_VIDEO' | 'AUTOPLAY_BLOCKED' | 'PLAYBACK_ERROR', message }`.
5. `SET_CAPTION` (**`sidepanel.js` → `content.js`** via `chrome.tabs.sendMessage`)
   - Purpose: Updates `#wt-live-captions` text/speaker and reveals the subtitle overlay (`{ type: 'SET_CAPTION', text, speaker }`). Responds `{ ok: true }`.
6. `CLEAR_CAPTION` (**`sidepanel.js` → `content.js`** via `chrome.tabs.sendMessage`)
   - Purpose: Clears and hides `#wt-live-captions`. Responds `{ ok: true }`.

### PeerJS DataChannel Messages (`sidepanel.js` ↔ Peer `sidepanel.js`)
- `HELLO`: `{ type: 'HELLO', name }` — Guest announces display name to Host on channel open.
- `WELCOME`: `{ type: 'WELCOME', hostName, peers, videoState }` — Host sends initial room roster and tab playback state to a newly joined Guest.
- `PEER_LIST`: `{ type: 'PEER_LIST', peers }` — Host broadcasts updated participant names.
- `SYSTEM`: `{ type: 'SYSTEM', text }` — Room join/leave system notifications.
- `CHAT`: `{ type: 'CHAT', author, text, timestamp }` — Live room text chat messages (Host relays to other connected Guests).
- `VIDEO_EVENT` / `SYNC_STATE`: `{ type: 'VIDEO_EVENT' | 'SYNC_STATE', action, currentTime, paused, senderName, timestamp }` — Peer playback synchronization payloads forwarded to `content.js` via `REMOTE_VIDEO_COMMAND`.

## Mandatory Engineering Rules
1. **Vanilla JS / No Build Step**: Keep everything vanilla HTML, CSS, and JavaScript loadable directly via Chrome's "Load unpacked" feature. Do not introduce npm build scripts, TypeScript, JSX, or bundlers/frameworks.
2. **No Hardcoded API Keys**: Never hardcode API keys, secrets, or tokens in any source file. Always prompt the user and store user-provided keys and settings (e.g., `wt_display_name`) in `chrome.storage.local`.
3. **Local Libraries Only (MV3 CSP)**: Never load remote CDN scripts (e.g., `unpkg.com`, `jsdelivr.net`, `cdnjs`) in HTML or JS. Bundle third-party libraries like `peerjs.min.js` locally and reference them via relative paths.
4. **Loop Prevention on Playback Sync**: Remote playback commands applied in `content.js` must engage an `isRemoteAction` lock (`350ms` minimum) so programmatic `play()`, `pause()`, and `currentTime` updates do not re-broadcast back to peers.
5. **MV3 Compatibility**:
   - `background.js` is an ephemeral service worker—do not rely on long-lived in-memory state or DOM APIs inside it.
   - Keep `sidepanel.html` free of inline `<script>` tags and inline event handlers (`onclick`, etc.).
   - Guard all Chrome extension API calls cleanly and handle disconnected tabs, autoplay rejections, or missing `<video>` elements gracefully.
