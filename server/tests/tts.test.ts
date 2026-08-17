import { expect, test } from "bun:test";
import { DeepgramTts } from "../src/tts";

class FakeWs {
  sent: unknown[] = [];
  readyState = 1; // OPEN
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  send(data: unknown) { this.sent.push(data); }
  close() { this.readyState = 3; }
}

function make() {
  const ws = new FakeWs();
  const audio: Uint8Array[] = [];
  const tts = new DeepgramTts({
    apiKey: "k", voice: "aura-2-celeste-es",
    onAudio: (c) => audio.push(c),
    onError: () => {},
    wsFactory: () => ws as unknown as WebSocket,
  });
  return { ws, audio, tts };
}

test("speak envía Speak + Flush y cuenta caracteres", () => {
  const { ws, tts } = make();
  tts.speak("Hola, ¿cómo estás?");
  expect(ws.sent).toEqual([
    JSON.stringify({ type: "Speak", text: "Hola, ¿cómo estás?" }),
    JSON.stringify({ type: "Flush" }),
  ]);
  expect(tts.charsSent).toBe("Hola, ¿cómo estás?".length);
});

test("los frames binarios entrantes salen por onAudio", () => {
  const { ws, audio } = make();
  ws.onmessage!({ data: new Uint8Array([1, 2, 3]).buffer });
  expect(audio.length).toBe(1);
});

test("cancel envía Clear y descarta el audio posterior hasta el próximo speak", () => {
  const { ws, audio, tts } = make();
  tts.speak("Una frase larga que va a ser interrumpida.");
  tts.cancel();
  ws.onmessage!({ data: new Uint8Array([9]).buffer }); // audio rezagado del server
  expect(audio.length).toBe(0);
  expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: "Clear" }));
  tts.speak("Nueva respuesta.");
  ws.onmessage!({ data: new Uint8Array([7]).buffer });
  expect(audio.length).toBe(1);
});
