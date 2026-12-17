/**
 * WatchTogether Live — Offscreen Document Controller
 * Receives a tabCapture streamId from the service worker, captures the tab
 * audio (routing it to AudioContext.destination so the movie stays audible),
 * downsamples to 16kHz mono linear16 PCM via the AudioWorklet in
 * pcm-processor.js, and streams ~100ms base64 chunks to the Sarvam realtime
 * WebSocket (saaras:v4, mode=translate).
 *
 * Final transcripts are translated into subtitle text via the Sarvam Chat
 * Completions API (sarvam-105b) and broadcast to the side panel, which
 * forwards them to content.js (#wt-live-captions) and over PeerJS.
 */

const SARVAM_WS_URL = 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
const SARVAM_CHAT_URL = 'https://api.sarvam.ai/v2/chat/completions';
const SARVAM_STT_MODEL = 'saaras:v4';
const SARVAM_CHAT_MODEL = 'gemma4';
const STORAGE_KEY_API = 'wt_sarvam_api_key';
const TARGET_SAMPLE_RATE = 16000;
const MAX_RECONNECT_ATTEMPTS = 5;
const MAX_QUEUED_TRANSLATIONS = 2;

const SPOKEN_LANGUAGE_LABELS = {
  'te-IN': 'Telugu',
  'kn-IN': 'Kannada',
  'hi-IN': 'Hindi',
  unknown: 'auto-detected speech',
};

// Capture graph nodes.
let mediaStream = null;
let audioContext = null;
let sourceNode = null;
let workletNode = null;
let muteGain = null;

// Sarvam realtime WebSocket state.
let socket = null;
let socketOpen = false;
let reconnectAttempts = 0;
let reconnectTimer = null;
let stopping = false;

// Translation pipeline.
let translationChain = Promise.resolve();
let pendingTranslations = 0;

// Configuration.
let apiKey = '';
let languageCode = 'te-IN';
let subtitleLang = 'tagalog';

function isCapturing() {
  return Boolean(mediaStream);
}

function sendRuntimeMessage(payload) {
  try {
    const maybe = chrome.runtime.sendMessage(payload);
    if (maybe && typeof maybe.catch === 'function') {
      maybe.catch(() => {
        // Side panel or service worker may be gone; ignore safely.
      });
    }
  } catch (_err) {
    // Extension context invalidated; ignore.
  }
}

function reportStatus(state, message) {
  sendRuntimeMessage({ type: 'LIVE_TRANSLATE_STATUS', state, message: message || '' });
}

function listeningStatusText() {
  const label = SPOKEN_LANGUAGE_LABELS[languageCode] || languageCode || 'auto-detected speech';
  return `Listening (${label})…`;
}

/* ── Sarvam WebSocket ─────────────────────────────────────────────────── */

function buildSocketUrl() {
  const params = new URLSearchParams({
    model: SARVAM_STT_MODEL,
    language_code: languageCode || 'unknown',
    mode: 'translate',
    sample_rate: String(TARGET_SAMPLE_RATE),
    encoding: 'linear16',
  });
  return `${SARVAM_WS_URL}?${params.toString()}`;
}

function teardownSocket() {
  socketOpen = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
    } catch (_err) {
      // Ignore close errors on teardown.
    }
    socket = null;
  }
}

function connectSocket() {
  if (!isCapturing()) {
    return;
  }
  if (!apiKey) {
    reportStatus('error', 'Missing Sarvam API key. Add it in Settings.');
    return;
  }

  teardownSocket();
  reportStatus('connecting', 'Connecting to Sarvam…');

  try {
    // The API key is passed as a WebSocket subprotocol
    // ("api-subscription-key.<key>") — never in query params or headers.
    socket = new WebSocket(buildSocketUrl(), [`api-subscription-key.${apiKey.trim()}`]);
  } catch (err) {
    reportStatus('error', `Could not open Sarvam stream: ${err && err.message ? err.message : 'unknown error'}`);
    return;
  }

  socket.onopen = () => {
    socketOpen = true;
    reconnectAttempts = 0;
    reportStatus('listening', listeningStatusText());
  };

  socket.onmessage = (event) => {
    handleServerMessage(event.data);
  };

  socket.onerror = () => {
    // onclose always follows onerror; error details are surfaced there.
  };

  socket.onclose = (event) => {
    socketOpen = false;
    socket = null;
    if (stopping || !isCapturing()) {
      return;
    }
    // 1006 = abnormal closure (auth/network failures commonly surface here).
    reportStatus(
      'reconnecting',
      `Sarvam stream closed (code ${event && event.code ? event.code : '—'}). Retrying…`
    );
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  if (stopping || !isCapturing() || reconnectTimer) {
    return;
  }
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    reportStatus('error', 'Lost connection to Sarvam. Toggle Live Translate off/on to retry.');
    return;
  }
  reconnectAttempts += 1;
  const delay = Math.min(8000, 800 * reconnectAttempts);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectSocket();
  }, delay);
}

