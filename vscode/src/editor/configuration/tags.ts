import { parseDocument, visit } from "yaml";

export type Include = {
  tag: string;
  directory: boolean;
  path: string;
  start: number;
  end: number;
};

export type SecretRef = { name: string; start: number; end: number };

const tags = new Set([
  "!secret",
  "!include",
  "!include_dir_list",
  "!include_dir_named",
  "!include_dir_merge_list",
  "!include_dir_merge_named",
]);

export function readTags(text: string, cursor?: number) {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "silent",
  });
  const includes: Include[] = [];
  const secrets: SecretRef[] = [];
  visit(doc, {
    Scalar(key, node) {
      const { tag, range, type } = node;
      if (key === "key" || !tag || !tags.has(tag) || !range) return;
      if (type === "BLOCK_FOLDED" || type === "BLOCK_LITERAL") return;
      let [start, end] = range;
      let value = node.source ?? "";
      const raw = text.slice(start, end);
      if (
        cursor !== undefined &&
        start === end &&
        cursor < start &&
        /^[ \t]*$/.test(text.slice(cursor, start))
      ) {
        start = end = cursor;
      }
      // An unfinished quote can consume the rest of the document. Complete
      // only the current line and never replace the following YAML.
      const quote = raw[0];
      if (
        (quote === '"' || quote === "'") &&
        doc.errors.some(
          (error) => error.code === "MISSING_CHAR" && error.pos[0] === end,
        )
      ) {
        if (cursor === undefined || cursor <= start || cursor > end) return;
        end = cursor;
        value = text.slice(start + 1, end);
      } else if (
        doc.errors.some((error) => error.pos[0] >= start && error.pos[0] < end)
      )
        return;
      if (/[\r\n]/.test(text.slice(start, end)) || /\{[{%#]/.test(value))
        return;
      if (cursor === undefined ? !value : cursor < start || cursor > end)
        return;
      if (tag === "!secret") secrets.push({ name: value, start, end });
      else
        includes.push({
          tag,
          directory: tag !== "!include",
          path: value,
          start,
          end,
        });
    },
  });
  return { includes, secrets };
}

export function scalarText(value: string, quote: string) {
  if (quote === "'") return "'" + value.replaceAll("'", "''") + "'";
  if (quote === '"' || value === "-" || !/^[a-zA-Z0-9_./-]+$/.test(value))
    return JSON.stringify(value);
  return value;
}
