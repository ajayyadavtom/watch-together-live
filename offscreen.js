/** Captures tab audio, keeps playback audible, and sends captions to the extension. */
(() => {
  const API_BASE = 'https://api.sarvam.ai';
  const WS_BASE = 'wss://api.sarvam.ai';
  let stream = null;
  let audioContext = null;
  let sourceNode = null;
  let workletNode = null;
  let socket = null;
  let config = null;
  let isStarting = false;
  let queuedAudio = [];
  let sessionId = 0;
  let flushTimer = null;
  let noAudioTimer = null;
  let hasBufferedSpeech = false;
  let hasNotifiedAudioActive = false;
  let hasNotifiedSessionBegin = false;
  let lastFinalAt = 0;
  let lastPartialText = '';
  let lastPartialAt = 0;
  let lastEmittedPartial = '';
  let lastPartialEmitAt = 0;
  let lastTranslatedSource = '';
  let lastTranslateAt = 0;
  let partialTranslateInFlight = false;
  let lastHearingStatusAt = 0;
  let ringtoneCtx = null;
  let ringtoneTimer = null;
  let ringtoneAudio = null;
  let isRinging = false;
  let notifyTimeout = null;

  async function playNotifyChime() {
    try {
      const audio = new Audio(chrome.runtime.getURL('assets/notify.mp3'));
      audio.volume = 0.85;
      await audio.play();
      return { ok: true, source: 'assets/notify.mp3' };
    } catch (_err) {
      const AudioCtx = self.AudioContext || self.webkitAudioContext;
      if (!AudioCtx) {
        return { ok: false };
      }
      try {
        const ctx = new AudioCtx();
        await ctx.resume().catch(() => {});
        const now = ctx.currentTime;
        const notes = [
          { freq: 659.25, start: 0, dur: 0.12 },
          { freq: 880, start: 0.1, dur: 0.18 },
        ];
        for (const note of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(note.freq, now + note.start);
          gain.gain.setValueAtTime(0.0001, now + note.start);
          gain.gain.exponentialRampToValueAtTime(0.18, now + note.start + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + note.start);
          osc.stop(now + note.start + note.dur + 0.02);
        }
        setTimeout(() => {
          ctx.close().catch(() => {});
        }, 450);
        return { ok: true, source: 'synth' };
      } catch (_ctxErr) {
        return { ok: false };
      }
    }
  }

  function playRingtonePulse(ctx) {
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const notes = [
      { freq: 880, start: 0, dur: 0.16 },
      { freq: 1174.66, start: 0.18, dur: 0.22 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.5, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
  }

  async function startFallbackSynthRingtone() {
    if (ringtoneTimer) return { ok: true };
    const AudioCtx = self.AudioContext || self.webkitAudioContext;
    if (!AudioCtx) {
      return { ok: false, error: 'AudioContext unavailable' };
    }
    try {
      ringtoneCtx = new AudioCtx();
      await ringtoneCtx.resume().catch(() => {});
      playRingtonePulse(ringtoneCtx);
      ringtoneTimer = setInterval(() => {
        if (!isRinging || !ringtoneCtx) return;
        if (ringtoneCtx.state === 'suspended') {
          ringtoneCtx.resume().catch(() => {});
        }
        playRingtonePulse(ringtoneCtx);
      }, 2200);
      return { ok: true, state: ringtoneCtx.state };
    } catch (error) {
      return { ok: false, error: error?.message || 'Unable to start ringtone' };
    }
  }

  async function startRingtone() {
    if (isRinging) {
      return { ok: true };
    }
    isRinging = true;
    try {
      const audio = new Audio(chrome.runtime.getURL('ringtone.mp3'));
      audio.loop = true;
      audio.volume = 1.0;
      ringtoneAudio = audio;
      await audio.play();
      if (!isRinging) {
        audio.pause();
        return { ok: true };
      }
      return { ok: true, source: 'ringtone.mp3' };
    } catch (_audioErr) {
      if (ringtoneAudio) {
        try {
          ringtoneAudio.pause();
          ringtoneAudio.src = '';
        } catch (_e) {}
        ringtoneAudio = null;
      }
      if (!isRinging) {
        return { ok: true };
      }
      return startFallbackSynthRingtone();
    }
  }

  async function stopRingtone() {
    isRinging = false;
    if (ringtoneAudio) {
      try {
        ringtoneAudio.pause();
        ringtoneAudio.currentTime = 0;
        ringtoneAudio.src = '';
      } catch (_err) {}
      ringtoneAudio = null;
    }
    if (ringtoneTimer) {
      clearInterval(ringtoneTimer);
      ringtoneTimer = null;
    }
    if (ringtoneCtx) {
      await ringtoneCtx.close().catch(() => {});
      ringtoneCtx = null;
    }
    return { ok: true, translationActive: Boolean(stream) };
  }

  function notify(payload) {
    chrome.runtime.sendMessage(payload).catch(() => {});
  }

  function makeSocketUrl(sourceLang) {
    const params = new URLSearchParams({
      model: 'saaras:v4',
      language_code: sourceLang || 'te-IN',
      mode: 'translate',
      input_audio_codec: 'pcm_s16le',
      sample_rate: '16000',
      stream_type: 'fast',
      vad_signals: 'true',
      flush_signal: 'true',
    });
    return `${WS_BASE}/speech-to-text-realtime/ws?${params.toString()}`;
  }

  function clearFlushTimer() {
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    if (noAudioTimer) {
      clearTimeout(noAudioTimer);
      noAudioTimer = null;
    }
    hasBufferedSpeech = false;
    hasNotifiedAudioActive = false;
    hasNotifiedSessionBegin = false;
    lastFinalAt = 0;
    lastPartialText = '';
    lastPartialAt = 0;
    lastEmittedPartial = '';
    lastPartialEmitAt = 0;
    lastTranslatedSource = '';
    lastTranslateAt = 0;
    partialTranslateInFlight = false;
    lastHearingStatusAt = 0;
  }

  function startFlushTimer(expectedSession) {
    clearFlushTimer();
    lastFinalAt = Date.now();
    lastTranslateAt = Date.now();
    noAudioTimer = setTimeout(() => {
      noAudioTimer = null;
      if (expectedSession === sessionId && !hasNotifiedAudioActive && socket && socket.readyState === WebSocket.OPEN) {
        notify({ type: 'TRANSLATION_STATUS', status: 'no_audio' });
      }
    }, 3500);
    flushTimer = setInterval(() => {
      if (expectedSession !== sessionId || !socket || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      if (!hasBufferedSpeech) {
        return;
      }
      const now = Date.now();
      const sinceFinal = now - lastFinalAt;
      const partialPauseElapsed = lastPartialText && now - lastPartialAt >= 1500;
      if (sinceFinal >= 2800 || partialPauseElapsed) {
        try {
          socket.send(JSON.stringify({ event: 'flush' }));
          hasBufferedSpeech = false;
          lastFinalAt = now;
        } catch (_err) {
          // Ignore send errors while socket closes.
        }
      }
    }, 900);
  }

  function openSocket() {
    if (!config?.apiKey) throw new Error('Sarvam API key is missing.');
    clearFlushTimer();
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      socket.close();
    }
    queuedAudio = [];
    const thisSession = sessionId;
    // Browser WebSocket cannot set arbitrary headers. Sarvam accepts the key as a
    // WebSocket subprotocol for browser clients.
    socket = new WebSocket(makeSocketUrl(config.sourceLang), [`api-subscription-key.${String(config.apiKey || '').trim()}`]);
    socket.onopen = () => {
      if (thisSession !== sessionId) return;
      startFlushTimer(thisSession);
      notify({ type: 'TRANSLATION_STATUS', status: 'connected' });
      for (const audio of queuedAudio.splice(0)) sendAudio(audio);
    };
    socket.onmessage = (event) => {
      if (thisSession !== sessionId || typeof event.data !== 'string') return;
      try {
        handleSTTEvent(JSON.parse(event.data), thisSession);
      } catch (error) {
        console.warn('[WatchTogether] Ignoring malformed Sarvam message:', error);
      }
    };
    socket.onerror = () => notify({ type: 'TRANSLATION_ERROR', error: 'Could not connect to Sarvam Realtime STT. Check your API key and network.' });
    socket.onclose = (event) => {
      if (thisSession === sessionId) {
        clearFlushTimer();
        notify({
          type: 'TRANSLATION_STATUS',
          status: 'disconnected',
          code: event.code,
          reason: typeof event.reason === 'string' ? event.reason : '',
        });
      }
    };
  }

  function sendAudio(base64, active = true) {
    if (!base64 || !socket) return;
    if (active) {
      hasBufferedSpeech = true;
      if (!hasNotifiedAudioActive) {
        hasNotifiedAudioActive = true;
        if (noAudioTimer) {
          clearTimeout(noAudioTimer);
          noAudioTimer = null;
        }
        notify({ type: 'TRANSLATION_STATUS', status: 'audio_active' });
      }
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ event: 'audio_input', audio: base64 }));
    } else if (socket.readyState === WebSocket.CONNECTING) {
      // Keep a small bounded queue while the websocket handshake completes.
      if (queuedAudio.length < 20) queuedAudio.push(base64);
    }
  }

  async function requestTranslationModel(text, modelName) {
    const response = await fetch(`${API_BASE}/v2/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': String(config.apiKey || '').trim(),
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          {
            role: 'system',
            content: 'Translate the following subtitle text into short, natural, casual Tagalog. Return only the Tagalog translation.',
          },
          {
            role: 'user',
            content: text,
          },
        ],
        temperature: 0.3,
        max_tokens: 96,
      }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      const err = new Error(`Sarvam translation failed (${response.status}): ${detail}`);
      err.status = response.status;
      throw err;
    }
    const result = await response.json();
    const rawContent = result?.choices?.[0]?.message?.content;
    return typeof rawContent === 'string' ? rawContent.trim().replace(/^["']|["']$/g, '') : '';
  }

  async function translateEnglishLine(line, expectedSession) {
    const text = String(line || '').trim();
    if (!text || expectedSession !== sessionId) return;
    if (text === lastTranslatedSource && Date.now() - lastTranslateAt < 8000) {
      return;
    }
    lastTranslatedSource = text;
    lastTranslateAt = Date.now();
    if (config.targetLang === 'en') {
      notify({ type: 'TRANSLATION_CAPTION', text, original: text });
      return;
    }

    let translated = '';
    try {
      translated = await requestTranslationModel(text, 'gemma4');
    } catch (error) {
      if (error && (error.status === 400 || error.status === 404 || error.status === 422)) {
        translated = await requestTranslationModel(text, 'sarvam-105b');
      } else {
        throw error;
      }
    }
    if (expectedSession !== sessionId) return;
    if (translated) notify({ type: 'TRANSLATION_CAPTION', text: translated, original: text });
  }

  function extractTranscriptText(event) {
    if (!event || typeof event !== 'object') return '';
    const candidate =
      event.transcript ||
      event.text ||
      event.data?.transcript ||
      event.data?.text ||
      '';
    return typeof candidate === 'string' ? candidate.trim() : '';
  }

  function handleSTTEvent(event, expectedSession) {
    if (!event || expectedSession !== sessionId) return;
    const eventName = event.event || event.type;
    if (eventName === 'session.begin') {
      if (!hasNotifiedSessionBegin) {
        hasNotifiedSessionBegin = true;
        notify({ type: 'TRANSLATION_STATUS', status: 'session_begin' });
      }
      return;
    }
    if (eventName === 'transcript.final' || eventName === 'final' || eventName === 'data') {
      const transcript = extractTranscriptText(event);
      hasBufferedSpeech = false;
      lastFinalAt = Date.now();
      lastPartialText = '';
      lastEmittedPartial = '';
      if (transcript) {
        translateEnglishLine(transcript, expectedSession).catch((error) => {
          console.error('[WatchTogether] Subtitle translation failed:', error);
          notify({ type: 'TRANSLATION_ERROR', error: error.message || 'Subtitle translation failed.' });
        });
      }
    } else if (eventName === 'transcript.partial' || eventName === 'partial') {
      const partial = extractTranscriptText(event);
      if (partial) {
        hasBufferedSpeech = true;
        lastPartialText = partial;
        lastPartialAt = Date.now();
        const now = Date.now();
        if (config?.targetLang === 'en') {
          if (partial !== lastEmittedPartial && now - lastPartialEmitAt >= 250) {
            lastEmittedPartial = partial;
            lastPartialEmitAt = now;
            notify({ type: 'TRANSLATION_CAPTION', text: partial, original: partial });
          }
        } else {
          if (now - lastHearingStatusAt >= 900) {
            lastHearingStatusAt = now;
            notify({ type: 'TRANSLATION_STATUS', status: 'hearing', text: partial });
          }
          if (
            !partialTranslateInFlight &&
            partial.length >= 8 &&
            partial !== lastTranslatedSource &&
            now - lastTranslateAt >= 1800
          ) {
            partialTranslateInFlight = true;
            translateEnglishLine(partial, expectedSession)
              .catch((error) => {
                console.error('[WatchTogether] Partial subtitle translation failed:', error);
                notify({ type: 'TRANSLATION_ERROR', error: error.message || 'Subtitle translation failed.' });
              })
              .finally(() => {
                partialTranslateInFlight = false;
              });
          }
        }
      }
    } else if (eventName === 'error') {
      const errMsg =
        event.message ||
        event.error?.message ||
        event.detail ||
        event.data?.message ||
        (event.code ? `Sarvam STT error (${event.code})` : JSON.stringify(event).slice(0, 220));
      notify({ type: 'TRANSLATION_ERROR', error: errMsg });
    }
  }

  async function startCapture(newConfig) {
    if (isStarting) return { ok: false, error: 'Translation is starting already.' };
    isStarting = true;
    try {
      await stopCapture();
      config = {
        streamId: newConfig.streamId,
        apiKey: newConfig.apiKey,
        sourceLang: newConfig.sourceLang || 'te-IN',
        targetLang: newConfig.targetLang || 'tl',
      };
      if (!config.streamId || !config.apiKey) throw new Error('Missing tab stream or Sarvam API key.');

      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: config.streamId,
          },
        },
        video: false,
      });
      audioContext = new AudioContext({ sampleRate: 48000 });
      await audioContext.audioWorklet.addModule('pcm-processor.js');
      sourceNode = audioContext.createMediaStreamSource(stream);
      workletNode = new AudioWorkletNode(audioContext, 'pcm-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      workletNode.port.onmessage = (event) => {
        if (event.data?.type === 'PCM_CHUNK') sendAudio(event.data.data, event.data.active !== false);
      };
      sourceNode.connect(workletNode);
      // Keep the captured tab's audio audible after tabCapture redirects it.
      workletNode.connect(audioContext.destination);
      await audioContext.resume();
      sessionId += 1;
      openSocket();
      notify({ type: 'TRANSLATION_STATUS', status: 'starting' });
      return { ok: true };
    } catch (error) {
      await stopCapture();
      return { ok: false, error: error.message || 'Unable to capture tab audio.' };
    } finally {
      isStarting = false;
    }
  }

  async function stopCapture() {
    sessionId += 1;
    clearFlushTimer();
    queuedAudio = [];
    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event: 'end' }));
        socket.close();
      } catch (_error) {}
      socket = null;
    }
    if (workletNode) {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
      workletNode = null;
    }
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    if (audioContext) {
      await audioContext.close().catch(() => {});
      audioContext = null;
    }
    config = null;
    return { ok: true, ringtoneActive: isRinging };
  }

  async function updateConfig(nextConfig = {}) {
    if (!config) return { ok: false, error: 'Translation is not running.' };
    const sourceChanged = nextConfig.sourceLang && nextConfig.sourceLang !== config.sourceLang;
    if (nextConfig.targetLang) config.targetLang = nextConfig.targetLang;
    if (sourceChanged) {
      config.sourceLang = nextConfig.sourceLang;
      openSocket();
    }
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'OFFSCREEN_START') {
      startCapture(message.config || {}).then(sendResponse);
      return true;
    }
    if (message?.type === 'OFFSCREEN_STOP') {
      stopCapture().then(sendResponse);
      return true;
    }
    if (message?.type === 'OFFSCREEN_CONFIG') {
      updateConfig(message.config).then(sendResponse);
      return true;
    }
    if (message?.type === 'OFFSCREEN_RING_START') {
      startRingtone().then(sendResponse);
      return true;
    }
    if (message?.type === 'OFFSCREEN_RING_STOP') {
      stopRingtone().then(sendResponse);
      return true;
    }
    if (message?.type === 'OFFSCREEN_PLAY_NOTIFY') {
      if (notifyTimeout) {
        clearTimeout(notifyTimeout);
      }
      playNotifyChime().then((res) => {
        notifyTimeout = setTimeout(() => {
          notifyTimeout = null;
          if (!stream && !isRinging) {
            chrome.runtime.sendMessage({ type: 'OFFSCREEN_NOTIFY_DONE' }).catch(() => {});
          }
        }, 2500);
        sendResponse(res);
      });
      return true;
    }
    if (message?.type === 'OFFSCREEN_GET_STATUS') {
      sendResponse({
        ok: true,
        translationActive: Boolean(stream),
        ringtoneActive: isRinging,
      });
      return false;
    }
    return false;
  });
})();
