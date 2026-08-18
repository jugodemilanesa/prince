import type { CallConfig, ClientMessage, ServerEvent } from "../../../shared/protocol";
import { startCapture } from "./capture";
import { AudioQueuePlayer } from "./player";
import { callState, transcript, turns, usage, lastError } from "./stores";
import { appendAi, dropPartial, upsertPartial } from "./transcript";
import { VoiceDetector } from "./vad";

const WS_URL = "ws://localhost:3001/ws";

export class CallConnection {
  private ws: WebSocket | null = null;
  private stopCapture: (() => void) | null = null;
  private player: AudioQueuePlayer | null = null;
  private vad = new VoiceDetector();
  private aiSpeaking = false;
  private interruptSent = false;

  async start(config: CallConfig): Promise<void> {
    this.player = new AudioQueuePlayer();
    await this.player.resume(); // dentro del gesto de click
    this.player.onDrained = () => {
      this.aiSpeaking = false;
      this.ws?.send(JSON.stringify({ type: "playback_done" }));
    };

    this.ws = new WebSocket(WS_URL);
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = async () => {
      this.ws!.send(JSON.stringify({ type: "start_call", config }));
      this.stopCapture = await startCapture((frame) => {
        if (this.ws?.readyState !== WebSocket.OPEN) return;
        const voiced = this.vad.update(frame.level, this.aiSpeaking);
        if (this.aiSpeaking && voiced && !this.interruptSent) {
          this.send({ type: "interrupt" });
          this.interruptSent = true;
        }
        // gating: mientras la IA habla y el usuario no habla, mandar silencio para
        // no alimentar el eco del TTS a Deepgram (evita auto-barge-in y transcripción falsa).
        if (this.aiSpeaking && !voiced) {
          this.ws.send(new Uint8Array(frame.pcm.byteLength));
          return;
        }
        this.ws.send(frame.pcm);
      });
    };
    this.ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.aiSpeaking = true;
        this.interruptSent = false;
        this.player?.enqueue(ev.data);
        return;
      }
      this.handleEvent(JSON.parse(ev.data) as ServerEvent);
    };
    this.ws.onerror = () => lastError.set("Se cayó la conexión con el servidor");
    this.ws.onclose = () => this.cleanup();
  }

  private send(msg: ClientMessage): void {
    this.ws?.send(JSON.stringify(msg));
  }

  private handleEvent(e: ServerEvent): void {
    if (e.type === "state") callState.set(e.state);
    else if (e.type === "partial_transcript")
      transcript.update((t) => upsertPartial(t, { who: "user", text: e.text, partial: true }));
    else if (e.type === "final_transcript")
      transcript.update((t) => [...dropPartial(t, "user"), { who: "user", text: e.text, partial: false }]);
    else if (e.type === "assistant_text")
      transcript.update((t) => appendAi(t, e.text));
    else if (e.type === "clear_audio") { this.aiSpeaking = false; this.player?.clear(); }
    else if (e.type === "turn_metrics") turns.update((x) => [...x, e.metrics]);
    else if (e.type === "usage") usage.set(e.usage);
    else if (e.type === "error") lastError.set(e.message);
    else if (e.type === "call_ended") this.cleanup();
  }

  hangUp(): void {
    this.ws?.send(JSON.stringify({ type: "end_call" }));
    this.ws?.close();
    this.cleanup();
  }

  private cleanup(): void {
    this.stopCapture?.(); this.stopCapture = null;
    this.player?.close(); this.player = null;
    this.ws = null;
    this.aiSpeaking = false;
    this.interruptSent = false;
    callState.set("idle");
  }
}
