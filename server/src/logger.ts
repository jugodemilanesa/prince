import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export class CallLogger {
  readonly callFile: string;
  private summaryFile: string;

  constructor(baseDir: string, private callId: string, private now: () => number = Date.now) {
    const callsDir = join(baseDir, "calls");
    mkdirSync(callsDir, { recursive: true });
    this.callFile = join(callsDir, `${callId}.jsonl`);
    this.summaryFile = join(baseDir, "summary.jsonl");
  }

  log(type: string, payload: Record<string, unknown> = {}): void {
    appendFileSync(this.callFile, JSON.stringify({ ts: this.now(), type, ...payload }) + "\n");
  }

  writeSummary(summary: Record<string, unknown>): void {
    appendFileSync(this.summaryFile, JSON.stringify({ ts: this.now(), callId: this.callId, ...summary }) + "\n");
  }
}
