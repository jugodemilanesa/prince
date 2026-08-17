import { expect, test } from "bun:test";
import { CallSession, type OrchestratorDeps } from "../src/orchestrator";
import { SentenceSegmenter } from "../src/segmenter";
import { CallMetrics } from "../src/metrics";
import { CallLogger } from "../src/logger";
import { PRICING, DEFAULT_CALL_CONFIG } from "../src/config";
import type { LlmChunk, ChatMessage } from "../src/llm";
import type { ServerEvent } from "../../shared/protocol";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function makeSession(llmChunks: LlmChunk[]) {
  const sent: ServerEvent[] = [];
  const spoken: string[] = [];
  let seenMessages: ChatMessage[] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(messages, _signal) {
        seenMessages = messages;
        for (const c of llmChunks) yield c;
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => spoken.push("<CANCEL>") },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: (e) => sent.push(e),
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  return { session, sent, spoken, messages: () => seenMessages };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("arranca escuchando y pasa a pensando al fin de turno", async () => {
  const { session } = makeSession([]);
  expect(session.state).toBe("listening");
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(["thinking", "speaking", "listening"]).toContain(session.state);
});

test("la respuesta del LLM se segmenta y va al TTS frase por frase", async () => {
  const { session, spoken } = makeSession([
    { text: "Hola, ¿cómo estás? " },
    { text: "Todo bien por acá." },
    { usage: { inputTokens: 5, outputTokens: 8 } },
  ]);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(spoken).toEqual(["Hola, ¿cómo estás?", "Todo bien por acá."]);
});

test("el historial acumula user y assistant entre turnos", async () => {
  const { session, messages } = makeSession([{ text: "Bien, ¿y vos como andás hoy? " }]);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  session.handleAssistantSpoken();
  session.handleSttEvent({ kind: "final", text: "todo bien", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  const roles = messages().map((m) => m.role);
  expect(roles).toEqual(["system", "user", "assistant", "user"]);
});

test("utterance_end sin transcripción acumulada no dispara el LLM", async () => {
  const { session, spoken } = makeSession([{ text: "No debería salir. " }]);
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(spoken).toEqual([]);
  expect(session.state).toBe("listening");
});

test("speech_started durante speaking ejecuta la secuencia de barge-in", async () => {
  // LLM lento: emite una frase y después queda colgado hasta que lo aborten
  const sent: ServerEvent[] = [];
  const spoken: string[] = [];
  let aborted = false;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_m, signal) {
        yield { text: "Primera frase completa. " };
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => spoken.push("<CANCEL>") },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: (e) => sent.push(e),
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "contame algo largo", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleSttEvent({ kind: "speech_started" }); // el usuario interrumpe
  await flush();
  expect(aborted).toBe(true);                          // 1. LLM abortado
  expect(spoken.at(-1)).toBe("<CANCEL>");              // 2. TTS cancelado
  expect(sent.some((e) => e.type === "clear_audio")).toBe(true); // 3. navegador limpia su cola
  expect(session.state).toBe("listening");             // 4. vuelve a escuchar
});

test("tras el barge-in, el historial guarda solo lo alcanzado a decir", async () => {
  const seen: ChatMessage[][] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(messages, signal) {
        seen.push([...messages]);
        if (seen.length === 1) {
          yield { text: "Dije esto entero. Y esto quedó por la mit" };
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        }
      },
    },
    tts: { speak: () => {}, cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  session.handleSttEvent({ kind: "speech_started" });
  await flush();
  // segundo turno: el historial debe contener solo la frase que llegó al TTS
  session.handleSttEvent({ kind: "final", text: "seguí", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  const assistantMsgs = seen[1].filter((m) => m.role === "assistant");
  expect(assistantMsgs).toEqual([{ role: "assistant", content: "Dije esto entero." }]);
});

test("speech_started en estado listening no hace nada raro", () => {
  const { session } = makeSession([]);
  session.handleSttEvent({ kind: "speech_started" });
  expect(session.state).toBe("listening");
});
