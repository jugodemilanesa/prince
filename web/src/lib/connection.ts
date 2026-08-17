import type { CallConfig, ServerEvent } from "../../../shared/protocol";
import { startCapture } from "./capture";
import { AudioQueuePlayer } from "./player";
import { callState, transcript, turns, usage, lastError, type TranscriptEntry } from "./stores";

const WS_URL = "ws://localhost:3001/ws";

export class CallConnection {
  private ws: WebSocket | null = null;
  private stopCapture: (() => void) | null = null;
  private player: AudioQueuePlayer | null = null;

  async start(config: CallConfig): Promise<void> {
    this.player = new AudioQueuePlayer();
    await this.player.resume(); // dentro del gesto de click
    this.player.onDrained = () => this.ws?.send(JSON.stringify({ type: "playback_done" }));

    this.ws = new WebSocket(WS_URL);
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = async () => {
      this.ws!.send(JSON.stringify({ type: "start_call", config }));
      this.stopCapture = await startCapture((frame) => {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(frame);
      });
    };
    this.ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) { this.player?.enqueue(ev.data); return; }
      this.handleEvent(JSON.parse(ev.data) as ServerEvent);
    };
    this.ws.onerror = () => lastError.set("Se cayó la conexión con el servidor");
    this.ws.onclose = () => this.cleanup();
  }

  private handleEvent(e: ServerEvent): void {
    if (e.type === "state") callState.set(e.state);
    else if (e.type === "partial_transcript")
      transcript.update((t) => upsertPartial(t, { who: "user", text: e.text, partial: true }));
    else if (e.type === "final_transcript")
      transcript.update((t) => [...dropPartial(t, "user"), { who: "user", text: e.text, partial: false }]);
    else if (e.type === "assistant_text")
      transcript.update((t) => appendAi(t, e.text));
    else if (e.type === "clear_audio") this.player?.clear();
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
    callState.set("idle");
  }
}

function upsertPartial(list: TranscriptEntry[], entry: TranscriptEntry & { who: "user"; partial: true }): TranscriptEntry[] {
  const rest = dropPartial(list, "user");
  return [...rest, entry];
}
function dropPartial(list: TranscriptEntry[], who: "user" | "ai"): TranscriptEntry[] {
  return list.filter((e) => !(e.who === who && e.partial));
}
function appendAi(list: TranscriptEntry[], text: string): TranscriptEntry[] {
  const last = list.at(-1);
  if (last?.who === "ai") return [...list.slice(0, -1), { ...last, text: last.text + text }];
  return [...list, { who: "ai" as const, text, partial: false }];
}
