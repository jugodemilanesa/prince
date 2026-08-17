import { GROQ_MODEL } from "./config";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type LlmChunk = { text?: string; usage?: { inputTokens: number; outputTokens: number } };

export interface LlmProvider {
  stream(messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<LlmChunk>;
}

export class GroqLlm implements LlmProvider {
  private fetchFn: typeof fetch;
  private model: string;

  constructor(private opts: { apiKey: string; model?: string; fetchFn?: typeof fetch }) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.model = opts.model ?? GROQ_MODEL;
  }

  async *stream(messages: ChatMessage[], signal: AbortSignal): AsyncGenerator<LlmChunk> {
    const res = await this.fetchFn("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal,
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.model, messages, stream: true, stream_options: { include_usage: true } }),
    });
    if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") return;
        const msg = JSON.parse(data);
        const text = msg.choices?.[0]?.delta?.content;
        if (text) yield { text };
        const u = msg.x_groq?.usage ?? msg.usage;
        if (u) yield { usage: { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens } };
      }
    }
  }
}
