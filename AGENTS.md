# AGENTS.md

Prototipo de llamada de voz con IA en tiempo real (barge-in). Monorepo de dos apps Bun independientes, **sin workspace raíz**:

- `server/` — backend Bun + TypeScript, WebSocket en `ws://localhost:3001/ws`.
- `web/` — frontend Vite + Svelte 5 en `http://localhost:5173`.
- `shared/protocol.ts` — tipos del contrato WS, única fuente de verdad entre server y web. Se importa por ruta relativa (`../../shared/protocol`), no es un paquete. Cambiarlo primero si se toca el protocolo.

Todo el código, tests y commits están en español rioplatense; mantener el estilo.

## Comandos

- Servidor: `cd server && bun run dev` (watch, puerto 3001). Requiere `server/.env` (`cp server/.env.example server/.env`) con `DEEPGRAM_API_KEY` y `GROQ_API_KEY`; sin keys lanza error al arrancar (`config.ts:loadEnv`).
- Web: `cd web && bun run dev`.
- Tests: `cd server && bun test` · `cd web && bun test`. Todos mockean los servicios externos (fake fetch/WebSocket, LLM falso); corren sin red ni API keys.
- Typecheck web: `cd web && bun run check` (svelte-check + tsc). El server **no tiene** script de typecheck.

## Arquitectura

- Pipeline: mic (PCM16 @16 kHz) → Deepgram STT (`nova-3`) → Groq LLM streaming → `SentenceSegmenter` (corta el stream en frases, p.ej. para hablar mientras llega el resto) → Deepgram TTS → navegador (PCM16 @24 kHz).
- WS: mensajes binarios = audio (mic in / TTS out); JSON = eventos de control definidos en `shared/protocol.ts`.
- `CallSession` (`orchestrator.ts`) es la máquina de estados (listening/thinking/speaking). Barge-in: un `speech_started` durante speaking **se confirma con un `partial`** (ventana `BARGE_IN_CONFIRM_MS`); recién entonces aborta el LLM, resetea el segmenter, hace `tts.cancel()` y manda `clear_audio`.
- La salida del LLM se pasa por `sanitizeForSpeech` (`sanitize.ts`) antes de llegar al TTS: quita markdown/emojis/links para que el TTS no los deletree. Se aplica en `runLlm` antes de `assistant_text` y del segmenter.
- Métricas de latencia por turno y consumo/costo se calculan server-side (`metrics.ts`, precios en `PRICING` de `config.ts`). `TURN_DEBOUNCE_MS` y `BARGE_IN_CONFIRM_MS` también viven en `config.ts`.
- Logs JSONL en `logs/` (gitignored), **relativo al CWD**: correr el server desde `server/` para que caigan en `server/logs/`. El log de llamada registra los eventos del STT (`stt_event`) para diagnosticar barge-in/finals vacíos.
- Web: `AudioQueuePlayer` usa Web Audio; hay que llamar `resume()` dentro del gesto de click ("Llamar") por la autoplay policy. La captura usa un AudioWorklet en `web/public/worklet/capture-processor.js`.

## Gotchas

- Deepgram rechaza `utterance_end_ms < 1000` (HTTP 400); `stt.ts` lo clampa con `Math.max(1000, ...)`. No bajarlo.
- No mezclar tasas de muestreo: STT 16 kHz, TTS 24 kHz; usar `pcm.ts` para conversiones.
- `sanitizeForSpeech` **no recorta los extremos** del chunk: el `SentenceSegmenter` corta en "puntuación + espacio", y recortar el espacio final rompe la segmentación (frases sin cortar → estado colgado en `thinking`); recortar el espacio inicial pegaba las palabras entre chunks. Los extremos se limpian solos al emitir cada frase.
- El debounce de turno (`TURN_DEBOUNCE_MS`, 400 ms) es un trade-off deliberado entre latencia y preguntas incompletas; no bajarlo sin evaluar finals prematuros. Ver README "Latencia y trade-offs".
- Documentos de diseño: `docs/superpowers/specs/` y `plans/` (el plan puede quedar desactualizado; el código manda).
