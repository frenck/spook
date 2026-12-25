import {
  type DocumentOptions,
  type Node,
  parseDocument,
  type ParseOptions,
  type SchemaOptions,
} from "yaml";

export type YamlDocument = ReturnType<typeof parseYaml>;

type Options = ParseOptions & DocumentOptions & SchemaOptions;

// A mistake is told by its code and its place. Pretty errors also draw the line
// it is on. Spook never shows that, and it takes time while typing.
export function parseYaml(text: string, options?: Options) {
  return parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    ...options,
  });
}

// Every value stays the text that is written, also a number or one with a tag.
export function parseRaw(text: string, options?: Options) {
  return parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    prettyErrors: false,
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
