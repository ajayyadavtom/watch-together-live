/**
 * WatchTogether Live — Offscreen Controller
 * Manages AudioContext.destination for tab audio capture,
 * instantiates the PCM Worklet, and bridges WebSocket/Chat-Completions
 * messages from the side panel / background.
 */
(() => {
  let audioContext = null;
  let workletNode = null;
  let ws = null;
  let chatId = null;
  let chatResponseTimer = null;
  let pendingCaption = null;
  let isLiveTranslate = false;
  let sourceLang = 'te-IN';
  let targetLang = 'tl'; // Tagalog
  let apiBase = 'https://api.sarvam.ai';

  async function initOffscreen() {
    try {
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) {
      console.error('[WatchTogether Offscreen] AudioContext init failed:', e);
      return;
    }

    const processorOptions = {
      processorOptions: {
        sampleRate: 16000,
        numberOfChannels: 1,
        bufferSize: 1024,
      },
    };

    try {
      const node = await audioContext.audioWorklet.addModule('pcm-processor.js', processorOptions);
      workletNode = node;
      console.log('[WatchTogether Offscreen] PCM Worklet added');
    } catch (e) {
      console.error('[WatchTogether Offscreen] Worklet add failed:', e);
      return;
    }

    // Connect worklet output to AudioContext.destination so movie audio does not mute.
    if (workletNode) {
      workletNode.connect(audioContext.destination);
      console.log('[WatchTogether Offscreen] Worklet connected to destination');
    }
  }

  function connectWebSocket(apiKey, model, languageCode, mode) {
    if (!apiKey) return;
    const wsUrl = `${ws || apiBase}/speech-to-text-realtime/ws?model=saaras:v4&language_code=${encodeURIComponent(languageCode || 'te-IN')}&mode=${encodeURIComponent(mode || 'translate')}&sample_rate=16000&encoding=linear16`;
    try {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        console.log('[WatchTogether Offscreen] STT WebSocket opened');
        chrome.runtime.sendMessage({ type: 'STT_WS_OPEN' });
      };

      ws.onmessage = (event) => {
        const data = event.data;
        if (typeof data === 'string') {
          try {
            const json = JSON.parse(data);
            handleSTTMessage(json);
          } catch (_) {
            // binary base64 chunk may arrive as string in some environments; ignore non-JSON
          }
        } else if (data instanceof ArrayBuffer) {
          // Binary PCM chunks are handled inside the worklet; STT messages come as text.
        }
      };

      ws.onclose = () => {
        console.log('[WatchTogether Offscreen] STT WebSocket closed');
        chrome.runtime.sendMessage({ type: 'STT_WS_CLOSE' });
      };

      ws.onerror = (err) => {
        console.error('[WatchTogether Offscreen] STT WebSocket error:', err);
      };
    } catch (e) {
      console.error('[WatchTogether Offscreen] WebSocket init failed:', e);
    }
  }

  function handleSTTMessage(msg) {
    if (!msg) return;
    if (msg.type === 'final' && msg.transcript) {
      const transcript = msg.transcript;
      pendingCaption = { text: transcript, original: transcript, sourceLang, targetLang };
      // Notify sidepanel to call Chat Completions for translation.
      chrome.runtime.sendMessage({
        type: 'TRANSLATE_REQUEST',
        payload: pendingCaption,
      });
    } else if (msg.type === 'partial' && msg.transcript) {
      // Optional: stream partials to sidepanel for low-latency preview.
      chrome.runtime.sendMessage({
        type: 'STT_PARTIAL',
        payload: { transcript: msg.transcript },
      });
    }
  }

  async function callChatCompletions(apiKey, englishLine) {
    if (!apiKey || !englishLine) return;
    const prompt = `Translate the following single-line English text into natural, casual Tagalog subtitles suitable for live video captions. Respond with only the translated text, no quotes, no extra commentary.\n\nEnglish: ${englishLine}`;
    const url = `${apiBase}/v1/chat/completions`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'sarvam-105b',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 64,
          temperature: 0.7,
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        console.error('[WatchTogether Offscreen] Chat Completions error:', res.status, errText);
        return;
      }
      const data = await res.json();
      const translated = (data?.choices?.[0]?.message?.content || '').trim();
      if (translated) {
        pendingCaption.text = translated;
        pendingCaption.original = englishLine;
        chrome.runtime.sendMessage({
          type: 'TRANSLATED_CAPTION',
          payload: pendingCaption,
        });
      }
    } catch (e) {
      console.error('[WatchTogether Offscreen] Chat Completions fetch failed:', e);
    }
  }

  // Message listener from background / sidepanel
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;

    if (message.type === 'OFFSCREEN_INIT') {
      initOffscreen();
      if (message.apiKey) {
        connectWebSocket(message.apiKey, message.model, message.languageCode, message.mode);
      }
      return true;
    }

    if (message.type === 'OFFSCREEN_START_CAPTURE') {
      if (workletNode) {
        // Worklet runs continuously; start flag mainly for sidepanel state sync.
        isLiveTranslate = true;
        chrome.runtime.sendMessage({ type: 'LIVE_TRANSLATE_ON' });
      }
      return true;
    }

    if (message.type === 'OFFSCREEN_STOP_CAPTURE') {
      isLiveTranslate = false;
      chrome.runtime.sendMessage({ type: 'LIVE_TRANSLATE_OFF' });
      return true;
    }

    if (message.type === 'SET_SOURCE_LANG') {
      sourceLang = message.languageCode || 'te-IN';
      if (ws && ws.readyState === WebSocket.OPEN) {
        // Reconnect with new language code
        const closeThenOpen = () => {
          ws.close();
          connectWebSocket(
            (message.apiKey || (chrome.storage?.local?.get?.('wt_api_key') || {}).wt_api_key,
            'saaras:v4',
            sourceLang,
            'translate'
          );
        };
        closeThenOpen();
      }
      return true;
    }

    if (message.type === 'SET_TARGET_LANG') {
      targetLang = message.languageCode || 'tl';
      return true;
    }

    if (message.type === 'TRANSLATE_RESPONSE') {
      // Sidepanel already called Chat Completions; this is a fallback path.
      callChatCompletions(message.apiKey, message.englishLine);
      return true;
    }

    return false;
  });
})();
