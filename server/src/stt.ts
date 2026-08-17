import { STT_SAMPLE_RATE } from "./config";

export type SttEvent =
  | { kind: "partial"; text: string }
  | { kind: "final"; text: string; durationSec: number }
  | { kind: "speech_started" }
  | { kind: "utterance_end" };

export function parseDeepgramMessage(raw: string): SttEvent | null {
  const msg = JSON.parse(raw);
  if (msg.type === "SpeechStarted") return { kind: "speech_started" };
  if (msg.type === "UtteranceEnd") return { kind: "utterance_end" };
  if (msg.type === "Results") {
    const text: string = msg.channel?.alternatives?.[0]?.transcript ?? "";
    if (text.trim() === "") return null;
    return msg.is_final
      ? { kind: "final", text, durationSec: msg.duration ?? 0 }
      : { kind: "partial", text };
  }
  return null;
}

const KEEPALIVE_MS = 8000;

export class DeepgramStt {
  private ws: WebSocket;
  private keepalive: ReturnType<typeof setInterval>;

  constructor(private opts: {
    apiKey: string;
    utteranceEndMs: number;
    onEvent: (e: SttEvent) => void;
    onError: (msg: string) => void;
  }) {
    const params = new URLSearchParams({
      model: "nova-3",
      language: "es",
      encoding: "linear16",
      sample_rate: String(STT_SAMPLE_RATE),
      channels: "1",
      interim_results: "true",
      vad_events: "true",
      endpointing: "300",
      // Deepgram exige un mínimo de 1000 ms para utterance_end_ms (HTTP 400 si es menor)
      utterance_end_ms: String(Math.max(1000, opts.utteranceEndMs)),
    });
    this.ws = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: { Authorization: `Token ${opts.apiKey}` },
    });
    this.ws.onmessage = (ev) => {
      const parsed = parseDeepgramMessage(String(ev.data));
      if (parsed) opts.onEvent(parsed);
    };
    this.ws.onerror = () => opts.onError("Conexión STT (Deepgram) falló");
    this.keepalive = setInterval(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "KeepAlive" }));
    }, KEEPALIVE_MS);
  }

  sendAudio(chunk: Uint8Array): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(chunk);
  }

  close(): void {
    clearInterval(this.keepalive);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "CloseStream" }));
    this.ws.close();
  }
}
