# AGENTS.md — WatchTogether Live

## Project Overview
- **Project**: WatchTogether Live — a Chrome Extension (Manifest V3) for universal synchronized video/audio watching across websites, embedded iframes, Netflix, and music players, with peer-to-peer room chat, WebRTC voice/video calls, emoji reactions, and live translated captions.
- **Tech Stack**: Vanilla HTML, CSS, and JavaScript (no build step, no bundler, no frameworks).
- **Target Browser**: Google Chrome (Manifest V3).

## Exact File Structure
All project files live at the root of the extension directory:

- `AGENTS.md` — Project architecture, permissions, message contracts, and engineering rules.
- `README.md` — End-user setup guide and Chrome "Load unpacked" installation instructions.
- `watch-together-live-extension.zip` — Packaged archive containing the Chrome extension runtime files for direct download.
- `manifest.json` — MV3 extension manifest declaring permissions, universal `all_frames` injection, Netflix `MAIN` world bridge, service worker, and `<all_urls>` `web_accessible_resources`.
- `background.js` — MV3 service worker configuring action-click drawer toggling (and on-demand injection fallback), `chrome.storage.session` access levels, `chrome.tabs.onUpdated` SPA URL tracking, child-iframe `VIDEO_EVENT` relay, multi-frame media state/command orchestration, offscreen PeerJS/live-translation lifecycle (`ensureOffscreenDocument`), and routing `PEER_CMD` / `PEER_BG_*` messages between `sidepanel.js` and `peer-engine.js`.
- `content.js` — Content script injected across `<all_urls>` (`all_frames: true`, `match_origin_as_fallback: true`):
  - **Top frame only (`window === window.top`)**: Mounts `#wt-drawer-host` containing the collapsible right-side drawer (`#wt-drawer-container`, `#wt-drawer-iframe`) and compact Teleparty-style vertical icon rail & unread badge (`#wt-mini-dock`, `#wt-unread-badge`) with vertical drag on the WT monogram, softly fades to `0.28` with a translucent surface when closed (or `0.92` on unread) and hides cleanly whenever the drawer is open, handles `Alt + W` shortcut, re-parents `#wt-drawer-host`, `#wt-emoji-layer`, and `#wt-live-captions` on `fullscreenchange`, tracks SPA URL changes (`popstate`, `hashchange`, `yt-navigate-finish`, `window.navigation`), and restores drawer/room state from `chrome.storage.session`.
  - **All frames (top + child iframes)**: Runs a universal media detector using a `MutationObserver` on `document.documentElement` (plus open Shadow DOMs) for `<video>` and `<audio>` elements, relays `play`/`pause`/`seeked`/`ratechange` with a `>= 350ms` `isRemoteAction` lock and `0.6s` drift tolerance, bridges `https://www.netflix.com/*` commands to `netflix-bridge.js`, and provides the `open.spotify.com` `[data-testid="control-button-playpause"]` fallback.
- `netflix-bridge.js` — Main-world (`"world": "MAIN"`) script injected on `https://www.netflix.com/*` that handles `window.postMessage` sync requests via `window.netflix.appContext.state.playerApp.getAPI().videoPlayer` (`getVideoPlayerBySessionId` → `play()`, `pause()`, `seek(timeSec * 1000)`, `setPlaybackRate(rate)`) without ever mutating `<video>.currentTime` directly.
- `sidepanel.html` — In-page drawer UI markup (CSP-compliant, no inline scripts/handlers).
- `sidepanel.js` — Stateless UI controller for `#wt-drawer-iframe` that hydrates room/call/chat state (`PEER_CMD: GET_SNAPSHOT`) and receives live push updates (`PEER_STATE_SYNC`, `PEER_CHAT_ITEM`, `PEER_CHAT_RESET`, etc.) from `peer-engine.js`, negotiates a localhost `RTCPeerConnection` video preview loopback (`LOOPBACK_REQUEST` / `LOOPBACK_ANSWER` / `LOOPBACK_ICE`), triggers mic/cam permission prompts when in `'prompt'` state before handing call control to `peer-engine.js`, and preserves `chrome.storage.local` settings, typing focus lock, and `Alt + W` toggling.
- `styles.css` — Dark-themed stylesheet for the in-page drawer UI.
- `peerjs.min.js` — Locally bundled PeerJS library (`1.5.5`, UMD build exposing `window.Peer`).
- `permissions.html` / `permissions.js` — Dedicated extension page for requesting microphone/camera permissions.
- `offscreen.html` / `offscreen.js` / `peer-engine.js` — MV3 Offscreen Document (`USER_MEDIA`, `AUDIO_PLAYBACK`, `WEB_RTC`) hosting both `tabCapture` + Sarvam WebSocket live translation (`offscreen.js`) and the persistent PeerJS room, `chatHistory[]`, playback sync, and WebRTC voice/video call engine (`peer-engine.js`) so rooms, calls, and chat never disconnect when tabs switch videos or reload.
- `pcm-processor.js` — `AudioWorkletProcessor` for streaming PCM audio frames.

