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
