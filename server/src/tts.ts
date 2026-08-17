import { TTS_SAMPLE_RATE } from "./config";

export class DeepgramTts {
  private ws: WebSocket;
  private discarding = false;
  charsSent = 0;

  constructor(private opts: {
    apiKey: string;
    voice: string;
    onAudio: (chunk: Uint8Array) => void;
    onError: (msg: string) => void;
    wsFactory?: (url: string, init: { headers: Record<string, string> }) => WebSocket;
  }) {
    const url = `wss://api.deepgram.com/v1/speak?model=${opts.voice}&encoding=linear16&sample_rate=${TTS_SAMPLE_RATE}`;
    const factory = opts.wsFactory ?? ((u, init) => new WebSocket(u, init as never));
    this.ws = factory(url, { headers: { Authorization: `Token ${opts.apiKey}` } });
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === "string") return; // mensajes de control (Metadata, Flushed)
      if (this.discarding) return;
      this.opts.onAudio(new Uint8Array(ev.data as ArrayBuffer));
    };
    this.ws.onerror = () => opts.onError("Conexión TTS (Deepgram) falló");
  }

  speak(text: string): void {
    this.discarding = false;
    this.charsSent += text.length;
    this.ws.send(JSON.stringify({ type: "Speak", text }));
    this.ws.send(JSON.stringify({ type: "Flush" }));
  }

  cancel(): void {
    this.discarding = true;
    this.ws.send(JSON.stringify({ type: "Clear" }));
  }

  close(): void {
    this.ws.close();
  }
}
