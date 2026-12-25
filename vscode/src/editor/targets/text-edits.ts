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
