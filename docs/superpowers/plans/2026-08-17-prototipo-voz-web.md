# Prototipo web de llamada con IA — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prototipo web donde el usuario habla por el micrófono y una IA responde con audio en streaming, con barge-in, panel de debug (latencias + consumo/costo) y logging persistente en JSONL.

**Architecture:** Todo el pipeline (STT→LLM→segmentador→TTS) vive en un backend Bun que orquesta con una máquina de estados por llamada; el navegador es micrófono + parlante + panel conectado por un único WebSocket (binario para audio, JSON para eventos). Los clientes de servicios externos se inyectan como interfaces para poder testear la orquestación con fakes y cambiar de proveedor por configuración.

**Tech Stack:** Bun + TypeScript (backend, `Bun.serve` WebSocket nativo, `bun test`), Vite + Svelte + TypeScript (frontend), Deepgram Nova-3 (STT streaming es), Groq `llama-3.3-70b-versatile` (LLM streaming), Deepgram Aura (TTS streaming es).

**Spec:** `docs/superpowers/specs/2026-08-17-prototipo-voz-web-design.md`

## Global Constraints

- Backend: Bun ≥ 1.1, TypeScript. WebSocket servidor: nativo de `Bun.serve` (sin dependencia `ws`).
- Frontend: Vite + Svelte + TypeScript. Sin framework de UI adicional.
- Idioma de la IA y la UI: español (Argentina/Latam). STT `language=es`.
- Audio navegador→servidor: PCM lineal 16-bit little-endian, 16.000 Hz, mono, frames de ~128 ms.
- Audio servidor→navegador: PCM lineal 16-bit little-endian, 24.000 Hz, mono (salida de Deepgram TTS `encoding=linear16&sample_rate=24000`).
- Protocolo navegador↔servidor: mensajes JSON de `shared/protocol.ts`; el audio viaja como frames binarios en el mismo WebSocket.
- Presupuesto de interrupción: la secuencia de barge-in del servidor no espera a ningún servicio externo (todo son cancelaciones locales + un mensaje `clear_audio`).
- Logs persistentes: JSONL en `logs/calls/<callId>.jsonl` y resumen en `logs/summary.jsonl`. `logs/` va en `.gitignore`.
- API keys en `server/.env` (`DEEPGRAM_API_KEY`, `GROQ_API_KEY`), nunca commiteadas. `.env` en `.gitignore`.
- Los tests del backend y de lógica pura del frontend corren con `bun test`.
- TDD en todo componente de lógica: test que falla → implementación mínima → test que pasa → commit.

## Estructura de archivos

```
shared/
  protocol.ts            # Tipos del protocolo navegador↔servidor (importado por ambos lados)
server/
  .env                   # DEEPGRAM_API_KEY, GROQ_API_KEY (no commiteado)
  package.json
  tsconfig.json
  src/
    config.ts            # Configuración por defecto, tabla de precios, lectura de env
    segmenter.ts         # SentenceSegmenter: corta el stream del LLM en frases
    metrics.ts           # CallMetrics: latencias por turno + consumo + costo
    logger.ts            # CallLogger: JSONL por llamada + summary.jsonl
    stt.ts               # parseDeepgramMessage + DeepgramStt (WS a Deepgram listen)
    llm.ts               # LlmProvider (interfaz) + GroqLlm (streaming + abort)
    tts.ts               # DeepgramTts (WS a Deepgram speak)
    orchestrator.ts      # CallSession: máquina de estados + barge-in
    index.ts             # Bun.serve: HTTP + WebSocket, wiring de todo
  tests/
    segmenter.test.ts
    metrics.test.ts
    logger.test.ts
    stt.test.ts
    llm.test.ts
    tts.test.ts
    orchestrator.test.ts
web/
  package.json
  vite.config.ts
  src/
    App.svelte           # Layout: consola de llamada + paneles
    lib/
      pcm.ts             # float32ToInt16 / int16ToFloat32 (lógica pura, testeada)
      capture.ts         # getUserMedia + AudioWorklet, emite frames PCM16 16 kHz
      player.ts          # Cola de reproducción Web Audio con clear()
      connection.ts      # WebSocket al servidor: JSON + binario, reconexión de UI
      stores.ts          # Stores Svelte: estado, transcripción, métricas, config
    components/
      CallControls.svelte  # Botón llamar/colgar + indicador de estado
      Transcript.svelte    # Transcripción en vivo de ambos lados
      MetricsPanel.svelte  # Latencias por turno + consumo/costo acumulado
      ConfigPanel.svelte   # Prompt, voz, utterance_end_ms
  public/
    worklet/capture-processor.js  # AudioWorkletProcessor (trocea el mic en frames)
  tests/
    pcm.test.ts
logs/                    # generado en runtime (gitignored)
```

---

## Fase 1 — Fundaciones

### Task 1: Scaffolding del monorepo y protocolo compartido

**Files:**
- Create: `shared/protocol.ts`
- Create: `server/package.json`, `server/tsconfig.json`, `server/src/config.ts`
- Create: `web/` (proyecto Vite + Svelte + TS generado)
- Create: `.gitignore`
- Test: `server/tests/smoke.test.ts`

**Interfaces:**
- Consumes: nada (primera tarea).
- Produces: todos los tipos de `shared/protocol.ts` (abajo) y `loadConfig()`/`DEFAULT_CALL_CONFIG`/`PRICING` de `server/src/config.ts`, usados por todas las tareas siguientes.

- [ ] **Step 1: Crear la estructura y el protocolo compartido**

`shared/protocol.ts`:

```typescript
export type CallState = "idle" | "listening" | "thinking" | "speaking";

export interface CallConfig {
  systemPrompt: string;
  voice: string;          // id de voz Deepgram Aura, ej. "aura-2-celeste-es"
  utteranceEndMs: number; // umbral de fin de turno del STT
}

export interface TurnMetrics {
  turnIndex: number;
  sttFinalMs: number;      // fin de habla → transcripción final
  llmFirstTokenMs: number; // fin de habla → primer token del LLM
  ttsFirstAudioMs: number; // fin de habla → primer chunk de audio enviado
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
  | { type: "end_call" };
```

`server/src/config.ts`:

```typescript
import type { CallConfig } from "../../shared/protocol";

export const DEFAULT_CALL_CONFIG: CallConfig = {
  systemPrompt:
    "Sos un asistente de voz argentino, amable y conciso. Respondés en frases cortas y naturales, como en una llamada telefónica.",
  voice: "aura-2-celeste-es",
  utteranceEndMs: 1000,
};

// Unidades de facturación de cada servicio (USD). Ajustables sin tocar código.
export const PRICING = {
  sttPerMinute: 0.0077,
  llmInputPerMTokens: 0, // Groq tier gratuito; poner precio real si se cambia de plan
  llmOutputPerMTokens: 0,
  ttsPer1kChars: 0.03,
};

export function loadEnv(): { deepgramKey: string; groqKey: string } {
  const deepgramKey = process.env.DEEPGRAM_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  if (!deepgramKey || !groqKey) {
    throw new Error("Faltan DEEPGRAM_API_KEY o GROQ_API_KEY en server/.env");
  }
  return { deepgramKey, groqKey };
}

export const GROQ_MODEL = "llama-3.3-70b-versatile";
export const STT_SAMPLE_RATE = 16000;
export const TTS_SAMPLE_RATE = 24000;
```

`server/package.json`:

```json
{
  "name": "prince-server",
  "private": true,
  "scripts": {
    "dev": "bun --watch src/index.ts",
    "test": "bun test"
  }
}
```

