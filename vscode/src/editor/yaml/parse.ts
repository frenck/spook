import {
  type DocumentOptions,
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
