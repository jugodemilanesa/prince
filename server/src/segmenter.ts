const MIN_SEGMENT_CHARS = 15;
const ABBREVIATIONS = ["Dr.", "Dra.", "Sr.", "Sra.", "Srta.", "p.ej.", "EE.UU.", "etc."];

export class SentenceSegmenter {
  private buffer = "";

  feed(text: string): string[] {
    this.buffer += text;
    const out: string[] = [];
    let searchFrom = 0;
    while (true) {
      const cut = this.findCut(searchFrom);
      if (cut === -1) break;
      const candidate = this.buffer.slice(0, cut).trim();
      if (candidate.length >= MIN_SEGMENT_CHARS) {
        out.push(candidate);
        this.buffer = this.buffer.slice(cut);
        searchFrom = 0;
      } else {
        searchFrom = cut; // frase muy corta: seguir buscando el próximo corte
      }
    }
    return out;
  }

  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest.length > 0 ? rest : null;
  }

  reset(): void {
    this.buffer = "";
  }

  // Devuelve el índice inmediatamente posterior a un fin de frase válido, o -1.
  private findCut(from: number): number {
    for (let i = from; i < this.buffer.length - 1; i++) {
      const ch = this.buffer[i];
      if (!".!?…".includes(ch)) continue;
      if (this.buffer[i + 1] !== " ") continue;
      if (ch === "." && /\d/.test(this.buffer[i - 1] ?? "") && /\d/.test(this.buffer[i + 2] ?? "")) continue;
      const upto = this.buffer.slice(0, i + 1);
      if (ABBREVIATIONS.some((a) => upto.endsWith(a))) continue;
      return i + 1;
    }
    return -1;
  }
}
