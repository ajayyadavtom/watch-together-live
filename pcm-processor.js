/**
 * WatchTogether Live — AudioWorklet PCM Processor
 * Consumes the captured tab audio, resamples it to 16kHz mono, converts it to
 * linear16 (Int16) PCM, and posts ~100ms chunks to the offscreen document so
 * they can be base64-encoded and streamed to the Sarvam realtime WebSocket.
 *
 * The AudioContext is normally created with sampleRate=16000 (ratio 1), but
 * this processor also resamples itself if the context fell back to the
 * device's native rate.
 */

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 1600; // ~100ms of audio at 16kHz

class WtPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_SAMPLE_RATE;
    this.frac = 0; // fractional read position inside the current block
    this.prev = 0; // last sample of the previous block (for interpolation)
    this.outBuffer = [];
    this.running = false;

    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (data.command === 'start') {
        this.running = true;
      } else if (data.command === 'stop') {
        this.running = false;
        this.outBuffer.length = 0;
      }
    };
  }

  process(inputs) {
    if (!this.running) {
      return true;
    }

    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    // Downmix to mono by taking the first channel of the tab audio.
    const channel = input[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    const blockLength = channel.length;
    let pos = this.frac;

    while (pos < blockLength) {
      const index = Math.floor(pos);
      const t = pos - index;
      const s0 = index === 0 ? this.prev : channel[index - 1];
      const s1 = channel[index];
      // Linear interpolation between neighbouring input samples. When t is
      // exactly 0 (16kHz context, ratio = 1) this passes s1 through untouched.
      const sample = t === 0 ? s1 : s0 + (s1 - s0) * t;
      this.outBuffer.push(sample);
      pos += this.ratio;
    }

    this.frac = pos - blockLength;
    this.prev = channel[blockLength - 1];

    // Emit full ~100ms chunks as Int16 (linear16) PCM buffers.
    while (this.outBuffer.length >= CHUNK_SAMPLES) {
      const chunk = this.outBuffer.splice(0, CHUNK_SAMPLES);
      const int16 = new Int16Array(chunk.length);
      for (let i = 0; i < chunk.length; i += 1) {
        let s = chunk[i];
        if (s < -1) {
          s = -1;
        } else if (s > 1) {
          s = 1;
        }
        int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      this.port.postMessage({ pcm: int16.buffer, sampleRate: TARGET_SAMPLE_RATE }, [int16.buffer]);
    }

    return true;
  }
}

registerProcessor('wt-pcm-processor', WtPcmProcessor);
