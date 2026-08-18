import type { CallConfig, CallState, ServerEvent } from "../../shared/protocol";
import type { LlmProvider, ChatMessage } from "./llm";
import type { SentenceSegmenter } from "./segmenter";
import type { CallMetrics } from "./metrics";
import type { CallLogger } from "./logger";
import type { SttEvent } from "./stt";
import { BARGE_IN_CONFIRM_MS, TURN_DEBOUNCE_MS } from "./config";
import { sanitizeForSpeech } from "./sanitize";

const LLM_TIMEOUT_MS = 20000;
const RESTART_MIN_WORDS = 2; // reiniciar el LLM solo si el texto nuevo agrega más de esta cantidad de palabras

export interface OrchestratorDeps {
  llm: LlmProvider;
  tts: { speak(t: string): void; cancel(): void };
  segmenter: SentenceSegmenter;
  metrics: CallMetrics;
  logger: CallLogger;
  send: (e: ServerEvent) => void;
  turnDebounceMs?: number;
  bargeInConfirmMs?: number;
  llmTimeoutMs?: number;
}

export class CallSession {
  private _state: CallState = "listening";
  private history: ChatMessage[];
  private pendingUserText = "";
  private spokenThisTurn = "";
  private userTextForTurn = "";
  private abort: AbortController | null = null;
  private turnTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingBargeIn: ReturnType<typeof setTimeout> | null = null;
  private readonly turnDebounceMs: number;
  private readonly bargeInConfirmMs: number;
  private readonly llmTimeoutMs: number;

