import { parseDocument, visit } from "yaml";

export type Include = {
  tag: string;
  directory: boolean;
  path: string;
  start: number;
  end: number;
};

const tags = new Set([
  "!include",
  "!include_dir_list",
  "!include_dir_named",
  "!include_dir_merge_list",
  "!include_dir_merge_named",
]);

function read(text: string, cursor?: number) {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "silent",
  });
  const result: Include[] = [];
  visit(doc, {
    Scalar(key, node) {
      const { tag, range, type } = node;
      if (key === "key" || !tag || !tags.has(tag) || !range) return;
      if (type === "BLOCK_FOLDED" || type === "BLOCK_LITERAL") return;
      let [start, end] = range;
      let path = node.source ?? "";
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
        path = text.slice(start + 1, end);
      } else if (
        doc.errors.some((error) => error.pos[0] >= start && error.pos[0] < end)
      )
        return;
      if (/[\r\n]/.test(text.slice(start, end)) || /\{[{%#]/.test(path)) return;
      if (cursor === undefined ? !path : cursor < start || cursor > end) return;
      result.push({ tag, directory: tag !== "!include", path, start, end });
    },
  });
  return result;
}

export function includes(text: string): Include[] {
  return read(text);
}

export function includeAt(text: string, offset: number): Include | undefined {
  return read(text, offset)[0];
}

export function pathText(path: string, quote: string) {
  if (quote === "'") return "'" + path.replaceAll("'", "''") + "'";
  if (quote === '"' || !/^[a-zA-Z0-9_./-]+$/.test(path))
    return JSON.stringify(path);
  return path;
}
