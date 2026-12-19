# WatchTogether Live

**WatchTogether Live** is a Chrome Extension (Manifest V3) for watching videos, embedded movie players, Netflix, and music sites in sync with friends over PeerJS DataChannels—complete with a collapsible in-page drawer, live chat, emoji reactions, WebRTC voice/video calls, and optional live translated captions.

---

## Download & Install (For Friends)

Because this extension is installed directly in Chrome (without the Chrome Web Store yet), follow these quick steps:

### 1. Download the Extension
  - **Option A — Extension ZIP (Recommended):**
  Download [**`watch-together-live-extension.zip`**](https://github.com/ajayyadavtom/watch-together-live/raw/main/watch-together-live-extension.zip)
- **Option B — Full Repository ZIP:**
  Click **Code → Download ZIP** on GitHub (or download [`main.zip`](https://github.com/ajayyadavtom/watch-together-live/archive/refs/heads/main.zip)).

### 2. Unzip the File
> **Important:** Chrome cannot load a `.zip` file directly. Extract it first!
- **Windows:** Right-click the downloaded `.zip` file → **Extract All...** → **Extract**.
- **macOS:** Double-click the downloaded `.zip` file to extract the folder.

### 3. Add to Google Chrome (or Edge / Brave)
1. Open **`chrome://extensions`** in your browser address bar.
2. Turn **Developer mode** **ON** (toggle in the top-right corner).
3. Click **Load unpacked** (top-left).
4. Select the **extracted folder** (the folder that contains `manifest.json`).
5. Click the **Extensions (puzzle piece)** icon in Chrome's toolbar and **Pin** **WatchTogether Live** for quick access.

---

## How to Use

1. Open any video or music website (YouTube, Netflix, Spotify, anime/movie sites with embedded players, etc.).
2. Open the WatchTogether Live drawer by:
   - Clicking the **WatchTogether Live** toolbar icon,
   - Pressing **`Alt + W`**, or
   - Clicking the floating edge tab on the right side of the page (you can drag it vertically to reposition it).
3. **Create or Join a Room:**
   - **Host:** Click **Create Room** and share the generated Room ID (e.g. `wt-7k9m2p`) with friends.
   - **Guest:** Paste the Room ID and click **Join**.
4. **Watch Together:**
   - Play, pause, seek, and playback speed (`1.25x`, `1.5x`, etc.) stay synchronized automatically (tiny drift `<= 0.6s` is ignored to avoid stuttering).
   - If you reload or switch to another website in the same tab, your drawer and PeerJS room automatically reconnect without re-entering the Room ID.
   - Click **Share This Video** to switch the room to your current tab's URL, or enable **Auto-Sync Video** to share SPA URL changes automatically.
5. **Calls, Reactions & Live Translation (Optional):**
   - **Voice / Video Call:** Click **Call** (use **Perm** if Chrome needs microphone/camera permission). For strict networks/firewalls, add free Metered TURN credentials in the gear (**Settings**) panel.
   - **Live Translate:** Enter your own [Sarvam AI](https://www.sarvam.ai/) API key, choose source/subtitle languages, and toggle **Live Translate** to stream translated captions from tab audio.
   - **Chat GIFs:** Click **GIF** to choose one of the bundled Baahubali GIFs. They are shared directly with room peers; no GIF API key or URL is needed. Everyone in the room should reload the updated extension.
   - **Live captions:** The host captures the active tab's audio, keeps playback audible, and streams Telugu, Kannada, Hindi, or auto-detected speech through Sarvam Realtime STT. Captions can be shown in English or translated to casual Tagalog. The host's captions are relayed to room peers; guests do not need an API key.
   - **API key setup:** Enter your Sarvam API key in the drawer's Live Translate section. It is saved in local Chrome extension storage and is not included in the downloadable ZIP. Sarvam usage may incur charges under your account.

---

## Features

- **Universal Media Sync:** Detects `<video>` and `<audio>` elements across top pages, open Shadow DOMs, and embedded child iframes.
- **Site Adapters:** Dedicated `MAIN`-world bridge for **Netflix** (`netflix.appContext` player API) and play/pause fallback for **Spotify Web** (`open.spotify.com`).
- **Collapsible In-Page Drawer:** Unread chat badge on the floating ghost tab, fullscreen support, and `Alt + W` shortcut.
- **Zero Build Step & Local Dependencies:** Pure vanilla HTML/CSS/JS with locally bundled `peerjs.min.js` (`1.5.5`).
- **Privacy First:** User display names, TURN credentials, and API keys are stored only in your browser (`chrome.storage.local`).

---

## Project Files

| File | Purpose |
| --- | --- |
| `manifest.json` | Chrome Manifest V3 configuration and permissions |
| `background.js` | Service worker for multi-frame media orchestration, URL tracking, session storage, and live translation |
| `content.js` | Universal media detector, in-page drawer UI, floating edge tab, emojis, captions, and Spotify adapter |
| `netflix-bridge.js` | `MAIN`-world bridge for Netflix playback & speed sync |
| `sidepanel.html` / `sidepanel.js` / `styles.css` | Watch party drawer UI, PeerJS DataChannel rooms, chat, and WebRTC calls |
| `peerjs.min.js` | Locally bundled PeerJS (`1.5.5`) library |
| `permissions.html` / `permissions.js` | Microphone & camera permission helper page |
| `offscreen.html` / `offscreen.js` / `pcm-processor.js` | Offscreen tab audio capture & Sarvam WebSocket translation |
| `watch-together-live-extension.zip` | Ready-to-unzip extension bundle for easy sharing |

## Updating the Download Bundle

The GitHub download link above points to `watch-together-live-extension.zip`. It contains the unpacked extension files (excluding repository metadata and documentation). Extract the archive, then select the extracted extension folder in Chrome's **Load unpacked** dialog. Download a fresh copy after each release to get the latest version.
