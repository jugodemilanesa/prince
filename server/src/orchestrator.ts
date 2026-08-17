import type { CallConfig, CallState, ServerEvent } from "../../shared/protocol";
import type { LlmProvider, ChatMessage } from "./llm";
import type { SentenceSegmenter } from "./segmenter";
import type { CallMetrics } from "./metrics";
import type { CallLogger } from "./logger";
import type { SttEvent } from "./stt";

export interface OrchestratorDeps {
  llm: LlmProvider;
  tts: { speak(t: string): void; cancel(): void };
  segmenter: SentenceSegmenter;
  metrics: CallMetrics;
  logger: CallLogger;
  send: (e: ServerEvent) => void;
}

export class CallSession {
  private _state: CallState = "listening";
  private history: ChatMessage[];
  private pendingUserText = "";
  private spokenThisTurn = "";
  private abort: AbortController | null = null;

  constructor(private config: CallConfig, private deps: OrchestratorDeps) {
    this.history = [{ role: "system", content: config.systemPrompt }];
    this.setState("listening");
  }

  get state(): CallState { return this._state; }

  private setState(s: CallState): void {
    this._state = s;
    this.deps.send({ type: "state", state: s });
    this.deps.logger.log("state", { state: s });
  }

  handleSttEvent(e: SttEvent): void {
    if (e.kind === "partial") {
      this.deps.send({ type: "partial_transcript", text: e.text });
    } else if (e.kind === "final") {
      this.pendingUserText += (this.pendingUserText ? " " : "") + e.text;
      this.deps.metrics.addSttSeconds(e.durationSec);
      this.deps.send({ type: "final_transcript", text: e.text });
      this.deps.logger.log("final_transcript", { text: e.text });
    } else if (e.kind === "utterance_end") {
      if (this._state === "listening" && this.pendingUserText.trim()) this.startTurn();
    } else if (e.kind === "speech_started") {
      if (this._state === "speaking") this.bargeIn(); // implementado en Task 9
    }
  }

  private startTurn(): void {
    const userText = this.pendingUserText.trim();
    this.pendingUserText = "";
    this.spokenThisTurn = "";
    this.history.push({ role: "user", content: userText });
    this.deps.metrics.startTurn();
    this.deps.metrics.markSttFinal();
    this.setState("thinking");
    this.abort = new AbortController();
    void this.runLlm(this.abort.signal);
  }

  private async runLlm(signal: AbortSignal): Promise<void> {
    let firstToken = true;
    try {
      for await (const chunk of this.deps.llm.stream(this.history, signal)) {
        if (signal.aborted) return;
        if (chunk.text) {
          if (firstToken) { this.deps.metrics.markLlmFirstToken(); firstToken = false; }
          this.deps.send({ type: "assistant_text", text: chunk.text });
          for (const sentence of this.deps.segmenter.feed(chunk.text)) this.speakSentence(sentence);
        }
        if (chunk.usage) this.deps.metrics.addLlmTokens(chunk.usage.inputTokens, chunk.usage.outputTokens);
      }
      const rest = this.deps.segmenter.flush();
      if (rest) this.speakSentence(rest);
      this.deps.send({ type: "usage", usage: this.deps.metrics.usage() });
    } catch (err) {
      if (signal.aborted) return; // cancelación normal (barge-in o colgar), no es error
      const message = err instanceof Error ? err.message : String(err);
      this.deps.send({ type: "error", message });
      this.deps.logger.log("error", { message });
      this.setState("listening");
    }
  }

  private speakSentence(sentence: string): void {
    if (this._state === "thinking") this.setState("speaking");
    this.spokenThisTurn += (this.spokenThisTurn ? " " : "") + sentence;
    this.deps.tts.speak(sentence);
  }

  // El transporte avisa cuando el navegador terminó de reproducir la respuesta.
  handleAssistantSpoken(): void {
    if (this._state !== "speaking") return;
    this.finishTurn(false);
  }

  private finishTurn(interrupted: boolean): void {
    if (this.spokenThisTurn) this.history.push({ role: "assistant", content: this.spokenThisTurn });
    if (interrupted) this.deps.metrics.markInterrupted();
    const turn = this.deps.metrics.endTurn();
    this.deps.send({ type: "turn_metrics", metrics: turn });
    this.deps.logger.log("turn_metrics", { ...turn });
    this.setState("listening");
  }

  private bargeIn(): void {
    this.deps.logger.log("barge_in");
    this.abort?.abort();          // 1. cancelar el LLM
    this.deps.segmenter.reset();  // 2. descartar texto pendiente
    this.deps.tts.cancel();       // 3. frenar el TTS
    this.deps.send({ type: "clear_audio" }); // 4. vaciar la cola del navegador
    this.finishTurn(true);        // 5. historial parcial + métricas + a escuchar
  }

  end(): void {
    this.abort?.abort();
    this.deps.logger.log("call_ended");
    this.deps.send({ type: "call_ended" });
  }
}
