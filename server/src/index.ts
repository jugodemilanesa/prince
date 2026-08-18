import type { ClientMessage, ServerEvent } from "../../shared/protocol";
import { DEFAULT_CALL_CONFIG, PRICING, loadEnv } from "./config";
import { CallLogger } from "./logger";
import { CallMetrics } from "./metrics";
import { GroqLlm } from "./llm";
import { DeepgramStt } from "./stt";
import { DeepgramTts } from "./tts";
import { SentenceSegmenter } from "./segmenter";
import { CallSession } from "./orchestrator";

const env = loadEnv();

type Live = {
  session: CallSession;
  stt: DeepgramStt;
  tts: DeepgramTts;
  metrics: CallMetrics;
  logger: CallLogger;
  firstAudioOfTurn: boolean;
};

const calls = new Map<object, Live>(); // una llamada viva por conexión WS

Bun.serve<undefined>({
  port: 3001,
  fetch(req, server) {
    if (new URL(req.url).pathname === "/ws" && server.upgrade(req)) return;
    return new Response("prince server ok");
  },
  websocket: {
    message(ws, data) {
      const live = calls.get(ws);
      if (typeof data !== "string") {
        live?.stt.sendAudio(new Uint8Array(data)); // audio del mic
        return;
      }
      const msg = JSON.parse(data) as ClientMessage;
      if (msg.type === "start_call") startCall(ws, msg.config);
      if (msg.type === "end_call") endCall(ws);
      if (msg.type === "playback_done") live?.session.handleAssistantSpoken();
      if (msg.type === "interrupt") live?.session.handleUserInterrupt();
    },
    close(ws) { endCall(ws); },
  },
});

function startCall(ws: { send(d: string | Uint8Array): void }, config = DEFAULT_CALL_CONFIG) {
  const callId = new Date().toISOString().replace(/[:.]/g, "-");
  const logger = new CallLogger("logs", callId);
  const metrics = new CallMetrics(PRICING);
  const send = (e: ServerEvent) => {
    if (e.type === "state" && e.state === "thinking") {
      // el primer audio del TTS de este turno se marca contra la misma base que el resto de las métricas
      const live = calls.get(ws);
      if (live) live.firstAudioOfTurn = true;
    }
    ws.send(JSON.stringify(e));
  };

  const tts = new DeepgramTts({
    apiKey: env.deepgramKey,
    voice: config.voice,
    onAudio: (chunk) => {
      const live = calls.get(ws);
      if (live?.firstAudioOfTurn) { metrics.markTtsFirstAudio(); live.firstAudioOfTurn = false; }
      ws.send(chunk); // binario directo al navegador
    },
    onError: (m) => send({ type: "error", message: m }),
  });

  const session = new CallSession(config, {
    llm: new GroqLlm({ apiKey: env.groqKey }),
    tts: {
      speak: (t) => { tts.speak(t); metrics.addTtsChars(t.length); },
      cancel: () => tts.cancel(),
    },
    segmenter: new SentenceSegmenter(),
    metrics, logger, send,
  });

  const stt = new DeepgramStt({
    apiKey: env.deepgramKey,
    utteranceEndMs: config.utteranceEndMs,
    onEvent: (e) => {
      // log completo de eventos del STT para diagnosticar barge-in / finals vacíos
      if (e.kind === "final" || e.kind === "partial") {
        logger.log("stt_event", { kind: e.kind, text: e.text, ...(e.kind === "final" ? { durationSec: e.durationSec } : {}) });
      } else {
        logger.log("stt_event", { kind: e.kind });
      }
      session.handleSttEvent(e);
    },
    onError: (m) => send({ type: "error", message: m }),
  });

  calls.set(ws, { session, stt, tts, metrics, logger, firstAudioOfTurn: false });
  logger.log("call_started", { config });
}

function endCall(ws: object) {
  const live = calls.get(ws);
  if (!live) return;
  calls.delete(ws);
  live.session.end();
  live.stt.close();
  live.tts.close();
  const usage = live.metrics.usage();
  live.logger.writeSummary({ ...usage });
}
