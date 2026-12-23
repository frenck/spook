import type { TextDocument } from "vscode";

// One line, one voice. The most important one speaks, and the hover has the
// rest. A recorded run opens as a document of its own, so its outcome never
// has company at the end of a line.
const voices = ["problem", "live", "name"] as const;
type Voice = (typeof voices)[number];

export function lineEnds() {
  const claims = new WeakMap<TextDocument, Map<Voice, Set<number>>>();
  const listeners: { voice: Voice; run: (doc: TextDocument) => void }[] = [];

  // The lines somebody wants to write behind. Whoever has to make room for
  // that, or gets room back, hears it.
  function claim(doc: TextDocument, voice: Voice, lines: Iterable<number>) {
    const wanted = new Set(lines);
    const claimed = claims.get(doc) ?? new Map<Voice, Set<number>>();
    claims.set(doc, claimed);
    const previous = claimed.get(voice);
    if (
      (previous?.size ?? 0) === wanted.size &&
      [...wanted].every((line) => previous?.has(line))
    )
      return;
    claimed.set(voice, wanted);
    for (const listener of listeners)
      if (voices.indexOf(listener.voice) > voices.indexOf(voice))
        listener.run(doc);
  }

  function free(doc: TextDocument, voice: Voice, line: number) {
    const claimed = claims.get(doc);
    return !voices
      .slice(0, voices.indexOf(voice))
      .some((other) => claimed?.get(other)?.has(line));
  }

  return {
    claim,
    free,
    onDidChange(voice: Voice, run: (doc: TextDocument) => void) {
      listeners.push({ voice, run });
    },
  };
}

export type LineEnds = ReturnType<typeof lineEnds>;
