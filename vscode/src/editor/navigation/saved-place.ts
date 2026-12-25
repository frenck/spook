import { Range, TabInputText, type TextDocument, window } from "vscode";

import type { SavedPlace } from "../../connection/handoff.ts";
import { validationLocations } from "./yaml-path.ts";

const partOfWord = /[\p{L}\p{N}_]/u;

// `light.hall` is not written in `light.hallway`.
function wordIn(text: string, word: string) {
  for (
    let start = text.indexOf(word);
    start >= 0;
    start = text.indexOf(word, start + 1)
  ) {
    const end = start + word.length;
    if (
      !partOfWord.test(text.charAt(start - 1)) &&
      !partOfWord.test(text.charAt(end))
    )
      return { start, end };
  }
}

// Home Assistant looked in what is saved. The draft can have changes, so only
// the same text on the same path is that place. Anything else is a guess.
export function placeIn(text: string, { path, text: written }: SavedPlace) {
  let found;
  try {
    found = validationLocations(text)(path);
  } catch {
    // Somebody is halfway through a line.
    return;
  }
  if (!found.exact) return;

  for (const span of [found.value, found.key]) {
    const at = span && wordIn(text.slice(span.start, span.end), written);
    if (at) return { start: span.start + at.start, end: span.start + at.end };
  }
}

// VS Code opens a second tab when the first one is in another group.
function groupOf(doc: TextDocument) {
  const { activeTabGroup, all } = window.tabGroups;
  return [activeTabGroup, ...all].find((group) =>
    group.tabs.some(
      ({ input }) =>
        input instanceof TabInputText &&
        input.uri.toString() === doc.uri.toString(),
    ),
  );
}

// Without a known place, the cursor stays where it was.
export async function showSaved(doc: TextDocument, place?: SavedPlace) {
  const span = place && placeIn(doc.getText(), place);

  await window.showTextDocument(doc, {
    preview: false,
    viewColumn: groupOf(doc)?.viewColumn,
    ...(span && {
      selection: new Range(
        doc.positionAt(span.start),
        doc.positionAt(span.end),
      ),
    }),
  });
}