`server/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "types": ["bun-types"],
    "noEmit": true
  },
  "include": ["src", "tests", "../shared"]
}
```

`.gitignore` (raíz):

```
node_modules/
logs/
server/.env
web/dist/
```

Generar el frontend: `cd web && bun create vite . --template svelte-ts` (aceptar sobreescritura de carpeta vacía) y `bun install`.

- [ ] **Step 2: Smoke test del entorno**

`server/tests/smoke.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { DEFAULT_CALL_CONFIG } from "../src/config";

test("la config por defecto está en español y con voz Aura", () => {
  expect(DEFAULT_CALL_CONFIG.voice).toStartWith("aura-");
  expect(DEFAULT_CALL_CONFIG.utteranceEndMs).toBeGreaterThan(0);
});
```

- [ ] **Step 3: Verificar que corre**

Run: `cd server && bun add -d bun-types && bun test`
Expected: 1 pass. Además `cd web && bun run build` termina sin errores.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat: scaffolding monorepo (Bun server, Vite+Svelte web, protocolo compartido)"
```

**Nota para el implementador:** el id exacto de la voz (`aura-2-celeste-es` u otra en español) debe verificarse contra https://developers.deepgram.com/docs/tts-models al momento de implementar; si el id difiere, corregirlo en `DEFAULT_CALL_CONFIG` y en la lista del ConfigPanel (Task 14). No cambia ninguna interfaz.

---

### Task 2: Segmentador de frases (TDD)

**Files:**
- Create: `server/src/segmenter.ts`
- Test: `server/tests/segmenter.test.ts`

**Interfaces:**
- Consumes: nada.
- Produces: `class SentenceSegmenter { feed(text: string): string[]; flush(): string | null; reset(): void }` — usada por `CallSession` (Tasks 8-9).

- [ ] **Step 1: Escribir los tests que fallan**

`server/tests/segmenter.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { SentenceSegmenter } from "../src/segmenter";

test("corta en puntuación terminal seguida de espacio", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Hola, ¿cómo estás? ")).toEqual(["Hola, ¿cómo estás?"]);
});

test("acumula tokens hasta tener una frase completa", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Hola, ")).toEqual([]);
  expect(s.feed("¿cómo ")).toEqual([]);
  expect(s.feed("estás? Bien.")).toEqual(["Hola, ¿cómo estás?"]);
  expect(s.flush()).toBe("Bien.");
});

test("no corta en abreviaturas ni decimales", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("El Dr. Pérez cobra 3.14 dólares por hora, ¿sabías? ")).toEqual([
    "El Dr. Pérez cobra 3.14 dólares por hora, ¿sabías?",
  ]);
});

test("respeta el mínimo de caracteres por segmento", () => {
  const s = new SentenceSegmenter();
  // "Sí. " sola es muy corta: espera y sale junto con la frase siguiente
  expect(s.feed("Sí. ")).toEqual([]);
  expect(s.feed("Podemos hacerlo mañana a la tarde. ")).toEqual([
    "Sí. Podemos hacerlo mañana a la tarde.",
  ]);
});

test("flush devuelve el resto y null si no hay nada", () => {
  const s = new SentenceSegmenter();
  s.feed("Una frase sin cerrar");
  expect(s.flush()).toBe("Una frase sin cerrar");
  expect(s.flush()).toBeNull();
});

