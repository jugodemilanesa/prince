// Junta el audio del mic en frames de 2048 samples (~128 ms a 16 kHz), calcula el RMS
// (nivel 0..1, para el VAD del barge-in) y postea { pcm, level } al main thread.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let read = 0;
    while (read < channel.length) {
      const n = Math.min(channel.length - read, this.buffer.length - this.offset);
      this.buffer.set(channel.subarray(read, read + n), this.offset);
      this.offset += n; read += n;
      if (this.offset === this.buffer.length) {
        let sum = 0;
        for (let i = 0; i < this.buffer.length; i++) sum += this.buffer[i] * this.buffer[i];
        const level = Math.min(1, Math.sqrt(sum / this.buffer.length));
        this.port.postMessage({ pcm: this.buffer.slice(0), level });
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("capture-processor", CaptureProcessor);
