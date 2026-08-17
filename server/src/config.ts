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
