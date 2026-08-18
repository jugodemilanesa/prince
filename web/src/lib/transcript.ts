import type { TranscriptEntry } from "./stores";

// Los chunks de texto de la IA llegan por partes. Al concatenarlos hay que garantizar
// un espacio en la frontera para que las palabras no queden pegadas (el chunk nuevo puede
// no traer espacio inicial ni el previo espacio final).
export function needsSpace(a: string, b: string): boolean {
  return a.length > 0 && b.length > 0 && !/\s$/.test(a) && !/^\s/.test(b);
}

export function appendAi(list: TranscriptEntry[], text: string): TranscriptEntry[] {
  const last = list.at(-1);
  if (last?.who === "ai") {
    const sep = needsSpace(last.text, text) ? " " : "";
    return [...list.slice(0, -1), { ...last, text: last.text + sep + text }];
  }
  return [...list, { who: "ai" as const, text, partial: false }];
}

export function upsertPartial(list: TranscriptEntry[], entry: TranscriptEntry & { who: "user"; partial: true }): TranscriptEntry[] {
  return [...dropPartial(list, "user"), entry];
}

export function dropPartial(list: TranscriptEntry[], who: "user" | "ai"): TranscriptEntry[] {
  return list.filter((e) => !(e.who === who && e.partial));
}
