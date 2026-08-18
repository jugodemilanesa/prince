import type { CallConfig } from "../../shared/protocol";

export const DEFAULT_CALL_CONFIG: CallConfig = {
  systemPrompt:
    "Sos un asistente de voz argentino, amable y conciso. Respondés en frases cortas y naturales, como en una llamada telefónica. Arrancá tu respuesta con una frase muy corta (de 1 a 4 palabras) y recién después desarrollá el resto. Respondé en prosa, sin markdown, listas, enlaces ni emojis.",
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

// Tiempos del pipeline. Ajustables sin tocar lógica.
// Debounce del disparo temprano: tras el `final` del STT se espera este margen antes de lanzar el LLM.
// Presupuesto de silencio total = endpointing (300) + este valor (~700 ms). Más bajo = respuestas más
// rápidas pero riesgo de responder preguntas incompletas (pausas medias de oración). El STT no emite
// puntuación final, así que no hay heurística por puntuación.
export const TURN_DEBOUNCE_MS = 400;
// Ventana de confirmación del barge-in: un `speech_started` durante speaking solo corta si dentro de
// este margen llega un `partial` con texto (interrupción real). Sin partial, era el eco del TTS.
export const BARGE_IN_CONFIRM_MS = 700;

export function loadEnv(): { deepgramKey: string; groqKey: string } {
  const deepgramKey = process.env.DEEPGRAM_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  if (!deepgramKey || !groqKey) {
    throw new Error("Faltan DEEPGRAM_API_KEY o GROQ_API_KEY en server/.env");
  }
  return { deepgramKey, groqKey };
}

export const GROQ_MODEL = "openai/gpt-oss-20b";
export const STT_SAMPLE_RATE = 16000;
export const TTS_SAMPLE_RATE = 24000;
