import {
  Document,
  visit,
  type CreateNodeOptions,
  type DocumentOptions,
  type SchemaOptions,
  type ToStringOptions,
} from "yaml";

type Options = DocumentOptions &
  SchemaOptions &
  CreateNodeOptions &
  ToStringOptions;

// Work around two cases where the yaml library writes text that reads back as
// something else, or not at all.
export function documentText(document: Document, options: ToStringOptions) {
  let singleSpaceLine = false;
  visit(document, {
    Scalar(_, node) {
      const { value } = node;
      if (typeof value !== "string" || !value.includes("\n")) return;

      // Only spaces, tabs and line breaks: the library writes a block without
      // the indentation indicator it needs. Quotes keep such text as it is.
      if (/[ \t]/.test(value) && !value.trim()) node.type = "QUOTE_DOUBLE";

      if (value.includes("\n \n")) singleSpaceLine = true;
    },
  });

  // A line of exactly one space gets a stray backslash when quoted text is
  // spread over several lines. Keep quoted text on one line then.
  return document.toString(
    singleSpaceLine ? { ...options, doubleQuotedAsJSON: true } : options,
  );
}

export function yamlText(value: unknown, options: Options) {
  return documentText(new Document(value, null, options), options);
}
