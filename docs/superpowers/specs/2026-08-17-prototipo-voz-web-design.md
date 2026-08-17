# Diseño: Prototipo web de llamada con IA por voz

**Fecha:** 2026-08-17
**Estado:** aprobado en diseño, pendiente de plan de implementación

## Objetivo

Prototipo web donde una persona habla por el micrófono y una IA le responde con audio en tiempo real, como en una llamada telefónica. El objetivo de esta fase es **entender y dominar el manejo del pipeline de voz** (latencias, interrupciones, segmentación) antes de integrarlo al entorno telefónico real.

### Metas futuras (condicionan el diseño, no se implementan ahora)

- Migrar la entrada/salida de audio del navegador a llamadas telefónicas reales (Twilio o Telnyx).
- La IA representará un negocio y usará tools (function calling) para consultar datos y ejecutar acciones.

## Decisiones tomadas

| Decisión | Elección | Motivo |
|---|---|---|
| Arquitectura | Pipeline construido a mano (sin framework) | Propiedad y comprensión total del código; el barge-in y las frases puente durante tools son puntos débiles reportados de Pipecat; código estable sin breaking changes de terceros |
| Lenguaje/stack | Backend: Bun + TypeScript (WebSocket nativo de `Bun.serve`); frontend: Vite + Svelte + TypeScript | Un solo lenguaje para todo el proyecto; Bun trae servidor WebSocket integrado sin dependencias; Svelte da paneles reactivos con poco código |
| STT | Deepgram Nova-3 streaming, `language=es` | Endpointing y eventos de voz integrados (`SpeechStarted`, `UtteranceEnd`); soporta mulaw 8kHz para la futura telefonía; USD 200 de crédito gratis |
| LLM | Llama vía Groq (API OpenAI-compatible, streaming) | Latencia de primer token más baja del mercado (~100–200 ms), tier gratuito; intercambiable por config |
| TTS | Deepgram Aura streaming, voz español latam/argentino | Baja latencia (TTFB < 200 ms), mismo vendor que STT |
| Idioma | Español (Argentina/Latam) | Mercado objetivo |
| UI | Consola de llamada + panel de debug + panel de configuración | El objetivo del prototipo es ver el manejo interno del pipeline |

## Arquitectura general

Dos piezas conectadas por un único WebSocket:

```
Navegador                    Backend (Node/TS)                  Servicios externos
─────────                    ─────────────────                  ──────────────────
Mic (AudioWorklet) ──audio──► Orquestador de llamada ◄──WS──► Deepgram STT (Nova-3 es)
Parlante (cola     ◄──audio── (máquina de estados)   ◄──HTTP─► Groq (Llama, streaming)
  Web Audio)       ◄─eventos─                        ◄──WS──► Deepgram TTS (Aura es)
Panel UI           ──config──►
```

- **Todo el pipeline vive en el backend.** El navegador es solo micrófono, parlante y panel de control.
- El navegador se comunica mediante una **interfaz de transporte genérica**: entra audio, sale audio, más un comando `clear` (vaciar cola de reproducción) y eventos de estado. La migración futura a telefonía consiste en escribir un transporte Twilio/Telnyx que implemente esta misma interfaz, sin tocar el resto del sistema. Deepgram acepta audio telefónico (mulaw 8 kHz) directamente, lo que hace realista esa migración.

## Componentes del backend

Cada componente es un módulo con una sola responsabilidad y una interfaz clara.

### 1. Orquestador (máquina de estados)

El corazón del sistema. Estados por llamada:

```
escuchando → pensando → hablando → escuchando
                ▲            │
                └────────────┘  (interrupción: usuario habla mientras la IA habla)
```

- `escuchando`: audio del usuario fluye al STT. Al recibir `UtteranceEnd` (fin de turno) con transcripción no vacía → `pensando`.
- `pensando`: se envía la transcripción + historial al LLM en streaming. Al llegar la primera frase segmentada al TTS → `hablando`.
- `hablando`: el audio TTS fluye al navegador. Si llega `SpeechStarted` del STT (el usuario interrumpe) → secuencia de barge-in → `escuchando`. Si la respuesta termina de reproducirse → `escuchando`.