test("reset descarta lo pendiente (barge-in)", () => {
  const s = new SentenceSegmenter();
  s.feed("Esto quedó a mitad de camino");
  s.reset();
  expect(s.flush()).toBeNull();
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/segmenter.test.ts`
Expected: FAIL (módulo inexistente).

- [ ] **Step 3: Implementación mínima**

`server/src/segmenter.ts`:

```typescript
const MIN_SEGMENT_CHARS = 15;
const ABBREVIATIONS = ["Dr.", "Dra.", "Sr.", "Sra.", "Srta.", "p.ej.", "EE.UU.", "etc."];

export class SentenceSegmenter {
  private buffer = "";

  feed(text: string): string[] {
    this.buffer += text;
    const out: string[] = [];
    let searchFrom = 0;
    while (true) {
      const cut = this.findCut(searchFrom);
      if (cut === -1) break;
      const candidate = this.buffer.slice(0, cut).trim();
      if (candidate.length >= MIN_SEGMENT_CHARS) {
        out.push(candidate);
        this.buffer = this.buffer.slice(cut);
        searchFrom = 0;
      } else {
        searchFrom = cut; // frase muy corta: seguir buscando el próximo corte
      }
    }
    return out;
  }

  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest.length > 0 ? rest : null;
  }

  reset(): void {
    this.buffer = "";
  }

  // Devuelve el índice inmediatamente posterior a un fin de frase válido, o -1.
  private findCut(from: number): number {
    for (let i = from; i < this.buffer.length - 1; i++) {
      const ch = this.buffer[i];
      if (!".!?…".includes(ch)) continue;
      if (this.buffer[i + 1] !== " ") continue;
      if (ch === "." && /\d/.test(this.buffer[i - 1] ?? "") && /\d/.test(this.buffer[i + 2] ?? "")) continue;
      const upto = this.buffer.slice(0, i + 1);
      if (ABBREVIATIONS.some((a) => upto.endsWith(a))) continue;
      return i + 1;
    }
    return -1;
  }
}
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/segmenter.test.ts`
Expected: PASS (6 tests). Si el caso de decimales falla porque el corte cae dentro del número, ajustar `findCut` sin romper los otros casos.

- [ ] **Step 5: Commit**

```bash
git add server/src/segmenter.ts server/tests/segmenter.test.ts
git commit -m "feat: segmentador de frases para el stream del LLM"
```

---

### Task 3: Métricas de latencia y consumo (TDD)

**Files:**
- Create: `server/src/metrics.ts`
- Test: `server/tests/metrics.test.ts`

**Interfaces:**
- Consumes: `TurnMetrics`, `UsageSnapshot` de `shared/protocol.ts`; `PRICING` de `config.ts`.
- Produces: `class CallMetrics` con: `constructor(pricing: typeof PRICING, now?: () => number)`, `startTurn(): void`, `markSttFinal(): void`, `markLlmFirstToken(): void`, `markTtsFirstAudio(): void`, `markInterrupted(): void`, `endTurn(): TurnMetrics`, `addSttSeconds(s: number): void`, `addLlmTokens(input: number, output: number): void`, `addTtsChars(n: number): void`, `usage(): UsageSnapshot`. Usada por `CallSession` (Tasks 8-9) e `index.ts` (Task 10).

- [ ] **Step 1: Escribir los tests que fallan**

`server/tests/metrics.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { CallMetrics } from "../src/metrics";
import { PRICING } from "../src/config";

function fakeClock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("latencias por turno medidas desde el fin de habla", () => {
  const clock = fakeClock();
  const m = new CallMetrics(PRICING, clock.now);
  m.startTurn();
  clock.advance(120); m.markSttFinal();
  clock.advance(180); m.markLlmFirstToken();
  clock.advance(200); m.markTtsFirstAudio();
  const turn = m.endTurn();
  expect(turn).toEqual({
    turnIndex: 0,
    sttFinalMs: 120,
    llmFirstTokenMs: 300,
    ttsFirstAudioMs: 500,
    interrupted: false,
  });
});

test("los turnos se numeran y la interrupción se registra", () => {
  const clock = fakeClock();
  const m = new CallMetrics(PRICING, clock.now);
  m.startTurn(); m.endTurn();
  m.startTurn(); m.markInterrupted();
  expect(m.endTurn().turnIndex).toBe(1);
  expect(m.endTurn).toBeDefined();
});

test("consumo acumulado y costo estimado", () => {
  const m = new CallMetrics({ sttPerMinute: 0.006, llmInputPerMTokens: 1, llmOutputPerMTokens: 2, ttsPer1kChars: 0.03 });
  m.addSttSeconds(60);          // 0.006
  m.addLlmTokens(1_000_000, 500_000); // 1 + 1
  m.addTtsChars(2000);          // 0.06
  expect(m.usage()).toEqual({
    sttSeconds: 60,
    llmInputTokens: 1_000_000,
    llmOutputTokens: 500_000,
    ttsChars: 2000,
    estimatedCostUsd: 2.066,
  });
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/metrics.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementación mínima**

`server/src/metrics.ts`:

```typescript
import type { TurnMetrics, UsageSnapshot } from "../../shared/protocol";
import type { PRICING } from "./config";

export class CallMetrics {
  private turnIndex = -1;
  private turnStart = 0;
  private current: Omit<TurnMetrics, "turnIndex"> = this.blank();
  private sttSeconds = 0;
  private llmIn = 0;
  private llmOut = 0;
  private ttsChars = 0;

  constructor(private pricing: typeof PRICING, private now: () => number = Date.now) {}

  private blank() {
    return { sttFinalMs: 0, llmFirstTokenMs: 0, ttsFirstAudioMs: 0, interrupted: false };
  }

  startTurn(): void {
    this.turnIndex++;
    this.turnStart = this.now();
    this.current = this.blank();
  }
  markSttFinal(): void { this.current.sttFinalMs = this.now() - this.turnStart; }
  markLlmFirstToken(): void { this.current.llmFirstTokenMs = this.now() - this.turnStart; }
  markTtsFirstAudio(): void { this.current.ttsFirstAudioMs = this.now() - this.turnStart; }
  markInterrupted(): void { this.current.interrupted = true; }

  endTurn(): TurnMetrics {
    return { turnIndex: this.turnIndex, ...this.current };
  }

  addSttSeconds(s: number): void { this.sttSeconds += s; }
  addLlmTokens(input: number, output: number): void { this.llmIn += input; this.llmOut += output; }
  addTtsChars(n: number): void { this.ttsChars += n; }

  usage(): UsageSnapshot {
    const cost =
      (this.sttSeconds / 60) * this.pricing.sttPerMinute +
      (this.llmIn / 1_000_000) * this.pricing.llmInputPerMTokens +
      (this.llmOut / 1_000_000) * this.pricing.llmOutputPerMTokens +
      (this.ttsChars / 1000) * this.pricing.ttsPer1kChars;
    return {
      sttSeconds: this.sttSeconds,
      llmInputTokens: this.llmIn,
      llmOutputTokens: this.llmOut,
      ttsChars: this.ttsChars,
      estimatedCostUsd: Number(cost.toFixed(4)),
    };
  }
}
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/metrics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/metrics.ts server/tests/metrics.test.ts
git commit -m "feat: métricas de latencia por turno y consumo con costo estimado"
```

---

### Task 4: Logger persistente JSONL (TDD)

**Files:**
- Create: `server/src/logger.ts`
- Test: `server/tests/logger.test.ts`

**Interfaces:**
- Consumes: nada.
- Produces: `class CallLogger { constructor(baseDir: string, callId: string, now?: () => number); log(type: string, payload?: Record<string, unknown>): void; writeSummary(summary: Record<string, unknown>): void; get callFile(): string }`. Usada por `CallSession` (Tasks 8-9) e `index.ts` (Task 10).

- [ ] **Step 1: Escribir los tests que fallan**

`server/tests/logger.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CallLogger } from "../src/logger";

test("escribe una línea JSONL por evento en el archivo de la llamada", () => {
  const dir = mkdtempSync(join(tmpdir(), "prince-logs-"));
  const logger = new CallLogger(dir, "call-001", () => 1234);
  logger.log("state", { state: "listening" });
  logger.log("final_transcript", { text: "hola" });
  const lines = readFileSync(logger.callFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toEqual([
    { ts: 1234, type: "state", state: "listening" },
    { ts: 1234, type: "final_transcript", text: "hola" },
  ]);
});

test("writeSummary agrega al summary.jsonl compartido", () => {
  const dir = mkdtempSync(join(tmpdir(), "prince-logs-"));
  new CallLogger(dir, "a", () => 1).writeSummary({ turns: 3 });
  new CallLogger(dir, "b", () => 2).writeSummary({ turns: 5 });
  const lines = readFileSync(join(dir, "summary.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toEqual([
    { ts: 1, callId: "a", turns: 3 },
    { ts: 2, callId: "b", turns: 5 },
  ]);
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/logger.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementación mínima**

`server/src/logger.ts`:

```typescript
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export class CallLogger {
  readonly callFile: string;
  private summaryFile: string;

  constructor(baseDir: string, private callId: string, private now: () => number = Date.now) {
    const callsDir = join(baseDir, "calls");
    mkdirSync(callsDir, { recursive: true });
    this.callFile = join(callsDir, `${callId}.jsonl`);
    this.summaryFile = join(baseDir, "summary.jsonl");
  }

  log(type: string, payload: Record<string, unknown> = {}): void {
    appendFileSync(this.callFile, JSON.stringify({ ts: this.now(), type, ...payload }) + "\n");
  }

  writeSummary(summary: Record<string, unknown>): void {
    appendFileSync(this.summaryFile, JSON.stringify({ ts: this.now(), callId: this.callId, ...summary }) + "\n");
  }
}
```

Nota: en el test la primera llamada escribe en `dir/calls/call-001.jsonl` pero `writeSummary` escribe en `dir/summary.jsonl` — el summary es compartido entre llamadas a propósito.

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/logger.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/logger.ts server/tests/logger.test.ts
git commit -m "feat: logging persistente JSONL por llamada y resumen global"
```

---

## Fase 2 — Clientes de servicios externos

### Task 5: Cliente STT Deepgram

**Files:**
- Create: `server/src/stt.ts`
- Test: `server/tests/stt.test.ts`

**Interfaces:**
- Consumes: `loadEnv`, `STT_SAMPLE_RATE` de `config.ts`.
- Produces:
  - `type SttEvent = { kind: "partial"; text: string } | { kind: "final"; text: string; durationSec: number } | { kind: "speech_started" } | { kind: "utterance_end" }`
  - `function parseDeepgramMessage(raw: string): SttEvent | null` (pura, testeada)
  - `class DeepgramStt { constructor(opts: { apiKey: string; utteranceEndMs: number; onEvent: (e: SttEvent) => void; onError: (msg: string) => void }); sendAudio(chunk: Uint8Array): void; close(): void }`
  - Usadas por `CallSession` (Task 8) e `index.ts` (Task 10).

- [ ] **Step 1: Tests del parser (lo testeable sin red)**

`server/tests/stt.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { parseDeepgramMessage } from "../src/stt";

test("transcripción parcial", () => {
  const raw = JSON.stringify({
    type: "Results", is_final: false, duration: 0.5,
    channel: { alternatives: [{ transcript: "hola có" }] },
  });
  expect(parseDeepgramMessage(raw)).toEqual({ kind: "partial", text: "hola có" });
});

test("transcripción final incluye duración de audio", () => {
  const raw = JSON.stringify({
    type: "Results", is_final: true, duration: 1.25,
    channel: { alternatives: [{ transcript: "hola cómo estás" }] },
  });
  expect(parseDeepgramMessage(raw)).toEqual({ kind: "final", text: "hola cómo estás", durationSec: 1.25 });
});

test("eventos de voz y fin de turno", () => {
  expect(parseDeepgramMessage(JSON.stringify({ type: "SpeechStarted" }))).toEqual({ kind: "speech_started" });
  expect(parseDeepgramMessage(JSON.stringify({ type: "UtteranceEnd" }))).toEqual({ kind: "utterance_end" });
});

test("resultados vacíos o tipos desconocidos devuelven null", () => {
  const empty = JSON.stringify({ type: "Results", is_final: false, duration: 0, channel: { alternatives: [{ transcript: "" }] } });
  expect(parseDeepgramMessage(empty)).toBeNull();
  expect(parseDeepgramMessage(JSON.stringify({ type: "Metadata" }))).toBeNull();
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/stt.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar parser + wrapper WebSocket**

`server/src/stt.ts`:

```typescript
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
      utterance_end_ms: String(opts.utteranceEndMs),
      endpointing: "300",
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
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/stt.test.ts`
Expected: PASS. (El wrapper WebSocket se valida en vivo en Task 10/15; el parser queda cubierto acá.)

- [ ] **Step 5: Commit**

```bash
git add server/src/stt.ts server/tests/stt.test.ts
git commit -m "feat: cliente STT Deepgram con parser de eventos tipados"
```

---

### Task 6: Cliente LLM Groq con streaming y cancelación (TDD)

**Files:**
- Create: `server/src/llm.ts`
- Test: `server/tests/llm.test.ts`

**Interfaces:**
- Consumes: `GROQ_MODEL` de `config.ts`.
- Produces:
  - `type ChatMessage = { role: "system" | "user" | "assistant"; content: string }`
  - `type LlmChunk = { text?: string; usage?: { inputTokens: number; outputTokens: number } }`
  - `interface LlmProvider { stream(messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<LlmChunk> }`
  - `class GroqLlm implements LlmProvider { constructor(opts: { apiKey: string; model?: string; fetchFn?: typeof fetch }) }`
  - Usadas por `CallSession` (Tasks 8-9) e `index.ts` (Task 10).

- [ ] **Step 1: Escribir los tests que fallan**

`server/tests/llm.test.ts` (el fetch falso devuelve un stream SSE como el de Groq):

```typescript
import { expect, test } from "bun:test";
import { GroqLlm } from "../src/llm";

function sseResponse(lines: string[]): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const l of lines) controller.enqueue(new TextEncoder().encode(l + "\n\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

test("emite texto por chunk y el usage del último chunk", async () => {
  const fetchFn = (async () =>
    sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Hola" } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: " mundo" } }] })}`,
      `data: ${JSON.stringify({ choices: [], x_groq: { usage: { prompt_tokens: 10, completion_tokens: 2 } } })}`,
      "data: [DONE]",
    ])) as typeof fetch;
  const llm = new GroqLlm({ apiKey: "k", fetchFn });
  const chunks = [];
  for await (const c of llm.stream([{ role: "user", content: "hola" }], new AbortController().signal)) chunks.push(c);
  expect(chunks).toEqual([
    { text: "Hola" },
    { text: " mundo" },
    { usage: { inputTokens: 10, outputTokens: 2 } },
  ]);
});

test("una respuesta no-200 lanza error con el detalle", async () => {
  const fetchFn = (async () => new Response("boom", { status: 500 })) as typeof fetch;
  const llm = new GroqLlm({ apiKey: "k", fetchFn });
  const it = llm.stream([{ role: "user", content: "x" }], new AbortController().signal);
  await expect(it.next()).rejects.toThrow("Groq 500");
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/llm.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementación mínima**

`server/src/llm.ts`:

```typescript
import { GROQ_MODEL } from "./config";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type LlmChunk = { text?: string; usage?: { inputTokens: number; outputTokens: number } };

export interface LlmProvider {
  stream(messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<LlmChunk>;
}

export class GroqLlm implements LlmProvider {
  private fetchFn: typeof fetch;
  private model: string;

  constructor(private opts: { apiKey: string; model?: string; fetchFn?: typeof fetch }) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.model = opts.model ?? GROQ_MODEL;
  }

  async *stream(messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<LlmChunk> {
    const res = await this.fetchFn("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.model, messages, stream: true, stream_options: { include_usage: true } }),
    });
    if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") return;
        const msg = JSON.parse(data);
        const text = msg.choices?.[0]?.delta?.content;
        if (text) yield { text };
        const u = msg.x_groq?.usage ?? msg.usage;
        if (u) yield { usage: { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens } };
      }
    }
  }
}
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/llm.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/llm.ts server/tests/llm.test.ts
git commit -m "feat: cliente LLM Groq streaming con usage y cancelación por AbortSignal"
```

---

### Task 7: Cliente TTS Deepgram (TDD con WebSocket falso)

**Files:**
- Create: `server/src/tts.ts`
- Test: `server/tests/tts.test.ts`

**Interfaces:**
- Consumes: `TTS_SAMPLE_RATE` de `config.ts`.
- Produces: `class DeepgramTts { constructor(opts: { apiKey: string; voice: string; onAudio: (chunk: Uint8Array) => void; onError: (msg: string) => void; wsFactory?: (url: string, init: { headers: Record<string, string> }) => WebSocket }); speak(text: string): void; cancel(): void; close(): void; charsSent: number }`. Usada por `CallSession` (Tasks 8-9) e `index.ts` (Task 10).

- [ ] **Step 1: Escribir los tests que fallan**

`server/tests/tts.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { DeepgramTts } from "../src/tts";

class FakeWs {
  sent: unknown[] = [];
  readyState = 1; // OPEN
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = 3; }
}

function make() {
  const ws = new FakeWs();
  const audio: Uint8Array[] = [];
  const tts = new DeepgramTts({
    apiKey: "k", voice: "aura-2-celeste-es",
    onAudio: (c) => audio.push(c),
    onError: () => {},
    wsFactory: () => ws as unknown as WebSocket,
  });
  return { ws, audio, tts };
}

test("speak envía Speak + Flush y cuenta caracteres", () => {
  const { ws, tts } = make();
  tts.speak("Hola, ¿cómo estás?");
  expect(ws.sent).toEqual([
    JSON.stringify({ type: "Speak", text: "Hola, ¿cómo estás?" }),
    JSON.stringify({ type: "Flush" }),
  ]);
  expect(tts.charsSent).toBe("Hola, ¿cómo estás?".length);
});

test("los frames binarios entrantes salen por onAudio", () => {
  const { ws, audio } = make();
  ws.onmessage!({ data: new Uint8Array([1, 2, 3]).buffer });
  expect(audio.length).toBe(1);
});

test("cancel envía Clear y descarta el audio posterior hasta el próximo speak", () => {
  const { ws, audio, tts } = make();
  tts.speak("Una frase larga que va a ser interrumpida.");
  tts.cancel();
  ws.onmessage!({ data: new Uint8Array([9]).buffer }); // audio rezagado del server
  expect(audio.length).toBe(0);
  expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: "Clear" }));
  tts.speak("Nueva respuesta.");
  ws.onmessage!({ data: new Uint8Array([7]).buffer });
  expect(audio.length).toBe(1);
});
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/tts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementación mínima**

`server/src/tts.ts`:

```typescript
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
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/tts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/tts.ts server/tests/tts.test.ts
git commit -m "feat: cliente TTS Deepgram con speak/cancel y conteo de caracteres"
```

---

## Fase 3 — Orquestación

### Task 8: CallSession — flujo normal de la conversación (TDD)

**Files:**
- Create: `server/src/orchestrator.ts`
- Test: `server/tests/orchestrator.test.ts`

**Interfaces:**
- Consumes: `SttEvent` (Task 5), `LlmProvider`/`ChatMessage`/`LlmChunk` (Task 6), `SentenceSegmenter` (Task 2), `CallMetrics` (Task 3), `CallLogger` (Task 4), tipos de `shared/protocol.ts`.
- Produces:

```typescript
export interface OrchestratorDeps {
  llm: LlmProvider;
  tts: { speak(t: string): void; cancel(): void };
  segmenter: SentenceSegmenter;
  metrics: CallMetrics;
  logger: CallLogger;
  send: (e: ServerEvent) => void; // eventos JSON al navegador
}
export class CallSession {
  constructor(config: CallConfig, deps: OrchestratorDeps);
  handleSttEvent(e: SttEvent): void;
  handleAssistantSpoken(): void; // el TTS terminó de generar la respuesta
  end(): void;
  get state(): CallState;
}
```

Usada por `index.ts` (Task 10). Task 9 agrega el barge-in a esta misma clase.

- [ ] **Step 1: Escribir tests del flujo normal con fakes**

`server/tests/orchestrator.test.ts`:

```typescript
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
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/orchestrator.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementación**

`server/src/orchestrator.ts`:

```typescript
import type { CallConfig, CallState, ServerEvent } from "../../shared/protocol";
import type { LlmProvider, ChatMessage } from "./llm";
import type { SentenceSegmenter } from "./segmenter";
import type { CallMetrics } from "./metrics";
import type { CallLogger } from "./logger";
import type { SttEvent } from "./stt";

export interface OrchestratorDeps {
  llm: LlmProvider;
  tts: { speak(t: string): void; cancel(): void };
  segmenter: SentenceSegmenter;
  metrics: CallMetrics;
  logger: CallLogger;
  send: (e: ServerEvent) => void;
}

export class CallSession {
  private _state: CallState = "listening";
  private history: ChatMessage[];
  private pendingUserText = "";
  private spokenThisTurn = "";
  private abort: AbortController | null = null;

  constructor(private config: CallConfig, private deps: OrchestratorDeps) {
    this.history = [{ role: "system", content: config.systemPrompt }];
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
    } else if (e.kind === "final") {
      this.pendingUserText += (this.pendingUserText ? " " : "") + e.text;
      this.deps.metrics.addSttSeconds(e.durationSec);
      this.deps.send({ type: "final_transcript", text: e.text });
      this.deps.logger.log("final_transcript", { text: e.text });
    } else if (e.kind === "utterance_end") {
      if (this._state === "listening" && this.pendingUserText.trim()) this.startTurn();
    } else if (e.kind === "speech_started") {
      if (this._state === "speaking") this.bargeIn(); // implementado en Task 9
    }
  }

  private startTurn(): void {
    const userText = this.pendingUserText.trim();
    this.pendingUserText = "";
    this.spokenThisTurn = "";
    this.history.push({ role: "user", content: userText });
    this.deps.metrics.startTurn();
    this.deps.metrics.markSttFinal();
    this.setState("thinking");
    this.abort = new AbortController();
    void this.runLlm(this.abort.signal);
  }

  private async runLlm(signal: AbortSignal): Promise<void> {
    let firstToken = true;
    try {
      for await (const chunk of this.deps.llm.stream(this.history, signal)) {
        if (signal.aborted) return;
        if (chunk.text) {
          if (firstToken) { this.deps.metrics.markLlmFirstToken(); firstToken = false; }
          this.deps.send({ type: "assistant_text", text: chunk.text });
          for (const sentence of this.deps.segmenter.feed(chunk.text)) this.speakSentence(sentence);
        }
        if (chunk.usage) this.deps.metrics.addLlmTokens(chunk.usage.inputTokens, chunk.usage.outputTokens);
      }
      const rest = this.deps.segmenter.flush();
      if (rest) this.speakSentence(rest);
      this.deps.send({ type: "usage", usage: this.deps.metrics.usage() });
    } catch (err) {
      if (signal.aborted) return; // cancelación normal (barge-in o colgar), no es error
      const message = err instanceof Error ? err.message : String(err);
      this.deps.send({ type: "error", message });
      this.deps.logger.log("error", { message });
      this.setState("listening");
    }
  }

  private speakSentence(sentence: string): void {
    if (this._state === "thinking") this.setState("speaking");
    this.spokenThisTurn += (this.spokenThisTurn ? " " : "") + sentence;
    this.deps.tts.speak(sentence);
  }

  // El transporte avisa cuando el navegador terminó de reproducir la respuesta.
  handleAssistantSpoken(): void {
    if (this._state !== "speaking") return;
    this.finishTurn(false);
  }

  private finishTurn(interrupted: boolean): void {
    if (this.spokenThisTurn) this.history.push({ role: "assistant", content: this.spokenThisTurn });
    if (interrupted) this.deps.metrics.markInterrupted();
    const turn = this.deps.metrics.endTurn();
    this.deps.send({ type: "turn_metrics", metrics: turn });
    this.deps.logger.log("turn_metrics", { ...turn });
    this.setState("listening");
  }

  private bargeIn(): void {
    // Task 9
  }

  end(): void {
    this.abort?.abort();
    this.deps.logger.log("call_ended");
    this.deps.send({ type: "call_ended" });
  }
}
```

Nota sobre `markTtsFirstAudio`: se marca en `index.ts` (Task 10) cuando llega el primer chunk binario del TTS para este turno, porque el orquestador no ve los bytes de audio.

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test tests/orchestrator.test.ts`
Expected: PASS (4 tests). Correr también `bun test` completo: todo lo anterior sigue en verde.

- [ ] **Step 5: Commit**

```bash
git add server/src/orchestrator.ts server/tests/orchestrator.test.ts
git commit -m "feat: CallSession con flujo escuchando→pensando→hablando e historial"
```

---

### Task 9: CallSession — barge-in (TDD)

**Files:**
- Modify: `server/src/orchestrator.ts` (método `bargeIn` y lo que necesite)
- Test: `server/tests/orchestrator.test.ts` (agregar tests)

**Interfaces:**
- Consumes: lo definido en Task 8.
- Produces: comportamiento de interrupción; no cambia firmas públicas.

- [ ] **Step 1: Agregar tests de interrupción que fallan**

Agregar a `server/tests/orchestrator.test.ts`:

```typescript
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
```

- [ ] **Step 2: Verificar que fallan**

Run: `cd server && bun test tests/orchestrator.test.ts`
Expected: los 3 tests nuevos FAIL, los 4 previos PASS.

- [ ] **Step 3: Implementar `bargeIn`**

Reemplazar el método vacío en `server/src/orchestrator.ts`:

```typescript
  private bargeIn(): void {
    this.deps.logger.log("barge_in");
    this.abort?.abort();          // 1. cancelar el LLM
    this.deps.segmenter.reset();  // 2. descartar texto pendiente
    this.deps.tts.cancel();       // 3. frenar el TTS
    this.deps.send({ type: "clear_audio" }); // 4. vaciar la cola del navegador
    this.finishTurn(true);        // 5. historial parcial + métricas + a escuchar
  }
```

- [ ] **Step 4: Verificar que pasan**

Run: `cd server && bun test`
Expected: PASS completo (todos los archivos de test).

- [ ] **Step 5: Commit**

```bash
git add server/src/orchestrator.ts server/tests/orchestrator.test.ts
git commit -m "feat: barge-in con cancelación en cadena e historial parcial"
```

---

### Task 10: Servidor Bun — wiring real

**Files:**
- Create: `server/src/index.ts`
- Create: `server/.env.example`

**Interfaces:**
- Consumes: todo lo producido en Tasks 1-9.
- Produces: servidor en `http://localhost:3001` con WebSocket en `/ws`. Protocolo con el navegador: JSON (`ClientMessage`/`ServerEvent`) + frames binarios (PCM del mic hacia el servidor; PCM del TTS hacia el navegador). El frontend (Tasks 13-14) depende de este contrato.

- [ ] **Step 1: Implementar el servidor**

`server/src/index.ts`:

```typescript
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
        live?.stt.sendAudio(new Uint8Array(data as ArrayBuffer)); // audio del mic
        return;
      }
      const msg = JSON.parse(data) as ClientMessage;
      if (msg.type === "start_call") startCall(ws, msg.config);
      if (msg.type === "end_call") endCall(ws);
    },
    close(ws) { endCall(ws); },
  },
});

function startCall(ws: { send(d: string | Uint8Array): void }, config = DEFAULT_CALL_CONFIG) {
  const callId = new Date().toISOString().replace(/[:.]/g, "-");
  const logger = new CallLogger("logs", callId);
  const metrics = new CallMetrics(PRICING);
  const send = (e: ServerEvent) => ws.send(JSON.stringify(e));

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
      speak: (t) => { tts.speak(t); },
      cancel: () => tts.cancel(),
    },
    segmenter: new SentenceSegmenter(),
    metrics, logger, send,
  });

  const stt = new DeepgramStt({
    apiKey: env.deepgramKey,
    utteranceEndMs: config.utteranceEndMs,
    onEvent: (e) => {
      const live = calls.get(ws);
      if (e.kind === "utterance_end" && live) live.firstAudioOfTurn = true;
      session.handleSttEvent(e);
    },
    onError: (m) => send({ type: "error", message: m }),
  });

  calls.set(ws, { session, stt, tts, metrics, logger, firstAudioOfTurn: true });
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
```

`server/.env.example`:

```
DEEPGRAM_API_KEY=poner-key-aca
GROQ_API_KEY=poner-key-aca
```

- [ ] **Step 2: Verificación estática y de arranque**

Run: `cd server && bun test && cp .env.example .env` (poner keys reales si se tienen) `&& timeout 3 bun src/index.ts; echo exit=$?`
Expected: los tests siguen en verde; el servidor arranca sin excepción (exit=124 por el timeout es lo esperado). Sin keys en `.env`, el error debe ser el mensaje claro de `loadEnv`.

- [ ] **Step 3: Commit**

```bash
git add server/src/index.ts server/.env.example
git commit -m "feat: servidor Bun con WebSocket, wiring del pipeline completo y summary al colgar"
```

---

## Fase 4 — Frontend

### Task 11: Conversión PCM y captura de micrófono

**Files:**
- Create: `web/src/lib/pcm.ts`
- Create: `web/src/lib/capture.ts`
- Create: `web/public/worklet/capture-processor.js`
- Test: `web/tests/pcm.test.ts`

**Interfaces:**
- Consumes: nada del resto.
- Produces:
  - `pcm.ts`: `function float32ToInt16(input: Float32Array): Int16Array`, `function int16ToFloat32(input: Int16Array): Float32Array`
  - `capture.ts`: `async function startCapture(onFrame: (pcm: ArrayBuffer) => void): Promise<() => void>` (devuelve la función de stop). Usada por `connection.ts` (Task 13).

- [ ] **Step 1: Test de la conversión (lógica pura) que falla**

`web/tests/pcm.test.ts`:

```typescript
import { expect, test } from "bun:test";
import { float32ToInt16, int16ToFloat32 } from "../src/lib/pcm";

test("float32 [-1,1] mapea a int16 y con clipping en los extremos", () => {
  const out = float32ToInt16(new Float32Array([0, 0.5, 1, -1, 1.5, -1.5]));
  expect(Array.from(out)).toEqual([0, 16383, 32767, -32768, 32767, -32768]);
});

test("la ida y vuelta conserva la señal con error mínimo", () => {
  const src = new Float32Array([0.25, -0.75, 0.99]);
  const back = int16ToFloat32(float32ToInt16(src));
  for (let i = 0; i < src.length; i++) expect(Math.abs(back[i] - src[i])).toBeLessThan(0.001);
});
```

Run: `cd web && bun test tests/pcm.test.ts` → FAIL.

- [ ] **Step 2: Implementar `pcm.ts` y verificar**

`web/src/lib/pcm.ts`:

```typescript
export function float32ToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const clamped = Math.max(-1, Math.min(1, input[i]));
    out[i] = clamped < 0 ? clamped * 32768 : clamped * 32767;
  }
  return out;
}

export function int16ToFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i] / (input[i] < 0 ? 32768 : 32767);
  return out;
}
```

Run: `cd web && bun test tests/pcm.test.ts` → PASS.

- [ ] **Step 3: Worklet y captura (verificación manual en Task 15)**

`web/public/worklet/capture-processor.js`:

```javascript
// Junta el audio del mic en frames de 2048 samples (~128 ms a 16 kHz) y los postea al main thread.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let read = 0;
    while (read < channel.length) {
      const n = Math.min(channel.length - read, this.buffer.length - this.offset);
      this.buffer.set(channel.subarray(read, read + n), this.offset);
      this.offset += n; read += n;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer.slice(0));
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("capture-processor", CaptureProcessor);
```

`web/src/lib/capture.ts`:

```typescript
import { float32ToInt16 } from "./pcm";

// Pide el mic con cancelación de eco (crítico para que la IA no se auto-interrumpa),
// lo procesa a 16 kHz y entrega frames PCM16 listos para el WebSocket.
export async function startCapture(onFrame: (pcm: ArrayBuffer) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1, sampleRate: 16000 },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  await ctx.audioWorklet.addModule("/worklet/capture-processor.js");
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "capture-processor");
  node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
    onFrame(float32ToInt16(ev.data).buffer);
  };
  source.connect(node);
  return () => {
    node.disconnect(); source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
}
```

- [ ] **Step 4: Commit**

```bash
git add web/src/lib/pcm.ts web/src/lib/capture.ts web/public/worklet/capture-processor.js web/tests/pcm.test.ts
git commit -m "feat: captura de mic con AudioWorklet y conversión PCM16 testeada"
```

---

### Task 12: Reproductor con cola y clear

**Files:**
- Create: `web/src/lib/player.ts`

**Interfaces:**
- Consumes: `int16ToFloat32` de `pcm.ts` (Task 11).
- Produces: `class AudioQueuePlayer { constructor(sampleRate?: number); async resume(): Promise<void>; enqueue(chunk: ArrayBuffer): void; clear(): void; onDrained: (() => void) | null; close(): void }`. Usada por `connection.ts` (Task 13). `onDrained` dispara cuando la cola quedó vacía y terminó el último buffer (se usa para avisar `playback_done` al servidor).

- [ ] **Step 1: Implementar**

`web/src/lib/player.ts`:

```typescript
import { int16ToFloat32 } from "./pcm";

// Cola de reproducción sobre Web Audio: agenda cada chunk a continuación del anterior
// y soporta vaciado inmediato (barge-in). Crear/resumir el AudioContext requiere un
// gesto del usuario (autoplay policy): llamar resume() desde el click de "llamar".
export class AudioQueuePlayer {
  private ctx: AudioContext;
  private nextStart = 0;
  private sources = new Set<AudioBufferSourceNode>();
  onDrained: (() => void) | null = null;

  constructor(private sampleRate = 24000) {
    this.ctx = new AudioContext();
  }

  async resume(): Promise<void> {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  enqueue(chunk: ArrayBuffer): void {
    const float = int16ToFloat32(new Int16Array(chunk));
    const buffer = this.ctx.createBuffer(1, float.length, this.sampleRate);
    buffer.copyToChannel(float, 0);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const startAt = Math.max(this.ctx.currentTime, this.nextStart);
    source.start(startAt);
    this.nextStart = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.onDrained?.();
    };
  }

  clear(): void {
    for (const s of this.sources) { s.onended = null; try { s.stop(); } catch {} }
    this.sources.clear();
    this.nextStart = 0;
  }

  close(): void { this.clear(); void this.ctx.close(); }
}
```

- [ ] **Step 2: Verificación estática**

Run: `cd web && bun run build`
Expected: compila sin errores. (El comportamiento audible se valida en Task 15.)

- [ ] **Step 3: Commit**

```bash
git add web/src/lib/player.ts
git commit -m "feat: cola de reproducción Web Audio con clear para barge-in"
```

---

### Task 13: Conexión WebSocket, stores y consola de llamada

**Files:**
- Create: `web/src/lib/stores.ts`
- Create: `web/src/lib/connection.ts`
- Create: `web/src/components/CallControls.svelte`
- Modify: `web/src/App.svelte`

**Interfaces:**
- Consumes: `startCapture` (Task 11), `AudioQueuePlayer` (Task 12), tipos de `shared/protocol.ts`, servidor de Task 10.
- Produces:
  - `stores.ts`: `export const callState: Writable<CallState | "idle">`, `transcript: Writable<TranscriptEntry[]>` con `type TranscriptEntry = { who: "user" | "ai"; text: string; partial: boolean }`, `turns: Writable<TurnMetrics[]>`, `usage: Writable<UsageSnapshot | null>`, `lastError: Writable<string | null>`, `callConfig: Writable<CallConfig>`
  - `connection.ts`: `class CallConnection { async start(config: CallConfig): Promise<void>; hangUp(): void }` — actualiza los stores; el protocolo agrega un mensaje saliente `{ type: "playback_done" }` cuando la cola se vacía (agregarlo a `ClientMessage` en `shared/protocol.ts` y manejarlo en `index.ts` llamando a `session.handleAssistantSpoken()`).

- [ ] **Step 1: Extender el protocolo**

En `shared/protocol.ts` agregar a `ClientMessage`:

```typescript
  | { type: "playback_done" }
```

Y en `server/src/index.ts`, dentro del handler de mensajes string:

```typescript
      if (msg.type === "playback_done") live?.session.handleAssistantSpoken();
```

- [ ] **Step 2: Stores y conexión**

`web/src/lib/stores.ts`:

```typescript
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
    "Sos un asistente de voz argentino, amable y conciso. Respondés en frases cortas y naturales, como en una llamada telefónica.",
  voice: "aura-2-celeste-es",
  utteranceEndMs: 1000,
});
```

`web/src/lib/connection.ts`:

```typescript
import type { CallConfig, ServerEvent } from "../../../shared/protocol";
import { startCapture } from "./capture";
import { AudioQueuePlayer } from "./player";
import { callState, transcript, turns, usage, lastError } from "./stores";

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

function upsertPartial(list: { who: string; text: string; partial: boolean }[], entry: { who: "user"; text: string; partial: true }) {
  const rest = dropPartial(list, "user");
  return [...rest, entry];
}
function dropPartial(list: { who: string; text: string; partial: boolean }[], who: string) {
  return list.filter((e) => !(e.who === who && e.partial));
}
function appendAi(list: { who: string; text: string; partial: boolean }[], text: string) {
  const last = list.at(-1);
  if (last?.who === "ai") return [...list.slice(0, -1), { ...last, text: last.text + text }];
  return [...list, { who: "ai" as const, text, partial: false }];
}
```

- [ ] **Step 3: UI de llamada**

`web/src/components/CallControls.svelte`:

```svelte
<script lang="ts">
  import { CallConnection } from "../lib/connection";
  import { callState, callConfig, transcript, turns, usage } from "../lib/stores";

  let conn: CallConnection | null = null;

  async function toggleCall() {
    if ($callState === "idle") {
      transcript.set([]); turns.set([]); usage.set(null);
      conn = new CallConnection();
      await conn.start($callConfig);
    } else {
      conn?.hangUp(); conn = null;
    }
  }

  const labels: Record<string, string> = {
    idle: "Sin llamada", listening: "Escuchando…", thinking: "Pensando…", speaking: "Hablando",
  };
</script>

<div class="controls">
  <button class:active={$callState !== "idle"} on:click={toggleCall}>
    {$callState === "idle" ? "📞 Llamar" : "🔴 Colgar"}
  </button>
  <span class="state state-{$callState}">{labels[$callState]}</span>
</div>

<style>
  .controls { display: flex; align-items: center; gap: 1rem; }
  button { font-size: 1.2rem; padding: 0.6rem 1.4rem; cursor: pointer; }
  .state { font-weight: 600; }
  .state-listening { color: #2e7d32; }
  .state-thinking { color: #f9a825; }
  .state-speaking { color: #1565c0; }
</style>
```

`web/src/App.svelte` (versión de esta task; los paneles llegan en Task 14):

```svelte
<script lang="ts">
  import CallControls from "./components/CallControls.svelte";
  import { lastError } from "./lib/stores";
</script>

<main>
  <h1>Prince — llamada con IA</h1>
  <CallControls />
  {#if $lastError}<p class="error">{$lastError}</p>{/if}
</main>

<style>
  main { max-width: 960px; margin: 0 auto; padding: 2rem; font-family: system-ui, sans-serif; }
  .error { color: #c62828; }
</style>
```

- [ ] **Step 4: Verificación**

Run: `cd web && bun run build` y `cd server && bun test`
Expected: ambos en verde. Prueba en vivo (si hay keys): `bun run dev` en server y web, abrir la web, llamar, hablar y escuchar respuesta.

- [ ] **Step 5: Commit**

```bash
git add shared/protocol.ts server/src/index.ts web/src
git commit -m "feat: conexión WS del navegador, stores y consola de llamada"
```

---

### Task 14: Paneles de transcripción, métricas/consumo y configuración

**Files:**
- Create: `web/src/components/Transcript.svelte`
- Create: `web/src/components/MetricsPanel.svelte`
- Create: `web/src/components/ConfigPanel.svelte`
- Modify: `web/src/App.svelte`

**Interfaces:**
- Consumes: stores de Task 13.
- Produces: UI completa del prototipo.

- [ ] **Step 1: Transcripción**

`web/src/components/Transcript.svelte`:

```svelte
<script lang="ts">
  import { transcript } from "../lib/stores";
</script>

<section>
  <h2>Transcripción</h2>
  <div class="log">
    {#each $transcript as entry}
      <p class="entry {entry.who}" class:partial={entry.partial}>
        <strong>{entry.who === "user" ? "Vos" : "IA"}:</strong> {entry.text}
      </p>
    {/each}
  </div>
</section>

<style>
  .log { max-height: 300px; overflow-y: auto; border: 1px solid #ddd; padding: 0.5rem; border-radius: 6px; }
  .entry.user { color: #1565c0; }
  .entry.ai { color: #2e7d32; }
  .entry.partial { opacity: 0.5; font-style: italic; }
</style>
```

- [ ] **Step 2: Métricas y consumo**

`web/src/components/MetricsPanel.svelte`:

```svelte
<script lang="ts">
  import { turns, usage } from "../lib/stores";
</script>

<section>
  <h2>Métricas</h2>
  <table>
    <thead>
      <tr><th>Turno</th><th>STT final</th><th>1er token LLM</th><th>1er audio TTS</th><th>Interrumpido</th></tr>
    </thead>
    <tbody>
      {#each $turns as t}
        <tr>
          <td>{t.turnIndex + 1}</td>
          <td>{t.sttFinalMs} ms</td>
          <td>{t.llmFirstTokenMs} ms</td>
          <td>{t.ttsFirstAudioMs} ms</td>
          <td>{t.interrupted ? "sí" : "no"}</td>
        </tr>
      {/each}
    </tbody>
  </table>

  {#if $usage}
    <h3>Consumo de la llamada</h3>
    <ul>
      <li>STT: {$usage.sttSeconds.toFixed(1)} s de audio</li>
      <li>LLM: {$usage.llmInputTokens} tokens entrada / {$usage.llmOutputTokens} salida</li>
      <li>TTS: {$usage.ttsChars} caracteres</li>
      <li><strong>Costo estimado: ${$usage.estimatedCostUsd.toFixed(4)}</strong></li>
    </ul>
  {/if}
</section>

<style>
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #ddd; padding: 0.3rem 0.6rem; text-align: right; }
</style>
```

- [ ] **Step 3: Configuración**

`web/src/components/ConfigPanel.svelte`:

```svelte
<script lang="ts">
  import { callConfig, callState } from "../lib/stores";

  const voices = [
    { id: "aura-2-celeste-es", label: "Celeste (es)" },
    { id: "aura-2-estrella-es", label: "Estrella (es)" },
    { id: "aura-2-nestor-es", label: "Néstor (es)" },
  ];
</script>

<section>
  <h2>Configuración <small>(aplica en la próxima llamada)</small></h2>
  <fieldset disabled={$callState !== "idle"}>
    <label>Prompt del sistema
      <textarea rows="4" bind:value={$callConfig.systemPrompt}></textarea>
    </label>
    <label>Voz
      <select bind:value={$callConfig.voice}>
        {#each voices as v}<option value={v.id}>{v.label}</option>{/each}
      </select>
    </label>
    <label>Fin de turno (ms de silencio)
      <input type="number" min="300" max="3000" step="100" bind:value={$callConfig.utteranceEndMs} />
    </label>
  </fieldset>
</section>

<style>
  label { display: block; margin-bottom: 0.8rem; }
  textarea, select, input { display: block; width: 100%; margin-top: 0.3rem; }
</style>
```

Nota: verificar los ids reales de voces es contra los docs de Deepgram (misma nota de Task 1); si difieren, corregir la lista.

- [ ] **Step 4: Integrar en App**

`web/src/App.svelte` (final):

```svelte
<script lang="ts">
  import CallControls from "./components/CallControls.svelte";
  import Transcript from "./components/Transcript.svelte";
  import MetricsPanel from "./components/MetricsPanel.svelte";
  import ConfigPanel from "./components/ConfigPanel.svelte";
  import { lastError } from "./lib/stores";
</script>

<main>
  <h1>Prince — llamada con IA</h1>
  <CallControls />
  {#if $lastError}<p class="error">{$lastError}</p>{/if}
  <div class="grid">
    <div><Transcript /><ConfigPanel /></div>
    <MetricsPanel />
  </div>
</main>

<style>
  main { max-width: 1100px; margin: 0 auto; padding: 2rem; font-family: system-ui, sans-serif; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2rem; margin-top: 1.5rem; }
  .error { color: #c62828; }
</style>
```

- [ ] **Step 5: Verificar y commitear**

Run: `cd web && bun run build`
Expected: compila. Revisión visual con `bun run dev`.

```bash
git add web/src
git commit -m "feat: paneles de transcripción, métricas/consumo y configuración"
```

---

## Fase 5 — Integración y validación

### Task 15: Validación end-to-end y README

**Files:**
- Create: `README.md`
- Modify: lo que surja de la validación (bugs de integración)

**Interfaces:**
- Consumes: todo.
- Produces: prototipo validado y documentado.

- [ ] **Step 1: README con instrucciones de arranque**

`README.md`:

```markdown
# Prince — prototipo de llamada con IA por voz

Hablás por el micrófono y una IA te responde con audio en tiempo real, con interrupciones (barge-in), métricas de latencia/consumo y logs persistentes.

## Requisitos
- Bun ≥ 1.1
- API keys: [Deepgram](https://console.deepgram.com) y [Groq](https://console.groq.com) (ambas con tier gratuito)

## Arranque
1. `cp server/.env.example server/.env` y completar las keys.
2. Backend: `cd server && bun install && bun run dev` (puerto 3001)
3. Frontend: `cd web && bun install && bun run dev` (abre en http://localhost:5173)
4. Click en "Llamar", permitir el micrófono, hablar.

## Logs
- `logs/calls/<fecha>.jsonl` — todos los eventos de cada llamada (transcripciones, estados, métricas).
- `logs/summary.jsonl` — una línea por llamada: consumo por servicio y costo estimado.

## Tests
`cd server && bun test` · `cd web && bun test`

## Documentación de diseño
- Spec: `docs/superpowers/specs/2026-08-17-prototipo-voz-web-design.md`
- Plan: `docs/superpowers/plans/2026-08-17-prototipo-voz-web.md`
```

- [ ] **Step 2: Checklist de validación manual (ejecutar con keys reales)**

Con server y web corriendo:

1. **Llamada básica**: llamar, decir "hola, ¿cómo estás?" → la IA responde con audio en < 1.5 s percibido, transcripción visible de ambos lados.
2. **Latencias**: el panel muestra las tres latencias por turno; voz-a-voz (columna "1er audio TTS") < 1000 ms en promedio.
3. **Barge-in**: pedir "contame una historia larga" y a mitad de respuesta interrumpir hablando fuerte → la IA se calla de inmediato (sin cola sonando) y responde a lo nuevo.
4. **Eco**: con parlantes (sin auriculares), verificar que la voz de la IA no se auto-interrumpe (cancelación de eco activa).
5. **Consumo**: tras 2-3 turnos el panel muestra tokens/caracteres/segundos > 0 y un costo estimado coherente.
6. **Persistencia**: colgar, verificar que `logs/calls/*.jsonl` tiene los eventos y `logs/summary.jsonl` la línea de resumen. Reiniciar el server y confirmar que los archivos siguen.
7. **Config**: cambiar la voz y el prompt, llamar de nuevo → la IA usa la voz y personalidad nuevas.
8. **Errores**: arrancar el server con una key inválida de Groq → al llamar, la UI muestra el error en vez de quedar muda.

Cada ítem que falle se debuggea y corrige antes de seguir (usar superpowers:systematic-debugging).

- [ ] **Step 3: Commit final**

```bash
git add -A
git commit -m "docs: README y validación end-to-end del prototipo"
```

---

## Fuera de este plan (fases futuras ya contempladas por el diseño)

- **Telefonía**: nuevo transporte Twilio/Telnyx implementando el mismo contrato del WebSocket del navegador (audio in/out + `clear_audio`); Deepgram acepta mulaw 8 kHz directo.
- **Tools**: agregar detección de `tool_calls` en `GroqLlm.stream` y la rama correspondiente en `CallSession.runLlm` (frase puente → ejecutar → reinyectar → segunda pasada del LLM). Las interfaces actuales lo permiten sin reestructurar.
- **Reconexión automática** de los WS de Deepgram con backoff (el prototipo corta la llamada con error visible, que es aceptable para esta fase).
