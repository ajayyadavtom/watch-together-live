/**
 * WatchTogether Live — PCM Worklet Processor
 * Downsamples incoming PCM to 16 kHz mono linear16 and emits base64 chunks.
 * The offscreen.js bridges these chunks to the Sarvam STT WebSocket as base64.
 */
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sampleRate = 16000;
    this.channelCount = 1;
    this.inputBuffer = null;
    this.outputBuffer = null;
    this.frameCount = 0;
  }

  static get parameterDescriptors() {
    return [];
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    const sampleRate = this.sampleRate;
    const frameCount = input[0].length;

    if (!this.inputBuffer) {
      this.inputBuffer = new Float32Array(frameCount);
    }
    this.inputBuffer.set(input[0]);

    // Simple downsampling: average blocks to target sample rate.
    // For real production use an anti-alias filter + decimation; here we use a basic ratio.
    const ratio = (navigator.sampleRate || 48000) / sampleRate;
    const outLen = Math.floor(frameCount / ratio);
    if (!this.outputBuffer || this.outputBuffer.length < outLen) {
      this.outputBuffer = new Float32Array(outLen);
    }

    let outIdx = 0;
    const blockSize = Math.ceil(ratio);
    for (let i = 0; i < frameCount; i += blockSize) {
      let sum = 0;
      let count = 0;
      for (let j = i; j < Math.min(i + blockSize, frameCount); j++) {
        sum += this.inputBuffer[j] || 0;
        count++;
      }
      this.outputBuffer[outIdx] = sum / count;
      outIdx++;
    }

    // Convert to 16-bit linear PCM (Int16Array)
    const int16 = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const clamped = Math.max(-1, Math.min(1, this.outputBuffer[i]));
      int16[i] = clamped * 0x7fff;
    }

    // Emit base64 chunk to parent via postMessage (Worklet -> Offscreen bridge)
    // Note: Worklet postMessage is async; offscreen.js listens via onmessage.
    const byteArray = new Uint8Array(int16.buffer);
    const base64 = btoa(String.fromCharCode(...byteArray));
    this.port.postMessage({ type: 'PCM_CHUNK', data: base64, sampleRate, channelCount: 1 });

    // Write downsampled mono to output (so AudioContext.destination plays it)
    if (output && output[0]) {
      output[0].set(this.outputBuffer.slice(0, Math.min(outLen, output[0].length)));
    }

    this.frameCount += frameCount;
    return true; // Continue processing
  }
}

registerProcessor('pcm-processor', PCMProcessor);
