import type { TurnMetrics, UsageSnapshot } from "../../shared/protocol";
import type { PRICING } from "./config";

export class CallMetrics {
  private turnIndex = -1;
  private turnStart = 0;
  private current: Omit<TurnMetrics, "turnIndex"> = this.blank();
  private sttSeconds = 0;
  private llmIn = 0;
  private llmOut = 0;
  private ttsChars = 0;

  constructor(private pricing: typeof PRICING, private now: () => number = Date.now) {}

  private blank() {
    return { sttFinalMs: 0, llmFirstTokenMs: 0, ttsFirstAudioMs: 0, interrupted: false };
  }

  startTurn(): void {
    this.turnIndex++;
    this.turnStart = this.now();
    this.current = this.blank();
  }
  markSttFinal(): void { this.current.sttFinalMs = this.now() - this.turnStart; }
  markLlmFirstToken(): void { this.current.llmFirstTokenMs = this.now() - this.turnStart; }
  markTtsFirstAudio(): void { this.current.ttsFirstAudioMs = this.now() - this.turnStart; }
  markInterrupted(): void { this.current.interrupted = true; }

  endTurn(): TurnMetrics {
    return { turnIndex: this.turnIndex, ...this.current };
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
