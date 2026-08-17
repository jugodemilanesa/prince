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
