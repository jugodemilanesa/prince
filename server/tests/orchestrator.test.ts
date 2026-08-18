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
    turnDebounceMs: 0,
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
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "contame algo largo", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleSttEvent({ kind: "speech_started" }); // el usuario interrumpe
  session.handleSttEvent({ kind: "partial", text: "no esperes" }); // confirma la interrupción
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
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  session.handleSttEvent({ kind: "speech_started" });
  session.handleSttEvent({ kind: "partial", text: "pará" }); // confirma la interrupción
  await flush();
  // segundo turno: el historial debe contener solo la frase que llegó al TTS
  session.handleSttEvent({ kind: "final", text: "seguí", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  const assistantMsgs = seen[1].filter((m) => m.role === "assistant");
  expect(assistantMsgs).toEqual([{ role: "assistant", content: "Dije esto entero." }]);
});

test("handleUserInterrupt corta si está speaking", async () => {
  const spoken: string[] = [];
  let aborted = false;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, signal) {
        yield { text: "Primera frase completa. " };
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleUserInterrupt(); // señal del VAD local del cliente
  await flush();
  expect(aborted).toBe(true);
  expect(session.state).toBe("listening");
});

test("handleUserInterrupt no hace nada si no está speaking", () => {
  const { session } = makeSession([]);
  session.handleUserInterrupt();
  expect(session.state).toBe("listening");
});

test("speech_started en estado listening no hace nada raro", () => {
  const { session } = makeSession([]);
  session.handleSttEvent({ kind: "speech_started" });
  expect(session.state).toBe("listening");
});

test("el turno arranca por el final sin esperar utterance_end", async () => {
  const { session } = makeSession([{ text: "Hola, ¿cómo estás? " }]);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(["thinking", "speaking", "listening"]).toContain(session.state);
});

test("un final nuevo con más de dos palabras reinicia el LLM con el texto completo", async () => {
  const seenUserText: string[] = [];
  let aborted = false;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(messages, signal) {
        seenUserText.push(messages.at(-1)!.content);
        if (seenUserText.length === 1) {
          yield { text: "Sí, " };
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
        } else {
          yield { text: "Claro que sí. " };
        }
      },
    },
    tts: { speak: () => {}, cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(session.state).toBe("thinking");

  session.handleSttEvent({ kind: "final", text: "que paso con el tema de la cena", durationSec: 1 });
  await flush();

  expect(aborted).toBe(true);            // el primer LLM se canceló
  expect(seenUserText).toEqual(["hola", "que paso con el tema de la cena"]);
  expect(session.state).toBe("speaking"); // el segundo intento llegó al TTS
});

test("un final nuevo corto no reinicia el LLM", async () => {
  let calls = 0;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        calls++;
        if (calls === 1) {
          yield { text: "Sí, " };
          await new Promise<void>(() => {}); // queda colgado; nunca debería abortarse
        }
      },
    },
    tts: { speak: () => {}, cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  session.handleSttEvent({ kind: "final", text: "si", durationSec: 1 }); // 1 palabra: no crece
  await flush();
  expect(calls).toBe(1);
});

test("un LLM que termina sin producir texto vuelve a escuchar", async () => {
  const sent: ServerEvent[] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        yield { usage: { inputTokens: 3, outputTokens: 0 } }; // sin chunks de texto
      },
    },
    tts: { speak: () => {}, cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: (e) => sent.push(e),
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "contame algo", durationSec: 1 });
  await flush();
  expect(sent.some((e) => e.type === "usage")).toBe(true);
  expect(session.state).toBe("listening"); // no queda colgado en thinking
});

test("un LLM que no responde corta por timeout y avisa", async () => {
  const sent: ServerEvent[] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, signal) {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      },
    },
    tts: { speak: () => {}, cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: (e) => sent.push(e),
    turnDebounceMs: 0,
    llmTimeoutMs: 30,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "contame algo", durationSec: 1 });
  await new Promise((r) => setTimeout(r, 60)); // deja que venza el timeout
  expect(session.state).toBe("listening");
  expect(sent.some((e) => e.type === "error")).toBe(true);
});

