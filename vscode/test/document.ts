import { Position, Range } from "./vscode.ts";

// The text of a document, or a function when that text changes under way.
type Text = string | (() => string);
const reading = (text: Text) => (typeof text === "string" ? () => text : text);

// An open document, with what a test wants to be different. A position in it is
// an offset, which is all that most code needs: it gets positions from the
// document, and gives them back.
export function fakeDocument(text: Text, own: object = {}): any {
  const read = reading(text);

  return {
    version: 1,
    isClosed: false,
    isDirty: false,
    getText: (range?: Range) =>
      range ? read().slice(range.start, range.end) : read(),
    positionAt: (offset: number) => offset,
    offsetAt: (position: number) => position,
    ...own,
  };
}

// The same for code that does look at lines. A position still remembers its
// offset, for a test to cut the text with. That does not count when a test
// compares two of them.
export function linedDocument(text: Text, own: object = {}): any {
  const read = reading(text);
  const lines = () => read().split("\n");
  const offsetAt = ({ line, character }: Position) =>
    lines().slice(0, line).join("\n").length + (line && 1) + character;

  return Object.assign(
    {
      ...fakeDocument(text),
      get lineCount() {
        return lines().length;
      },
      lineAt(at: number | Position) {
        const line = typeof at === "number" ? at : at.line;
        const text = lines()[line];
        return { text, range: new Range(line, 0, line, text.length) };
      },
      getText: (range?: Range) =>
        range
          ? read().slice(offsetAt(range.start), offsetAt(range.end))
          : read(),
      positionAt(offset: number) {
        const before = read().slice(0, offset).split("\n");
        const position = new Position(before.length - 1, before.at(-1)!.length);
        return Object.defineProperty(position, "offset", { value: offset });
      },
      offsetAt,
    },
    own,
  );
}
