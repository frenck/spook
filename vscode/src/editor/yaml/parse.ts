import {
  Composer,
  type DocumentOptions,
  type Node,
  parseDocument,
  type ParseOptions,
  type SchemaOptions,
} from "yaml";

import { tokensOf } from "./tokens.ts";

export type YamlDocument = ReturnType<typeof parseYaml>;

type Options = ParseOptions & DocumentOptions & SchemaOptions;

// What `parseDocument` of the package does, with the tokens of a text that was
// read before. Who asks for those tokens could change them for everyone else,
// and gets new ones.
//
// A mistake is told by its code and its place. Pretty errors also draw the line
// it is on. Spook never shows that, and it takes time while typing.
export function parseWith(text: string, given: Options) {
  const options = { prettyErrors: false, ...given };
  if (options.keepSourceTokens || mayHoldMore(text))
    return parseDocument(text, options);

  const { tokens, lineStarts } = tokensOf(text);
  const composer = new Composer(options);
  const [document, second] = composer.compose(tokens, true, text.length);

  // A mistake can start another document too.
  if (second) return parseDocument(text, options);

  for (const start of lineStarts) options.lineCounter?.addNewLine(start);
  return document;
}

// Whether a line starts or ends another document. The package has its own words
// for more than one, so it reads those texts itself. In a block of text such a
// line means nothing, but then the package gives the same answer.
function mayHoldMore(text: string) {
  // The line that starts the first document does not count.
  const start = text.search(/^[ \t]*[^ \t\r\n#]/m);
  return text.includes("\n---", start) || text.includes("\n...", start);
}

export function parseYaml(text: string, options?: Options) {
  return parseWith(text, { stringKeys: true, ...options });
}

// Every value stays the text that is written, also a number or one with a tag.
export function parseRaw(text: string, options?: Options) {
  return parseWith(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    ...options,
  });
}

// Where a node is in the text it was read from. Only a node that Spook made
// itself has no place.
export function sourceRange({ range }: Node) {
  if (!range) throw new TypeError("This YAML was not read from a text");
  return range;
}

// The way a value is written, without the empty lines behind it.
export function sourceOf(text: string, node: Node) {
  const [start, end] = sourceRange(node);
  return text.slice(start, end).trimEnd();
}
