# Prince — prototipo de llamada con IA por voz

Hablás por el micrófono y una IA te responde con audio en tiempo real, con interrupciones (barge-in), métricas de latencia/consumo y logs persistentes.

## Requisitos
- Bun ≥ 1.1
- API keys: [Deepgram](https://console.deepgram.com) y [Groq](https://console.groq.com) (ambas con tier gratuito)

## Arranque

1. Configurar las keys:
   ```
   cp server/.env.example server/.env
   ```
   Completar `DEEPGRAM_API_KEY` y `GROQ_API_KEY`. Sin keys, el server lanza error al arrancar.

2. Backend (puerto 3001, WebSocket en `ws://localhost:3001/ws`):
   ```
   cd server && bun install && bun run dev
   ```
   Importante: correrlo desde `server/` para que los logs caigan en `server/logs/` (las rutas son relativas al CWD). El comando `bun run dev` usa watch y se recarga solo.

3. Frontend (http://localhost:5173):
   ```
   cd web && bun install && bun run dev
   ```

4. Abrir http://localhost:5173, click en "Llamar", permitir el micrófono y hablar.

Verificación rápida del server: `curl http://localhost:3001/` debería responder `prince server ok`.

## Scripts

| App | Comando | Qué hace |
|-----|---------|----------|
| server | `bun run dev` | Arranca en watch, puerto 3001 |
| server | `bun test` | Tests (mockean servicios externos, corren sin keys ni red) |
| web | `bun run dev` | Vite dev server, puerto 5173 |
| web | `bun test` | Tests de lógica pura |
| web | `bun run check` | Typecheck (svelte-check + tsc) |

El server **no tiene** script de typecheck.

## Logs
- `logs/calls/<fecha>.jsonl` — todos los eventos de cada llamada (transcripciones, estados, métricas, eventos del STT).
- `logs/summary.jsonl` — una línea por llamada: consumo por servicio y costo estimado.

## Latencia y trade-offs

El turno se dispara con la **transcripción final del STT** + un debounce (`TURN_DEBOUNCE_MS`, 400 ms en `server/src/config.ts`), en vez de esperar el `utterance_end` de Deepgram (que exige ≥ 1000 ms de silencio). Esto ahorra ~600 ms por turno.

- **Presupuesto de silencio** = `endpointing` (300 ms) + debounce (400 ms) ≈ 700 ms. Más bajo → respuestas más rápidas pero riesgo de lanzar el LLM con una **pregunta incompleta** (pausa media de oración > 700 ms). El STT **no emite puntuación final**, así que no hay heurística por puntuación.
- Cada turno paga el debounce completo (todos los turnos): +100 ms de debounce = +100 ms de latencia en cada respuesta. Con 400 ms seguimos ahorrando ~600 ms vs el trigger viejo.
- Las continuaciones que llegan durante `thinking` se absorben con un **reinicio** (aborta el LLM y relanza con el texto completo); las que llegan después de hablar se convierten en un turno nuevo.
- El **barge-in** tiene una ventana de confirmación (`BARGE_IN_CONFIRM_MS`, 700 ms): un `speech_started` durante `speaking` solo corta si llega un `partial` con texto (interrupción real). Sin partial era el **eco del TTS** (la voz de la IA captada por el mic) que auto-cortaba las respuestas a los ~100 ms. Costo: las interrupciones reales tardan ~500–700 ms en cortar.

## Documentación de diseño
- Spec: `docs/superpowers/specs/2026-08-17-prototipo-voz-web-design.md`
- Plan: `docs/superpowers/plans/2026-08-17-prototipo-voz-web.md`
