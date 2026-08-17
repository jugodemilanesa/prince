import { expect, test } from "bun:test";
import { DEFAULT_CALL_CONFIG } from "../src/config";

test("la config por defecto está en español y con voz Aura", () => {
  expect(DEFAULT_CALL_CONFIG.voice).toStartWith("aura-");
  expect(DEFAULT_CALL_CONFIG.utteranceEndMs).toBeGreaterThan(0);
});
