// Limpia la salida del LLM para que el TTS no lea markdown, enlaces ni emojis
// (el TTS los deletrea literal: "asterisco asterisco", "👉", la URL completa).
export function sanitizeForSpeech(text: string): string {
  const lines = text.split("\n").map((line) =>
    line
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")          // links markdown → solo el texto visible
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")           // bullets y listas numeradas al inicio de línea
      .replace(/https?:\/\/\S+/gi, "en el enlace")       // URLs sueltas → frase hablable
  );
  // NO recortar los extremos: el segmenter corta en "puntuación + espacio", y el espacio inicial
  // de un chunk es el separador con el final del chunk anterior (si se borra, las palabras quedan juntas).
  return lines
    .join(" ")
    .replace(/[*_`#>|<>\[\]]/g, "")                      // restos de markdown
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, "")  // emojis
    .replace(/\s+/g, " ");                               // colapsar espacios y nuevas líneas
}