## Manifest V3 Configuration & Permissions
Declared in `manifest.json`:
- `"manifest_version": 3`
- `"permissions"`:
  - `"activeTab"` — Grants temporary access to the active tab on extension icon click.
  - `"tabs"` — Enables `chrome.tabs.onUpdated` `changeInfo.url` tracking across all SPAs/websites and authoritative top-tab URL/title lookups.
  - `"tabCapture"` — Captures active tab audio for live speech translation (`offscreen.js`).
  - `"offscreen"` — Spawns `offscreen.html` for audio capture and WebSocket streaming.
  - `"storage"` — Stores user preferences and API keys in `chrome.storage.local` and active watch-party session state (`roomId`, `role`, `drawerOpen`, `sessionTabId`) in `chrome.storage.session`.
  - `"scripting"` — Allows fallback injection of `content.js` (and `netflix-bridge.js` on Netflix) into pre-existing tabs.
- `"host_permissions"`: `["https://api.sarvam.ai/*", "wss://api.sarvam.ai/*"]`
- `"background"`: `{ "service_worker": "background.js" }`
- `"content_scripts"`:
  - `[{ "matches": ["<all_urls>"], "js": ["content.js"], "all_frames": true, "match_origin_as_fallback": true, "run_at": "document_idle" }, { "matches": ["https://www.netflix.com/*"], "js": ["netflix-bridge.js"], "world": "MAIN", "run_at": "document_idle" }]`
- `"web_accessible_resources"`: Allows the drawer pages, bundled libraries, permissions pages, ringtone assets, and `assets/gifs/*.gif` on `["<all_urls>"]`.

## Message Types (`background.js`, `content.js`, `netflix-bridge.js`, `sidepanel.js`)

### Extension Runtime & Tab Messages (`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage`)
1. `PING_BACKGROUND` (**Caller → `background.js`**)
   - Service worker health check; responds `{ ok: true }`.
2. `WT_CONTENT_PING` (**`background.js` → top-frame `content.js`**)
   - Reports the content script build so the action handler can replace stale scripts before toggling the drawer.
3. `TOGGLE_DRAWER` / `WT_TOGGLE_DRAWER` / `OPEN_DRAWER` / `WT_CLOSE_DRAWER` / `HIDE_DRAWER` (**`background.js` / `sidepanel.js` → top-frame `content.js`**)
   - Controls collapsible right-side drawer visibility (`#wt-drawer-host`, `#wt-drawer-container`, `#wt-mini-dock`) and persists `drawerOpen` in `chrome.storage.session`.
4. `VIDEO_EVENT` (**`content.js` (top or child iframe) → `sidepanel.js` & `background.js`**)
   - Fired on local `<video>` / `<audio>` `play`, `pause`, `seeked`, or `ratechange` events (or Spotify fallback Play/Pause changes) whenever `isRemoteAction === false`.
   - Payload: `{ type: 'VIDEO_EVENT', eventId, action: 'play' | 'pause' | 'seek' | 'ratechange', currentTime, duration, isLive, paused, playbackRate, url, title, timestamp }`.
   - When `sender.frameId !== 0`, `background.js` relays `CHILD_FRAME_VIDEO_EVENT` (scoped by `sender.tab.id`) to the owning tab's top frame (`frameId: 0`) so `#wt-drawer-iframe` receives embedded player events.
