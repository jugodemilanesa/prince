// VAD del barge-in: detecta si el usuario está hablando mientras la IA reproduce audio.
// La voz del usuario llega al mic más fuerte que el eco del TTS; se mantiene un baseline
// adaptativo del nivel de eco y se confirma "voz" cuando el nivel lo supera de forma sostenida.
export interface VadOptions {
  margin?: number;        // cuánto debe superar el nivel al baseline para ser "voz"
  floor?: number;         // nivel absoluto mínimo para considerar "voz"
  confirmFrames?: number; // frames consecutivos por encima del umbral para confirmar
  warmupFrames?: number;  // frames iniciales de `aiSpeaking` para que el baseline capture el eco
  baselineAlpha?: number; // suavizado del baseline (0..1)
}

export class VoiceDetector {
  private baseline = 0;
  private consecutive = 0;
  private seen = 0;

  constructor(private opts: VadOptions = {}) {}

  update(level: number, aiSpeaking: boolean): boolean {
    const { margin = 0.06, floor = 0.02, confirmFrames = 2, warmupFrames = 4, baselineAlpha = 0.15 } = this.opts;
    if (!aiSpeaking) {
      this.consecutive = 0;
      this.seen = 0;
      return false;
    }
    this.seen++;
    // warmup: capturar el pico del eco para que el baseline no quede por debajo del nivel
    if (this.seen <= warmupFrames) {
      this.baseline = Math.max(this.baseline, level);
      this.consecutive = 0;
      return false;
    }
    const threshold = Math.max(this.baseline + margin, floor);
    if (level > threshold) {
      this.consecutive++;
      if (this.consecutive >= confirmFrames) return true;
    } else {
      this.consecutive = 0;
      this.baseline += baselineAlpha * (level - this.baseline);
    }
    return false;
  }
}
