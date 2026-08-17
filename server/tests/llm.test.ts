import { expect, test } from "bun:test";
import { GroqLlm } from "../src/llm";

function sseResponse(lines: string[]): Response {
  const body = new ReadableStream({
    start(controller) {
      for (const l of lines) controller.enqueue(new TextEncoder().encode(l + "\n\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

test("emite texto por chunk y el usage del último chunk", async () => {
  const fetchFn = (async () =>
    sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Hola" } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: " mundo" } }] })}`,
      `data: ${JSON.stringify({ choices: [], x_groq: { usage: { prompt_tokens: 10, completion_tokens: 2 } } })}`,
      "data: [DONE]",
    ])) as unknown as typeof fetch;
  const llm = new GroqLlm({ apiKey: "k", fetchFn });
  const chunks = [];
  for await (const c of llm.stream([{ role: "user", content: "hola" }], new AbortController().signal)) chunks.push(c);
  expect(chunks).toEqual([
    { text: "Hola" },
    { text: " mundo" },
    { usage: { inputTokens: 10, outputTokens: 2 } },
  ]);
});

test("una respuesta no-200 lanza error con el detalle", async () => {
  const fetchFn = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
  const llm = new GroqLlm({ apiKey: "k", fetchFn });
  const it = llm.stream([{ role: "user", content: "x" }], new AbortController().signal);
  await expect(it.next()).rejects.toThrow("Groq 500");
});
