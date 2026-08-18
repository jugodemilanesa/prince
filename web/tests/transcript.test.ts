import { expect, test } from "bun:test";
import { appendAi, needsSpace } from "../src/lib/transcript";

test("concatena chunks de la IA con un espacio cuando falta", () => {
  let list = appendAi([], "Hola,");
  list = appendAi(list, "¿cómo");
  list = appendAi(list, "estás?");
  expect(list.at(-1)?.text).toBe("Hola, ¿cómo estás?");
});

test("no duplica el espacio si el chunk ya lo trae", () => {
  let list = appendAi([], "Hola ");
  list = appendAi(list, " ¿cómo");
  expect(list.at(-1)?.text).toBe("Hola  ¿cómo"); // raw: no se normaliza acá
});

test("needsSpace devuelve false si algún lado ya tiene espacio", () => {
  expect(needsSpace("Hola ", "mundo")).toBe(false);
  expect(needsSpace("Hola", " mundo")).toBe(false);
  expect(needsSpace("Hola", "mundo")).toBe(true);
  expect(needsSpace("", "mundo")).toBe(false);
});

test("arranca una entrada nueva si la última no es de la IA", () => {
  const list = appendAi([{ who: "user", text: "hola", partial: false }], "Claro,");
  expect(list).toHaveLength(2);
  expect(list.at(-1)).toEqual({ who: "ai", text: "Claro,", partial: false });
});
