import { int16ToFloat32 } from "./pcm";

// Cola de reproducción sobre Web Audio: agenda cada chunk a continuación del anterior
// y soporta vaciado inmediato (barge-in). Crear/resumir el AudioContext requiere un
// gesto del usuario (autoplay policy): llamar resume() desde el click de "llamar".
export class AudioQueuePlayer {
  private ctx: AudioContext;
  private nextStart = 0;
  private sources = new Set<AudioBufferSourceNode>();
  onDrained: (() => void) | null = null;

  constructor(private sampleRate = 24000) {
    this.ctx = new AudioContext();
  }

  async resume(): Promise<void> {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  enqueue(chunk: ArrayBuffer): void {
    const float = int16ToFloat32(new Int16Array(chunk));
    const buffer = this.ctx.createBuffer(1, float.length, this.sampleRate);
    buffer.copyToChannel(float, 0);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const startAt = Math.max(this.ctx.currentTime, this.nextStart);
    source.start(startAt);
    this.nextStart = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.onDrained?.();
    };
  }

  clear(): void {
    for (const s of this.sources) { s.onended = null; try { s.stop(); } catch {} }
    this.sources.clear();
    this.nextStart = 0;
  }

  close(): void { this.clear(); void this.ctx.close(); }
}
