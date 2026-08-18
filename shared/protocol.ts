export type CallState = "idle" | "listening" | "thinking" | "speaking";

export interface CallConfig {
  systemPrompt: string;
  voice: string;          // id de voz Deepgram Aura, ej. "aura-2-celeste-es"
  utteranceEndMs: number; // umbral de fin de turno del STT
}

export interface TurnMetrics {
  turnIndex: number;
  silenceTailMs: number;       // fin de habla estimado → transcripción final
  sttFinalMs: number;          // transcripción final → kick del LLM (≈ debounce)
  llmFirstTokenMs: number;     // transcripción final → primer token del LLM
  ttsFirstAudioMs: number;     // transcripción final → primer chunk de audio enviado
  interrupted: boolean;
}

export interface UsageSnapshot {
  sttSeconds: number;
  llmInputTokens: number;
  llmOutputTokens: number;
  ttsChars: number;
  estimatedCostUsd: number;
}

export type ServerEvent =
  | { type: "state"; state: CallState }
  | { type: "partial_transcript"; text: string }
  | { type: "final_transcript"; text: string }
  | { type: "assistant_text"; text: string }
  | { type: "clear_audio" }
  | { type: "turn_metrics"; metrics: TurnMetrics }
  | { type: "usage"; usage: UsageSnapshot }
  | { type: "call_ended" }
  | { type: "error"; message: string };

export type ClientMessage =
  | { type: "start_call"; config: CallConfig }
  | { type: "end_call" }
  | { type: "playback_done" }
  | { type: "interrupt" }; // el cliente detectó (VAD local) que el usuario interrumpe
