/** Downmixes tab audio to mono PCM16 at 16 kHz and passes original audio through. */
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.ratio = sampleRate / this.targetRate;
    this.sourceFrames = 0;
    this.bucketSum = 0;
    this.bucketCount = 0;
    this.chunkPeak = 0;
    this.pcmChunk = [];
    this.chunkSamples = 1600; // 100 ms at 16 kHz; below Sarvam's frame limit.
  }

  emitChunk() {
    if (!this.pcmChunk.length) return;
    const pcm = new Int16Array(this.pcmChunk);
    const bytes = new Uint8Array(pcm.buffer);
    let binary = '';
    const step = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += step) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + step, bytes.length)));
    }
    const active = this.chunkPeak > 0.0025;
    this.port.postMessage({ type: 'PCM_CHUNK', data: btoa(binary), active });
    this.pcmChunk = [];
    this.chunkPeak = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input?.length || !input[0]?.length) return true;

    const frames = input[0].length;
    // Pass every input channel to the output so capturing audio does not mute playback.
    for (let channel = 0; channel < output.length; channel += 1) {
      const sourceChannel = input[Math.min(channel, input.length - 1)];
      if (sourceChannel) output[channel].set(sourceChannel);
      else output[channel].fill(0);
    }

    for (let frame = 0; frame < frames; frame += 1) {
      let mono = 0;
      for (let channel = 0; channel < input.length; channel += 1) mono += input[channel][frame] || 0;
      mono /= input.length;
      const absMono = Math.abs(mono);
      if (absMono > this.chunkPeak) this.chunkPeak = absMono;
      this.bucketSum += mono;
      this.bucketCount += 1;
      this.sourceFrames += 1;

      if (this.sourceFrames + 1e-6 >= this.ratio) {
        const average = this.bucketSum / this.bucketCount;
        const sample = Math.max(-1, Math.min(1, average));
        this.pcmChunk.push(sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff));
        this.sourceFrames -= this.ratio;
        this.bucketSum = 0;
        this.bucketCount = 0;
        if (this.pcmChunk.length >= this.chunkSamples) this.emitChunk();
      }
    }
    return true;
  }
}

registerProcessor('pcm-processor', PCMProcessor);