test("la primera frase corta se habla también en turnos posteriores", async () => {
  const spoken: string[] = [];
  let calls = 0;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        calls++;
        if (calls === 1) yield { text: "Claro que sí. " };
        else yield { text: "Sí. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  session.handleAssistantSpoken();
  session.handleSttEvent({ kind: "final", text: "mejor no", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(spoken).toEqual(["Claro que sí.", "Sí."]); // la segunda frase corta no espera a la siguiente
});

test("tras un barge-in no se habla el texto residual del LLM", async () => {
  const spoken: string[] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, signal) {
        yield { text: "Primera frase completa. " };
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        // el fake ignora el abort y sigue emitiendo: el orquestador debe descartar el resto
        yield { text: "Segunda frase que no debería salir. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleSttEvent({ kind: "speech_started" }); // interrupción
  session.handleSttEvent({ kind: "partial", text: "pará" }); // confirma la interrupción
  await flush();
  expect(session.state).toBe("listening");
  expect(spoken).toEqual(["Primera frase completa."]); // la residual no llega al TTS
});

test("tras playback_done no se habla el resto del stream (turno terminado)", async () => {
  const spoken: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        yield { text: "Primera frase completa. " };
        await gate;
        yield { text: "Segunda frase que llega después del fin de turno. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  session.handleSttEvent({ kind: "utterance_end" });
  await flush();
  expect(spoken).toEqual(["Primera frase completa."]);

  session.handleAssistantSpoken(); // playback_done mientras el LLM todavía emite
  release();
  await flush();
  expect(spoken).toEqual(["Primera frase completa."]); // el resto del stream no se habla
  expect(session.state).toBe("listening");
});

test("tras un barge-in, un final nuevo arranca un turno y responde", async () => {
  const spoken: string[] = [];
  let calls = 0;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        calls++;
        if (calls === 1) yield { text: "Primera frase completa. " };
        else yield { text: "Claro, te cuento. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  session.handleSttEvent({ kind: "speech_started" }); // interrumpís mientras habla
  session.handleSttEvent({ kind: "partial", text: "de pintura" }); // confirma la interrupción
  await flush();
  expect(session.state).toBe("listening");

  // tu interrupción produce un final: debe arrancar un turno nuevo
  session.handleSttEvent({ kind: "final", text: "hablame de pintura", durationSec: 2 });
  await flush();
  expect(calls).toBe(2);
  expect(spoken).toEqual(["Primera frase completa.", "Claro, te cuento."]);
  expect(session.state).toBe("speaking");
});

test("speech_started durante speaking sin partial no corta (era el eco del TTS)", async () => {
  const spoken: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        yield { text: "Primera frase completa. " };
        await gate;
        yield { text: "Segunda frase completa. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
    bargeInConfirmMs: 30,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleSttEvent({ kind: "speech_started" }); // sin partial que confirme
  await new Promise((r) => setTimeout(r, 60));        // vence la ventana de confirmación
  expect(session.state).toBe("speaking");             // no cortó

  release();
  await flush();
  expect(spoken).toEqual(["Primera frase completa.", "Segunda frase completa."]); // siguió hablando
  expect(session.state).toBe("speaking");
});

test("speech_started durante speaking seguido de partial corta (interrupción real)", async () => {
  const spoken: string[] = [];
  let aborted = false;
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, signal) {
        yield { text: "Primera frase completa. " };
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
        yield { text: "Residual. " };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: () => {},
    turnDebounceMs: 0,
    bargeInConfirmMs: 1000, // ventana amplia: la confirmación llega antes de que venza
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  expect(session.state).toBe("speaking");

  session.handleSttEvent({ kind: "speech_started" });
  session.handleSttEvent({ kind: "partial", text: "che pará" }); // confirma la interrupción
  await flush();
  expect(aborted).toBe(true);
  expect(session.state).toBe("listening");
});

test("el texto del LLM se sanitiza (markdown/emojis/links) antes de llegar al TTS", async () => {
  const spoken: string[] = [];
  const sent: ServerEvent[] = [];
  const deps: OrchestratorDeps = {
    llm: {
      async *stream(_messages, _signal) {
        yield { text: "**¡Hola!** 👉 Mirá esto:\n• Libro: *El amor* [acá](https://x.com/a)\n" };
      },
    },
    tts: { speak: (t) => spoken.push(t), cancel: () => {} },
    segmenter: new SentenceSegmenter(),
    metrics: new CallMetrics(PRICING),
    logger: new CallLogger(mkdtempSync(join(tmpdir(), "prince-")), "t"),
    send: (e) => sent.push(e),
    turnDebounceMs: 0,
  };
  const session = new CallSession(DEFAULT_CALL_CONFIG, deps);
  session.handleSttEvent({ kind: "final", text: "hola", durationSec: 1 });
  await flush();
  const aiText = sent.filter((e) => e.type === "assistant_text").map((e) => (e as { text: string }).text).join("");
  expect(aiText).not.toContain("*");
  expect(aiText).not.toContain("👉");
  expect(aiText).not.toContain("https");
  expect(aiText).not.toContain("•");
  expect(aiText).toContain("¡Hola!");
  expect(spoken.join(" ")).toContain("¡Hola!");
});