5. `TAB_GET_VIDEO_STATE` / `WT_FRAME_GET_STATE` / `WT_FRAME_STATE_RESULT` (**`sidepanel.js` → `background.js` ↔ all frames `content.js`**)
   - `background.js` broadcasts `WT_FRAME_GET_STATE` across all frames of `tabId`, scores candidate media states (`WT_FRAME_STATE_RESULT`) across top frame, child iframes, Shadow DOM, Netflix bridge, and Spotify fallback, and merges top-level `tab.url` / `tab.title`.
6. `TAB_REMOTE_VIDEO_COMMAND` / `REMOTE_VIDEO_COMMAND` / `WT_COMMAND_RESULT` (**`sidepanel.js` → `background.js` → all frames `content.js`**)
   - Forwards `{ action: 'play' | 'pause' | 'seek' | 'sync' | 'ratechange', currentTime, paused, playbackRate }` to all frames in the active tab under the `isRemoteAction` lock (`>= 350ms`) and `0.6s` drift tolerance.
7. `TAB_URL_CHANGED` / `VIDEO_URL_CHANGED` (**`background.js` / `content.js` → `sidepanel.js`**)
   - Fired on SPA route updates via `chrome.tabs.onUpdated` (`changeInfo.url`), `popstate`, `hashchange`, `yt-navigate-finish`, `window.navigation`, and URL mutation checks.
8. `GET_SESSION_STATE` / `SET_SESSION_STATE` / `CLEAR_SESSION_ROOM` / `GET_CURRENT_TAB_INFO` (**`content.js` / `sidepanel.js` → `background.js`**)
   - Manages `chrome.storage.session` keys (`roomId`, `role`, `drawerOpen`, `sessionTabId`, `lastSharedUrl`) and resolves the host `tabId` for embedded drawers.
9. `SET_CAPTION` / `RENDER_CAPTION` / `CLEAR_CAPTION` / `EMOJI_REACTION` (**`sidepanel.js` → top-frame `content.js`**)
   - Renders or clears `#wt-live-captions` and spawns floating reactions on `#wt-emoji-layer` in the top frame only.

10. `WT_FRAME_MEDIA_DETECTED` (**child-frame `content.js` → `background.js` → top-frame `content.js`**)
   - Mounts `#wt-mini-dock` when media exists only inside an embedded player iframe.
11. `ROOM_STATE` / `WT_LEAVE_ROOM` / `FOCUS_ROOM_LOBBY` / `WT_COPY_INVITE` (**top-frame `content.js` ↔ `sidepanel.js` via `window.postMessage`**)
   - `ROOM_STATE` (`sidepanel.js` → `content.js`) updates `#wt-mini-dock` room ID, copy-invite behavior, and Leave button active/muted state; `WT_LEAVE_ROOM` (`content.js` → `sidepanel.js`) disconnects PeerJS, stops active calls/live translation, and clears saved session state; `FOCUS_ROOM_LOBBY` expands the Create/Join Room controls when clicking Link while offline; `WT_COPY_INVITE` serves as an iframe clipboard fallback.

### Netflix Main-World Bridge (`window.postMessage` on `https://www.netflix.com/*`)
- `NETFLIX_GET_STATE` → `NETFLIX_STATE_RESULT` (`source: 'wt-content-netflix'` / `'wt-netflix-bridge'`).
- `NETFLIX_COMMAND` → `NETFLIX_COMMAND_RESULT` (`action`, `currentTime`, `paused`, `playbackRate`), invoking `videoPlayer.getVideoPlayerBySessionId(sessionId)` methods (`play()`, `pause()`, `seek(timeSec * 1000)`, `setPlaybackRate(rate)`).

