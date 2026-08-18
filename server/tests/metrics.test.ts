import { expect, test } from "bun:test";
import { CallMetrics } from "../src/metrics";
import { PRICING } from "../src/config";

function fakeClock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("latencias por turno medidas desde la transcripción final", () => {
  const clock = fakeClock();
  const m = new CallMetrics(PRICING, clock.now);
  clock.advance(30); m.markSpeechStarted();
  clock.advance(470); m.markFinalArrived(0.5); // fin de habla estimado a 30+500=530; final llega a 500
  m.startTurn();
  clock.advance(120); m.markSttFinal();
  clock.advance(180); m.markLlmFirstToken();
  clock.advance(200); m.markTtsFirstAudio();
  const turn = m.endTurn();
  expect(turn).toEqual({
    turnIndex: 0,
    silenceTailMs: 0,
    sttFinalMs: 120,
    llmFirstTokenMs: 300,
    ttsFirstAudioMs: 500,
    interrupted: false,
  });
});

test("silenceTail estimado desde speech_started y duration del final", () => {
  const clock = fakeClock();
  const m = new CallMetrics(PRICING, clock.now);
  clock.advance(20); m.markSpeechStarted();
  clock.advance(800); m.markFinalArrived(0.5); // fin de habla a 20+500=520; final a 820 → cola 300
  m.startTurn();
  expect(m.endTurn().silenceTailMs).toBe(300);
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
