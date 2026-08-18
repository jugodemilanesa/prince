import { expect, test } from "bun:test";
import { VoiceDetector } from "../src/lib/vad";

// 4 frames de warmup + baseline ~0.1 → threshold ~0.16; voz a 0.3 la supera con 2 frames.

test("no detecta voz durante el warmup aunque el nivel suba", () => {
  const vad = new VoiceDetector();
  const out = [0.05, 0.1, 0.12, 0.4, 0.4].map((l) => vad.update(l, true));
  expect(out.every((v) => v === false)).toBe(true);
});

test("detecta voz sostenida por encima del baseline", () => {
  const vad = new VoiceDetector();
  for (let i = 0; i < 8; i++) vad.update(0.1, true); // warmup + baseline del eco
  expect(vad.update(0.3, true)).toBe(false); // 1er frame alto: sin confirmar aún
  expect(vad.update(0.3, true)).toBe(true);  // 2do frame: confirmado
});

test("no dispara con eco constante (el baseline se adapta)", () => {
  const vad = new VoiceDetector();
  const out = Array.from({ length: 20 }, () => vad.update(0.12, true));
  expect(out.every((v) => v === false)).toBe(true);
});

test("deja de reportar voz cuando el nivel baja", () => {
  const vad = new VoiceDetector();
  for (let i = 0; i < 8; i++) vad.update(0.1, true);
  vad.update(0.3, true); vad.update(0.3, true);
  expect(vad.update(0.08, true)).toBe(false);
});

test("se resetea cuando la IA deja de hablar (aiSpeaking=false)", () => {
  const vad = new VoiceDetector();
  for (let i = 0; i < 8; i++) vad.update(0.1, true);
  vad.update(0.3, true); vad.update(0.3, true);
  expect(vad.update(0.1, false)).toBe(false); // resetea
  expect(vad.update(0.3, false)).toBe(false); // sigue sin armado
});
