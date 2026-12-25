export type TextEdit = { start: number; end: number; text: string };

// The edits have to be in the order of the text.
export function appliedText(text: string, edits: readonly TextEdit[]) {
  let result = "";
  let position = 0;
  for (const edit of edits) {
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }
  return result + text.slice(position);
}

// How often a text names this, and not something longer with this in it. What
// can be part of a longer name is up to whoever asks.
export function mentions(text: string, id: string, partOfName: RegExp) {
  let count = 0;
  for (
    let start = text.indexOf(id);
    start >= 0 && id;
    start = text.indexOf(id, start + id.length)
  ) {
    const before = text[start - 1] ?? "";
    const after = text[start + id.length] ?? "";
    if (!partOfName.test(before) && !partOfName.test(after)) count++;
  }
  return count;
}
