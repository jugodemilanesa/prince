import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CallLogger } from "../src/logger";

test("escribe una línea JSONL por evento en el archivo de la llamada", () => {
  const dir = mkdtempSync(join(tmpdir(), "prince-logs-"));
  const logger = new CallLogger(dir, "call-001", () => 1234);
  logger.log("state", { state: "listening" });
  logger.log("final_transcript", { text: "hola" });
  const lines = readFileSync(logger.callFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toEqual([
    { ts: 1234, type: "state", state: "listening" },
    { ts: 1234, type: "final_transcript", text: "hola" },
  ]);
});

test("writeSummary agrega al summary.jsonl compartido", () => {
  const dir = mkdtempSync(join(tmpdir(), "prince-logs-"));
  new CallLogger(dir, "a", () => 1).writeSummary({ turns: 3 });
  new CallLogger(dir, "b", () => 2).writeSummary({ turns: 5 });
  const lines = readFileSync(join(dir, "summary.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toEqual([
    { ts: 1, callId: "a", turns: 3 },
    { ts: 2, callId: "b", turns: 5 },
  ]);
});