  constructor(private config: CallConfig, private deps: OrchestratorDeps) {
    this.history = [{ role: "system", content: config.systemPrompt }];
    this.turnDebounceMs = deps.turnDebounceMs ?? TURN_DEBOUNCE_MS;
    this.bargeInConfirmMs = deps.bargeInConfirmMs ?? BARGE_IN_CONFIRM_MS;
    this.llmTimeoutMs = deps.llmTimeoutMs ?? LLM_TIMEOUT_MS;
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
      if (this._state === "speaking" && this.pendingBargeIn && e.text.trim()) {
        this.confirmBargeIn(); // interrupción real: llegó texto, no era eco
      }
    } else if (e.kind === "final") {
      this.deps.metrics.addSttSeconds(e.durationSec);
      this.deps.metrics.markFinalArrived(e.durationSec);
      this.deps.send({ type: "final_transcript", text: e.text });
      this.deps.logger.log("final_transcript", { text: e.text });
      if (this._state === "thinking") {
        // el usuario siguió hablando mientras pensaba: reiniciar solo si el texto creció bastante
        if (this.textGrew(e.text)) {
          this.pendingUserText += (this.pendingUserText ? " " : "") + e.text;
          this.deps.logger.log("turn_restart", { added: e.text });
          this.abort?.abort();
          this.scheduleTurn();
        }
        // si no creció: se descarta del turno (el LLM ya está respondiendo)
      } else {
        this.pendingUserText += (this.pendingUserText ? " " : "") + e.text;
        this.scheduleTurn();
      }
    } else if (e.kind === "utterance_end") {
      if (this.turnTimer) {
        clearTimeout(this.turnTimer);
        this.turnTimer = null;
        this.startTurn(false);
      } else if (this._state === "listening" && this.pendingUserText.trim()) {
        this.startTurn(false);
      }
    } else if (e.kind === "speech_started") {
      this.deps.metrics.markSpeechStarted();
      if (this._state === "speaking") this.armBargeIn();
    }
  }

  private armBargeIn(): void {
    if (this.pendingBargeIn) return; // ya esperando confirmación
    this.pendingBargeIn = setTimeout(() => {
      // sin partial confirmatorio: era el eco del TTS, no cortar
      this.pendingBargeIn = null;
    }, this.bargeInConfirmMs);
  }

  private confirmBargeIn(): void {
    if (this.pendingBargeIn) { clearTimeout(this.pendingBargeIn); this.pendingBargeIn = null; }
    this.bargeIn();
  }

  private textGrew(addedText: string): boolean {
    return addedText.trim().split(/\s+/).filter(Boolean).length > RESTART_MIN_WORDS;
  }

  private scheduleTurn(): void {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = setTimeout(() => {
      this.turnTimer = null;
      if (this._state === "thinking") {
        this.startTurn(true); // hubo un abort por texto nuevo: relanzar con el texto completo
      } else if (this._state === "listening") {
        this.startTurn(false);
      }
    }, this.turnDebounceMs);
  }

  private startTurn(restart: boolean): void {
    const userText = this.pendingUserText.trim();
    if (!userText) return;
    this.pendingUserText = "";
    this.userTextForTurn = userText;
    this.abort?.abort(); // frenar un LLM previo que siga corriendo (p.ej. playback_done temprano)
    this.deps.segmenter.reset(); // turno nuevo: descarta texto residual y reactiva la primera frase corta
    if (!restart) {
      this.spokenThisTurn = "";
      this.deps.metrics.startTurn();
      this.deps.metrics.markSttFinal();
    }
    this.setState("thinking");
    this.abort = new AbortController();
    void this.runLlm(this.abort.signal);
  }

  private async runLlm(signal: AbortSignal): Promise<void> {
    const userMsg: ChatMessage = { role: "user", content: this.userTextForTurn };
    const messages = [...this.history, userMsg];
    let firstToken = true;
    const timeoutSignal = AbortSignal.timeout(this.llmTimeoutMs);
    const combined = AbortSignal.any([signal, timeoutSignal]);
    try {
      for await (const chunk of this.deps.llm.stream(messages, combined)) {
        if (combined.aborted) return;
        if (chunk.text) {
          if (firstToken) { this.deps.metrics.markLlmFirstToken(); firstToken = false; }
          const clean = sanitizeForSpeech(chunk.text);
          if (!clean.trim()) continue; // era solo markdown/emojis/links
          this.deps.send({ type: "assistant_text", text: clean });
          for (const sentence of this.deps.segmenter.feed(clean)) {
            if (combined.aborted) return; // barge-in/reinicio a mitad de chunk: no seguir hablando
            this.speakSentence(sentence);
          }
        }
        if (chunk.usage) this.deps.metrics.addLlmTokens(chunk.usage.inputTokens, chunk.usage.outputTokens);
      }
      if (combined.aborted) {
        if (timeoutSignal.aborted) this.handleLlmTimeout();
        return;
      }
      const rest = this.deps.segmenter.flush();
      if (rest) this.speakSentence(rest);
      this.deps.send({ type: "usage", usage: this.deps.metrics.usage() });
      if (this._state === "thinking") {
        // el modelo terminó sin producir ninguna frase: no quedar colgados en thinking
        this.userTextForTurn = "";
        this.deps.logger.log("llm_empty", {});
        this.setState("listening");
      }
    } catch (err) {
      if (signal.aborted) return; // cancelación normal (barge-in, colgar o reinicio)
      if (timeoutSignal.aborted) { this.handleLlmTimeout(); return; }
      const message = err instanceof Error ? err.message : String(err);
      this.deps.send({ type: "error", message });
      this.deps.logger.log("error", { message });
      this.setState("listening");
    }
  }

  private handleLlmTimeout(): void {
    const message = "La respuesta tardó demasiado";
    this.deps.send({ type: "error", message });
    this.deps.logger.log("llm_timeout", {});
    this.setState("listening");
  }

  private speakSentence(sentence: string): void {
    if (this._state === "listening") return; // turno terminado (barge-in/playback_done): no resucitar el TTS
    if (this._state === "thinking") this.setState("speaking");
    this.spokenThisTurn += (this.spokenThisTurn ? " " : "") + sentence;
    this.deps.tts.speak(sentence);
  }

  // El transporte avisa cuando el navegador terminó de reproducir la respuesta.
  handleAssistantSpoken(): void {
    if (this._state !== "speaking") return;
    this.finishTurn(false);
  }

  // Señal fuerte del cliente (VAD local): el usuario está interrumpiendo. Corta sin
  // esperar la confirmación por partial de Deepgram (que falla con el eco del TTS).
  handleUserInterrupt(): void {
    if (this._state === "speaking") this.bargeIn();
  }

  private finishTurn(interrupted: boolean): void {
    if (this.pendingBargeIn) { clearTimeout(this.pendingBargeIn); this.pendingBargeIn = null; }
    if (this.userTextForTurn) this.history.push({ role: "user", content: this.userTextForTurn });
    if (this.spokenThisTurn) this.history.push({ role: "assistant", content: this.spokenThisTurn });
    if (interrupted) this.deps.metrics.markInterrupted();
    const turn = this.deps.metrics.endTurn();
    this.deps.send({ type: "turn_metrics", metrics: turn });
    this.deps.logger.log("turn_metrics", { ...turn });
    this.userTextForTurn = "";
    this.setState("listening");
  }

  private bargeIn(): void {
    if (this.pendingBargeIn) { clearTimeout(this.pendingBargeIn); this.pendingBargeIn = null; }
    this.deps.logger.log("barge_in");
    this.abort?.abort();          // 1. cancelar el LLM
    this.deps.segmenter.reset();  // 2. descartar texto pendiente
    this.deps.tts.cancel();       // 3. frenar el TTS
    this.deps.send({ type: "clear_audio" }); // 4. vaciar la cola del navegador
    this.finishTurn(true);        // 5. historial parcial + métricas + a escuchar
  }

  end(): void {
    if (this.turnTimer) { clearTimeout(this.turnTimer); this.turnTimer = null; }
    if (this.pendingBargeIn) { clearTimeout(this.pendingBargeIn); this.pendingBargeIn = null; }
    this.abort?.abort();
    this.deps.logger.log("call_ended");
    this.deps.send({ type: "call_ended" });
  }
}