El STT permanece activo en todos los estados (full-duplex): así se detectan interrupciones mientras la IA habla.

### 2. Cliente STT (Deepgram)

- WebSocket a `wss://api.deepgram.com/v1/listen`, modelo Nova-3, `language=es`, `interim_results`, `vad_events`, `utterance_end_ms` configurable.
- Emite eventos tipados hacia el orquestador: `partialTranscript`, `finalTranscript`, `speechStarted`, `utteranceEnd`.
- No se construye VAD propio: la detección de silencios/fin de turno la provee Deepgram. (La caja "Detectar silencios" del diagrama original queda delegada al proveedor.)
- Keepalive y reconexión automática con tope de reintentos.

### 3. Cliente LLM (Groq / OpenAI-compatible)

- Streaming de chat completions contra Groq; `AbortController` para cancelación inmediata a mitad de generación.
- Interfaz propia `LLMProvider` para que cambiar de proveedor (DeepSeek, OpenAI, Anthropic vía gateway compatible) sea un cambio de configuración.
- **Preparado para tools:** el loop de consumo del stream contempla desde el diseño la rama "detectar tool call → pausar segmentador → emitir frase puente → ejecutar tool → reinyectar resultado → segunda llamada al LLM". En el prototipo esta rama existe en la estructura pero sin tools reales registrados.
- Mantiene el historial de la conversación (memoria de la llamada).

### 4. Segmentador de frases

- Buffer que acumula tokens del stream del LLM y corta en frases completas para despacharlas al TTS apenas están listas (esto reduce la latencia percibida de forma drástica).
- Reglas: puntuación terminal (`.`, `!`, `?`, `…`) seguida de espacio o fin, mínimo de caracteres por segmento, lista de excepciones para abreviaturas ("Dr.", "Sr.", "p.ej.") y números decimales, flush del resto al terminar el stream.
- Componente puro y determinístico → cobertura completa con tests unitarios.

### 5. Cliente TTS (Deepgram Aura)

- WebSocket de texto→audio, voz en español latam/argentino (configurable), recibe frases del segmentador y devuelve chunks de audio que se reenvían al transporte.
- Soporta flush/cierre inmediato para el barge-in.

### 6. Controlador de barge-in

La parte más delicada. Al detectar `SpeechStarted` durante el estado `hablando`, ejecuta en secuencia explícita (evitando condiciones de carrera):

1. Abortar el stream del LLM (`AbortController`).
2. Descartar el contenido pendiente del segmentador.
3. Cerrar/flushear el stream TTS en curso.
4. Enviar comando `clear` al navegador (vaciar la cola de audio agendada).
5. Registrar en el historial qué parte de la respuesta alcanzó a decirse (para que el LLM no crea que dijo lo que no dijo).
6. Transicionar a `escuchando`.

**Presupuesto:** la IA debe callarse en menos de ~150 ms desde que el usuario empieza a hablar. Errores conocidos a evitar: cola de audio que sigue sonando tras interrumpir, LLM que sigue generando en el fondo, falsos positivos de interrupción por eco del propio TTS (mitigado con cancelación de eco del navegador).

### 7. Bus de eventos y métricas

- Cada etapa emite eventos con timestamp: transcripción parcial/final, fin de turno, primer token LLM, primera frase al TTS, primer chunk de audio, fin de reproducción, interrupciones, errores.
- Alimenta el panel de debug del frontend y permite calcular latencias por etapa y voz-a-voz por turno.
- **Consumo por etapa, por turno y acumulado por llamada** (cada servicio se mide en su unidad de facturación):
  - STT: segundos de audio procesados.
  - LLM: tokens de entrada y salida (Groq los reporta en el último chunk del stream con `include_usage`).
  - TTS: caracteres enviados.
  - Con estas unidades y una tabla de precios en la configuración se calcula el **costo estimado** por turno y por llamada.

