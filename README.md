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
