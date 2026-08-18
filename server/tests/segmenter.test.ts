import { expect, test } from "bun:test";
import { SentenceSegmenter } from "../src/segmenter";

test("corta en puntuación terminal seguida de espacio", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Hola, ¿cómo estás? ")).toEqual(["Hola, ¿cómo estás?"]);
});

test("acumula tokens hasta tener una frase completa", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Hola, ")).toEqual([]);
  expect(s.feed("¿cómo ")).toEqual([]);
  expect(s.feed("estás? Bien.")).toEqual(["Hola, ¿cómo estás?"]);
  expect(s.flush()).toBe("Bien.");
});

test("no corta en abreviaturas ni decimales", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("El Dr. Pérez cobra 3.14 dólares por hora, ¿sabías? ")).toEqual([
    "El Dr. Pérez cobra 3.14 dólares por hora, ¿sabías?",
  ]);
});

test("la primera frase del turno se emite aunque sea corta", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Sí. ")).toEqual(["Sí."]);
});

test("las frases cortas posteriores se unen a la siguiente", () => {
  const s = new SentenceSegmenter();
  expect(s.feed("Sí. ")).toEqual(["Sí."]);
  expect(s.feed("Claro. ")).toEqual([]);
  expect(s.feed("Hagámoslo mañana a la mañana. ")).toEqual([
    "Claro. Hagámoslo mañana a la mañana.",
  ]);
});

test("reset vuelve a habilitar la primera frase corta", () => {
  const s = new SentenceSegmenter();
  s.feed("Sí. ");
  s.feed("No. ");
  s.reset();
  expect(s.feed("Bueno. ")).toEqual(["Bueno."]);
});

test("flush devuelve el resto y null si no hay nada", () => {
  const s = new SentenceSegmenter();
  s.feed("Una frase sin cerrar");
  expect(s.flush()).toBe("Una frase sin cerrar");
  expect(s.flush()).toBeNull();
});

test("reset descarta lo pendiente (barge-in)", () => {
  const s = new SentenceSegmenter();
  s.feed("Esto quedó a mitad de camino");
  s.reset();
  expect(s.flush()).toBeNull();
});
