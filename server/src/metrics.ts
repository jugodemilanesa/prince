import type { TurnMetrics, UsageSnapshot } from "../../shared/protocol";
import type { PRICING } from "./config";

export class CallMetrics {
  private turnIndex = -1;
  private turnStart = 0;
  private speechStartedAt = 0;
  private pendingFinalAt = 0;
  private pendingSilenceTail = 0;
  private current: (Omit<TurnMetrics, "turnIndex"> & { finalArrivedAt: number }) = this.blank();
  private sttSeconds = 0;
  private llmIn = 0;
  private llmOut = 0;
  private ttsChars = 0;

  constructor(private pricing: typeof PRICING, private now: () => number = Date.now) {}

  private blank() {
    return { silenceTailMs: 0, sttFinalMs: 0, llmFirstTokenMs: 0, ttsFirstAudioMs: 0, interrupted: false, finalArrivedAt: 0 };
  }

  // El turno se referencia desde la llegada de la transcripción final del STT.
  markSpeechStarted(): void {
    this.speechStartedAt = this.now();
  }

  // Basa el turno en la llegada del final y estima la cola de silencio
  // como final − (speech_started + duración del audio hablado).
  markFinalArrived(durationSec: number): void {
    this.pendingFinalAt = this.now();
    if (this.speechStartedAt) {
      const endOfSpeech = this.speechStartedAt + durationSec * 1000;
      this.pendingSilenceTail = Math.max(0, Math.round(this.now() - endOfSpeech));
    }
  }

  startTurn(): void {
    this.turnIndex++;
    this.turnStart = this.now();
    this.current = { ...this.blank(), silenceTailMs: this.pendingSilenceTail, finalArrivedAt: this.pendingFinalAt || this.turnStart };
  }
  markSttFinal(): void { this.current.sttFinalMs = Math.max(0, this.now() - this.current.finalArrivedAt); }
  markLlmFirstToken(): void { this.current.llmFirstTokenMs = Math.max(0, this.now() - this.current.finalArrivedAt); }
  markTtsFirstAudio(): void { this.current.ttsFirstAudioMs = Math.max(0, this.now() - this.current.finalArrivedAt); }
  markInterrupted(): void { this.current.interrupted = true; }

  endTurn(): TurnMetrics {
    const { finalArrivedAt: _final, ...metrics } = this.current;
    return { turnIndex: this.turnIndex, ...metrics };
  }

  addSttSeconds(s: number): void { this.sttSeconds += s; }
  addLlmTokens(input: number, output: number): void { this.llmIn += input; this.llmOut += output; }
  addTtsChars(n: number): void { this.ttsChars += n; }

  usage(): UsageSnapshot {
    const cost =
      (this.sttSeconds / 60) * this.pricing.sttPerMinute +
      (this.llmIn / 1_000_000) * this.pricing.llmInputPerMTokens +
      (this.llmOut / 1_000_000) * this.pricing.llmOutputPerMTokens +
      (this.ttsChars / 1000) * this.pricing.ttsPer1kChars;
    return {
      sttSeconds: this.sttSeconds,
      llmInputTokens: this.llmIn,
      llmOutputTokens: this.llmOut,
      ttsChars: this.ttsChars,
      estimatedCostUsd: Number(cost.toFixed(4)),
    };
  }
}