### PeerJS DataChannel Messages (`sidepanel.js` ↔ Peer `sidepanel.js`)
- `HELLO`: `{ type: 'HELLO', name }` — Guest announces display name to Host on channel open.
- `WELCOME`: `{ type: 'WELCOME', hostName, peers, videoState }` — Host sends initial room roster and tab playback state (including `playbackRate`).
- `PEER_LIST`: `{ type: 'PEER_LIST', peers }` — Host broadcasts updated participant names.
- `SYSTEM`: `{ type: 'SYSTEM', text }` — Room join/leave system notifications.
- `ROOM_CLOSED`: `{ type: 'ROOM_CLOSED' }` — Sent by Host when explicitly clicking Leave so Guests clear saved reconnect state instead of retrying.
- `CHAT`: `{ type: 'CHAT', id, author, text, gifId?, gifAlt?, timestamp }` — Live room text and bundled GIF messages. GIFs use curated IDs from `assets/gifs/`; no GIF API key or URL is used.
- `CHAT_GIF_CHUNK`: `{ type: 'CHAT_GIF_CHUNK', transferId, id, author, gifId, gifAlt, timestamp, index, total, chunk }` — Transfers bundled GIF data in small ordered PeerJS DataChannel messages so every room peer can render it without fetching a URL.
- `CHAT_SEEN`: `{ type: 'CHAT_SEEN', lastSeenId }` — Read receipt sent when chat is open and visible.
- `SHARE_VIDEO` / `CHANGE_VIDEO`: `{ type: 'SHARE_VIDEO', url, title, currentTime, paused, hasVideo, senderName, timestamp }` — Shared media link card.
- `EMOJI_REACTION` / `CAPTION` — Broadcasts live emoji reactions and translated captions.
- `VIDEO_EVENT` / `SYNC_STATE`: `{ type: 'VIDEO_EVENT' | 'SYNC_STATE', action, currentTime, paused, playbackRate, senderName, timestamp }` — Peer playback & speed synchronization payloads.

## Mandatory Engineering Rules
1. **Vanilla JS / No Build Step**: Keep everything vanilla HTML, CSS, and JavaScript loadable directly via Chrome's "Load unpacked" feature. Do not introduce npm build scripts, TypeScript, JSX, or bundlers/frameworks.
2. **No Hardcoded API Keys**: Never hardcode API keys, secrets, or tokens in any source file. Always prompt the user and store user-provided keys and settings (e.g., `wt_display_name`, `wt_sarvam_api_key`, `wt_turn_credentials`) in `chrome.storage.local`.
3. **Local Libraries Only (MV3 CSP)**: Never load remote CDN scripts (`unpkg.com`, `jsdelivr.net`, `cdnjs`) in HTML or JS. Bundle third-party libraries like `peerjs.min.js` locally and reference them via relative paths.
4. **Loop Prevention & Drift Tolerance**: Remote playback commands applied in `content.js` must engage an `isRemoteAction` lock (`350ms` minimum; `650ms` on Netflix) so programmatic `play()`, `pause()`, `currentTime`, `playbackRate`, and Spotify clicks do not re-broadcast back to peers. Ignore tiny timestamp drift `<= 0.6` seconds to avoid stuttering.
5. **Top-Frame UI Isolation**: Never inject `#wt-drawer-host`, `#wt-drawer-container`, `#wt-mini-dock`, `#wt-unread-badge`, `#wt-emoji-layer`, or `#wt-live-captions` inside child iframes (`window !== window.top`).
6. **Netflix Safety**: Never mutate `<video>.currentTime` directly on Netflix; always dispatch playback/seek/rate commands through `netflix-bridge.js` (`world: "MAIN"`).
7. **Session Reconnect Semantics**: Store active `roomId`, `role`, and `drawerOpen` in `chrome.storage.session` (with `TRUSTED_AND_UNTRUSTED_CONTEXTS` enabled in `background.js`). Preserve session state across `beforeunload` reloads/navigations, and clear `roomId`/`role` only on explicit Leave, fatal error, `ROOM_CLOSED`, or tab removal.
8. **MV3 Compatibility**:
   - `background.js` is an ephemeral service worker—never rely on long-lived in-memory state or DOM APIs inside it.
   - Keep `sidepanel.html` free of inline `<script>` tags and inline event handlers (`onclick`, etc.).
   - Guard all Chrome extension API calls cleanly and handle disconnected tabs, autoplay rejections, or missing media elements gracefully.
