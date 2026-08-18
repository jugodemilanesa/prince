import { writable, type Writable } from "svelte/store";
import type { CallState, TurnMetrics, UsageSnapshot, CallConfig } from "../../../shared/protocol";

export type TranscriptEntry = { who: "user" | "ai"; text: string; partial: boolean };

export const callState: Writable<CallState | "idle"> = writable("idle");
export const transcript: Writable<TranscriptEntry[]> = writable([]);
export const turns: Writable<TurnMetrics[]> = writable([]);
export const usage: Writable<UsageSnapshot | null> = writable(null);
export const lastError: Writable<string | null> = writable(null);
export const callConfig: Writable<CallConfig> = writable({
  systemPrompt:
    "Sos un asistente de voz argentino, amable y conciso. Respondés en frases cortas y naturales, como en una llamada telefónica. Arrancá tu respuesta con una frase muy corta (de 1 a 4 palabras) y recién después desarrollá el resto. Respondé en prosa, sin markdown, listas, enlaces ni emojis.",
  voice: "aura-2-celeste-es",
  utteranceEndMs: 1000,
});
