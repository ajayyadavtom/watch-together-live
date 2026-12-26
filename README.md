# WatchTogether Live

[![1-Click Install on Microsoft Edge](https://img.shields.io/badge/Microsoft_Edge-1--Click_Install_on_Microsoft_Edge-0078D7?style=for-the-badge&logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/watchtogether-live/febladnfacmefdjlmlmjolpfbpcjcfpf) [![Live Website](https://img.shields.io/badge/Live_Website-WatchTogether_Live-6366F1?style=for-the-badge&logo=googlechrome&logoColor=white)](https://ajayyadavtom.github.io/watch-together-live/)

**[1-Click Install on Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/watchtogether-live/febladnfacmefdjlmlmjolpfbpcjcfpf)** · **[Live Website](https://ajayyadavtom.github.io/watch-together-live/)**

WatchTogether Live is a Manifest V3 browser extension for watching videos, movies, and music with friends. It synchronizes playback across supported pages and embedded players, and includes room chat, voice and video calls, reactions, bundled GIFs, and live translated captions.

## Download and install

### Microsoft Edge (Recommended — 1-Click Install)

Install directly from the official Microsoft Edge Add-ons store:
**[1-Click Install on Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/watchtogether-live/febladnfacmefdjlmlmjolpfbpcjcfpf)**

### Chrome, Brave & Other Chromium Browsers (Manual Load Unpacked)

While Chrome Web Store review is pending, you can install manually using Developer mode. Download the [latest extension ZIP](https://github.com/ajayyadavtom/watch-together-live/raw/main/watch-together-live-extension.zip) and extract it before loading it.

1. Open `chrome://extensions` in Chrome (or `brave://extensions` in Brave).
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Open a video or music page. The WatchTogether mini dock appears at the right edge when media is detected. You can also open the drawer from the extension toolbar button or press **Alt + W**.

To update a manual installation, download and extract the latest ZIP, select the new folder with **Load unpacked**, then reload the extension and refresh open media tabs. Chrome cannot load a ZIP file directly.

## Start a watch party

1. Open WatchTogether Live using the mini dock, toolbar button, or **Alt + W**.
2. Choose **Create Room** and share the room ID, or enter a friend's room ID and join.
3. Open the same video or audio on each device. Playback, seeking, and playback speed are synchronized. Use **Share Video** to share the current page, or enable **Auto-Sync Video** to share supported URL changes.
4. Use chat and reactions while watching. The dock shows room controls and unread chat notifications when the drawer is closed.

The room and active call can stay connected while you switch between videos or navigate to another page in the same tab.

## Voice and video calls

Create or join a room, grant microphone and camera access with **Perm**, then choose **Call**. Use the mic and camera controls to mute or turn off your camera. Google STUN is configured by default. If a network blocks direct peer connections, you can add your own Metered TURN credentials under **Settings**.

## Live translated captions

The room host can enable **Live Translate** to capture the active tab's audio and stream speech through Sarvam Realtime STT. Enter your own Sarvam API key in the drawer, select the source and caption languages, and start translation. Captions can be shared with room participants. The key is saved only in your browser's extension storage and is not included in the ZIP; Sarvam may charge for usage.

## Features

- Playback sync for HTML video and audio across pages, open Shadow DOMs, and embedded frames.
- Netflix playback commands through its player API, plus a Spotify Web play/pause fallback.
- A compact, collapsible in-page drawer with draggable mini dock, unread badge, and fullscreen support.
- PeerJS room chat, voice/video calls, emoji reactions, and bundled Baahubali GIF reactions. GIFs are sent to room peers without a third-party GIF service or API key.
- Live translated captions using tab audio and Sarvam Realtime STT.
- Vanilla HTML, CSS, and JavaScript with a locally bundled PeerJS library; no build step or remote script CDN.

## Project files

| File or folder | Purpose |
| --- | --- |
| `manifest.json` | Chrome extension configuration, permissions, icons, and resources |
| `background.js` | Service worker for drawer actions, media orchestration, session state, and translation lifecycle |
| `content.js` | Media detection and sync, in-page drawer and mini dock, captions, and emoji reactions |
| `netflix-bridge.js` | Netflix main-world playback adapter |
| `sidepanel.html`, `sidepanel.js`, `styles.css` | Drawer UI, PeerJS rooms, chat, calls, settings, and translation controls |
| `peerjs.min.js` | Locally bundled PeerJS 1.5.5 |
| `permissions.html`, `permissions.js` | Microphone and camera permission page |
| `offscreen.html`, `offscreen.js`, `pcm-processor.js` | Tab audio capture and live translation stream |
| `assets/` and `ringtone.mp3` | Extension icons, bundled chat GIFs, and notification audio |
| `watch-together-live-extension.zip` | Downloadable extension package; contains runtime files, not Git metadata or documentation |