function handleServerMessage(raw) {
  if (raw instanceof ArrayBuffer || (typeof Blob !== 'undefined' && raw instanceof Blob)) {
    return; // Binary frames are not expected from saaras:v4.
  }

  let obj = raw;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch (_err) {
      return;
    }
  }
  if (!obj || typeof obj !== 'object') {
    return;
  }

  // Tolerant parsing across saaras response shapes:
  // { event: 'transcript', data: { transcript, is_final } }
  // { type: 'transcript', transcript, is_final }
  // { transcript: '…', is_final: true } / { segments: [...] }
  const node = obj.data && typeof obj.data === 'object' ? obj.data : obj;

  let text = node.transcript || node.text || obj.transcript || '';
  if (!text && Array.isArray(node.segments)) {
    text = node.segments
      .map((seg) => (seg && typeof seg === 'object' ? seg.transcript || seg.text : seg) || '')
      .join(' ');
  }
  text = String(text).trim();
  if (!text) {
    return;
  }

  const isFinal = Boolean(
    node.is_final ||
      node.isFinal ||
      node.final ||
      obj.is_final ||
      obj.type === 'final' ||
      obj.event === 'transcript.final' ||
      obj.event === 'TRANSCRIPT_COMPLETED' ||
      obj.event === 'transcript_completed'
  );

  if (isFinal) {
    queueTranslation(text);
  } else {
    sendRuntimeMessage({ type: 'LIVE_TRANSLATE_PARTIAL', text });
  }
}

/* ── Sarvam Chat Completions (subtitle translation) ───────────────────── */

function queueTranslation(text) {
  // Drop lines when the translator falls behind so subtitles stay in sync
  // with the live audio instead of accumulating lag.
  if (pendingTranslations >= MAX_QUEUED_TRANSLATIONS) {
    return;
  }
  pendingTranslations += 1;
  sendRuntimeMessage({ type: 'LIVE_TRANSLATE_STATUS', state: 'translating', message: 'Translating…' });

  translationChain = translationChain
    .then(() => translateSubtitle(text))
    .catch((err) => {
      reportStatus('error', err && err.message ? err.message : 'Translation failed.');
    })
    .finally(() => {
      pendingTranslations = Math.max(0, pendingTranslations - 1);
      if (isCapturing() && pendingTranslations === 0 && socketOpen) {
        reportStatus('listening', listeningStatusText());
      }
    });
}

