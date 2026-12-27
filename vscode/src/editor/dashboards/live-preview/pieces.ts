import { mapping } from "../../../protocol/values.ts";
import type { Span } from "../../yaml/spans.ts";
import { fieldLines, itemLines, type Piece, scalarLines } from "./lines.ts";
import type { sourcesIn } from "./sources.ts";

const onOneLine = (lines: string[]): Piece => ({
  comments: [],
  lines,
  block: false,
  isList: false,
});

// The lines for something that gets a place in the YAML. What was in there
// before comes with its own text and comments.
export class Pieces {
  // The places that look the same as something that was copied from one.
  readonly guessed: Span[] = [];
  private readonly findSource: ReturnType<typeof sourcesIn>;
  private readonly sourceBefore: (value: unknown) => Piece | undefined;
  private readonly listIndent: number;

  constructor(
    findSource: ReturnType<typeof sourcesIn>,
    sourceBefore: (value: unknown) => Piece | undefined,
    listIndent: number,
  ) {
    this.findSource = findSource;
    this.sourceBefore = sourceBefore;
    this.listIndent = listIndent;
  }

  sourceFor(value: unknown) {
    const found = this.findSource(value);
    if (found) this.guessed.push(...found.alike);
    return found?.piece;
  }

  pieceFor(value: unknown): Piece {
    if (Array.isArray(value))
      return this.listOf(value.map((item) => this.pieceFor(item)));
    if (!mapping(value)) return onOneLine(scalarLines(value));

    const before = this.sourceFor(value) ?? this.sourceBefore(value);
    if (before) return before;
    const fields = Object.entries(value).filter(
      ([, child]) => child !== undefined,
    );
    if (!fields.length) return onOneLine(["{}"]);
    return {
      comments: [],
      lines: fields.flatMap(([key, child]) =>
        fieldLines(key, this.pieceFor(child), this.listIndent),
      ),
      block: true,
      isList: false,
    };
  }

  listOf(items: Piece[]): Piece {
    if (!items.length) return onOneLine(["[]"]);
    return {
      comments: [],
      lines: items.flatMap((item) => itemLines(item, 1)),
      block: true,
      isList: true,
    };
  }
}