### 8. Registro persistente (logging)

Las métricas y eventos no viven solo en la sesión: el backend los persiste en disco para poder analizarlos después.

- Formato: **JSONL** (un archivo por llamada en `logs/calls/`, ej. `2026-08-17T15-30-00.jsonl`), una línea por evento con timestamp, tipo, payload y consumos. Legible con cualquier herramienta, fácil de importar a una base de datos más adelante si hace falta.
- Al finalizar cada llamada se escribe además una línea-resumen en `logs/summary.jsonl`: duración, cantidad de turnos, interrupciones, latencias promedio/p95, consumo total por servicio y costo estimado. Esto permite ver la evolución del proyecto entre sesiones (¿bajó la latencia? ¿cuánto llevo gastado?) sin abrir los logs detallados.
- El panel de debug muestra la llamada en curso desde el bus de eventos en vivo; los archivos son la memoria histórica.

## Frontend

### Consola de llamada

- Botón llamar / colgar.
- Indicador grande de estado: escuchando / pensando / hablando / interrumpido.

### Audio

- **Captura:** `getUserMedia` con `echoCancellation: true` (crítico: evita que la IA se escuche a sí misma y se auto-interrumpa) + `AudioWorklet` que emite PCM lineal 16-bit a 16 kHz en frames de ~100–250 ms por el WebSocket.
- **Reproducción:** cola sobre Web Audio API (`AudioContext` + `AudioBufferSourceNode` agendados por tiempo acumulado), con vaciado inmediato al recibir `clear`. Manejo de la autoplay policy: el `AudioContext` se crea/reanuda dentro del click de "llamar".

### Panel de debug

- Transcripción en vivo de ambos lados (parciales del usuario en gris, finales en firme; respuesta de la IA a medida que se genera).
- Métricas por turno: latencia STT (fin de habla → transcripción final), primer token del LLM, primer audio del TTS, latencia total voz-a-voz. Log de eventos de interrupción y errores.
- Consumo en vivo: tokens del LLM (entrada/salida), caracteres de TTS y segundos de STT por turno, con acumulado y costo estimado de la llamada.

### Panel de configuración

- Prompt del sistema, voz TTS, umbral de fin de turno (`utterance_end_ms`).
- Los cambios se aplican al iniciar la siguiente llamada (no en caliente).

## Manejo de errores

- Reconexión automática con backoff y tope de reintentos para los WebSockets de Deepgram (STT y TTS); keepalive durante silencios.
- Si un servicio falla a mitad de llamada, la UI muestra el error claramente (la llamada nunca se queda "muda" sin explicación).
- Cancelaciones (barge-in, colgar) distinguidas de errores reales en el manejo de excepciones.

## Testing

- **Tests unitarios** sobre lo determinístico y delicado:
  - Segmentador de frases: cortes correctos, abreviaturas, decimales, mínimos, flush final.
  - Máquina de estados del orquestador: todas las transiciones, en especial las de interrupción (con clientes STT/LLM/TTS falsos).
- **Validación manual** del comportamiento en vivo (latencia percibida, naturalidad del barge-in) usando el propio panel de debug.

## Latencia objetivo

- Voz-a-voz (fin de habla del usuario → primer audio de respuesta): **< 1 segundo** como meta, ~600 ms como ideal alcanzable según implementaciones de referencia.
- Interrupción (usuario habla → IA en silencio): **< 150 ms**.

## Costos del prototipo

- Groq: tier gratuito.
- Deepgram: USD 200 de crédito inicial (~45.000 minutos de STT).
- Desarrollo y pruebas: prácticamente sin costo.

## Fuera de alcance (esta fase)

- Telefonía real (Twilio/Telnyx), números de teléfono, SIP.
- Tools reales / representación de un negocio (solo queda la estructura preparada).
- Autenticación, multiusuario, persistencia de conversaciones, despliegue en producción.