async function translateSubtitle(text) {
  if (!apiKey) {
    throw new Error('Missing Sarvam API key.');
  }

  // saaras:v4 in mode=translate already emits English text. When English
  // subtitles are selected, skip the LLM call and display it directly.
  if (subtitleLang === 'english') {
    sendRuntimeMessage({
      type: 'LIVE_CAPTION_RESULT',
      text,
      original: text,
      subtitleLang,
    });
    return;
  }

  let response;
  try {
    response = await fetch(SARVAM_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey.trim(),
      },
      body: JSON.stringify({
        model: SARVAM_CHAT_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'Translate the subtitle into short, natural, casual Tagalog. ' +
              'Return only the translated text.',
          },
          {
            role: 'user',
            content: text,
          },
        ],
        temperature: 0.2,
        max_tokens: 256,
      }),
    });
  } catch (err) {
    throw new Error(`Sarvam Chat API request failed: ${err && err.message ? err.message : 'network error'}`);
  }

  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 160);
    } catch (_err) {
      // Ignore body read failures.
    }
    throw new Error(`Sarvam Chat API error ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  const data = await response.json().catch(() => null);
  const translated =
    data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  const clean = typeof translated === 'string' ? translated.trim().replace(/^["\u201c\u201d']+|["\u201c\u201d']+$/g, '') : '';
  if (!clean) {
    throw new Error('Sarvam Chat API returned an empty translation.');
  }

  sendRuntimeMessage({
    type: 'LIVE_CAPTION_RESULT',
    text: clean,
    original: text,
    subtitleLang,
  });
}

/* ── Audio capture ────────────────────────────────────────────────────── */

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function loadApiKey() {
  try {
    const stored = await chrome.storage.local.get([STORAGE_KEY_API]);
    const value = stored[STORAGE_KEY_API];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  } catch (_err) {
    // Fall through to empty key.
  }
  return '';
}

function handleWorkletMessage(event) {
  const pcm = event.data && event.data.pcm;
  if (!(pcm instanceof ArrayBuffer)) {
    return;
  }
  if (!socketOpen || !socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }
  try {
    socket.send(
      JSON.stringify({
        event: 'audio_input',
        audio: arrayBufferToBase64(pcm),
      })
    );
  } catch (_err) {
    // Socket closed between check and send; reconnect logic will handle it.
  }
}

async function startCapture(config) {
  if (isCapturing()) {
    await applyConfig(config);
    reportStatus('listening', listeningStatusText());
    return { ok: true };
  }

  const streamId = config && config.streamId;
  if (!streamId) {
    return { ok: false, error: 'NO_STREAM_ID', message: 'Missing tabCapture streamId.' };
  }

  stopping = false;
  apiKey = (config && config.apiKey) || (await loadApiKey());
  languageCode = (config && config.language) || 'te-IN';
  subtitleLang = (config && config.subtitle) || 'tagalog';

  if (!apiKey) {
    reportStatus('error', 'Missing Sarvam API key. Add it in Settings.');
    return { ok: false, error: 'NO_API_KEY', message: 'Missing Sarvam API key. Add it in Settings.' };
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
    });
  } catch (err) {
    mediaStream = null;
    return {
      ok: false,
      error: 'CAPTURE_FAILED',
      message: `Tab capture failed: ${err && err.message ? err.message : 'unknown error'}`,
    };
  }

  try {
    try {
      audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    } catch (_err) {
      // Fallback: default rate; pcm-processor resamples via interpolation.
      audioContext = new AudioContext();
    }

    await audioContext.audioWorklet.addModule(chrome.runtime.getURL('pcm-processor.js'));
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    sourceNode = audioContext.createMediaStreamSource(mediaStream);
    workletNode = new AudioWorkletNode(audioContext, 'wt-pcm-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    muteGain = audioContext.createGain();
    muteGain.gain.value = 0;

    // 1) Straight to destination so the movie stays audible.
    sourceNode.connect(audioContext.destination);
    // 2) Tap into the worklet for the PCM stream; its output is muted but
    //    connected so the graph keeps pulling audio through the processor.
    sourceNode.connect(workletNode);
    workletNode.connect(muteGain);
    muteGain.connect(audioContext.destination);

    workletNode.port.onmessage = handleWorkletMessage;
    workletNode.port.postMessage({ command: 'start' });
  } catch (err) {
    stopCapture();
    return {
      ok: false,
      error: 'WORKLET_FAILED',
      message: `Audio pipeline failed: ${err && err.message ? err.message : 'unknown error'}`,
    };
  }

  connectSocket();
  reportStatus('connecting', 'Connecting to Sarvam…');
  return { ok: true };
}

function stopCapture() {
  stopping = true;
  teardownSocket();

  if (workletNode) {
    try {
      workletNode.port.postMessage({ command: 'stop' });
    } catch (_err) {
      // Node may already be disconnected.
    }
    try {
      workletNode.disconnect();
    } catch (_err) {
      // Ignore.
    }
    workletNode = null;
  }

  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch (_err) {
      // Ignore.
    }
    sourceNode = null;
  }

  if (muteGain) {
    try {
      muteGain.disconnect();
    } catch (_err) {
      // Ignore.
    }
    muteGain = null;
  }

  if (mediaStream) {
    const tracks = mediaStream.getTracks();
    for (const track of tracks) {
      try {
        track.stop();
      } catch (_err) {
        // Ignore.
      }
    }
    mediaStream = null;
  }

  if (audioContext) {
    const ctx = audioContext;
    audioContext = null;
    try {
      ctx.close();
    } catch (_err) {
      // Ignore.
    }
  }

  pendingTranslations = 0;
  reportStatus('stopped', 'Live translate off.');
}

async function applyConfig(config) {
  if (!config) {
    return { ok: true };
  }
  const nextLanguage = typeof config.language === 'string' && config.language ? config.language : languageCode;
  const nextSubtitle = typeof config.subtitle === 'string' && config.subtitle ? config.subtitle : subtitleLang;
  const languageChanged = isCapturing() && nextLanguage !== languageCode;

  languageCode = nextLanguage;
  subtitleLang = nextSubtitle;

  // language_code is fixed per WebSocket session; reconnect so the new
  // spoken language takes effect immediately.
  if (languageChanged) {
    connectSocket();
  }
  return { ok: true };
}

/* ── Message handling ─────────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  if (message.type === 'START_CAPTURE') {
    startCapture(message)
      .then(sendResponse)
      .catch((err) => {
        stopCapture();
        const messageText = err && err.message ? err.message : 'Failed to start audio capture.';
        reportStatus('error', messageText);
        sendResponse({ ok: false, error: 'CAPTURE_FAILED', message: messageText });
      });
    return true;
  }

  if (message.type === 'STOP_CAPTURE') {
    stopCapture();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'LIVE_TRANSLATE_CONFIG') {
    applyConfig(message)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});
