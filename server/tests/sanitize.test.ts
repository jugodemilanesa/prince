import { expect, test } from "bun:test";
import { sanitizeForSpeech } from "../src/sanitize";

test("quita negritas e itálicas markdown", () => {
  expect(sanitizeForSpeech("**Starry Night** de Van Gogh y *El grito*")).toBe(
    "Starry Night de Van Gogh y El grito",
  );
});

test("quita bullets y listas numeradas al inicio de línea", () => {
  expect(sanitizeForSpeech("• Libro: El amor.\n- Pintura: Las Meninas.\n1. Primero.")).toBe(
    "Libro: El amor. Pintura: Las Meninas. Primero.",
  );
});

test("convierte URLs y links markdown en frase hablable", () => {
  expect(sanitizeForSpeech("Mirá <https://x.com/a> y [acá](https://x.com/b)")).toBe(
    "Mirá en el enlace y acá",
  );
});

test("quita emojis", () => {
  expect(sanitizeForSpeech("👉 Hola 📞 cómo va 🔍")).toBe(" Hola cómo va ");
});

test("colapsa nuevas líneas y espacios", () => {
  expect(sanitizeForSpeech("Una frase.\n\nOtra frase.")).toBe("Una frase. Otra frase.");
});

test("devuelve solo espacios si el texto era markdown/emojis", () => {
  expect(sanitizeForSpeech("👉 ** ** 👉").trim()).toBe("");
});
