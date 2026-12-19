import { configurationSections } from "./authoring/domains.ts";
import { parseDocument, visit, isPair, isScalar, isSeq } from "yaml";

import type { Domain } from "./paths.ts";

export type Include = {
  rootItem?: true;
  domain?: Domain;
  area?: string;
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

// These are references, never instructions to read a file or resolve a value.
export const referenceTags = [...tags, "!input", "!env_var"].map((tag) => ({
  tag,
  resolve: (value: string) => value,
}));

// Validation must never treat the name of a secret or input as its value.
export const placeholders = referenceTags.map(({ tag }) => ({
  tag,
  resolve: () => null,
}));

export function readTags(text: string, cursor?: number, container?: string) {
  const doc = parseDocument(text, {
    schema: "failsafe",
    resolveKnownTags: false,
    logLevel: "error",
  });
  const includes: Include[] = [];
  const secrets: SecretRef[] = [];
  const areas = new Map<unknown, string>();
  if (cursor === undefined)
    configurationSections(
      doc.contents,
      (name, node) => areas.set(node, name),
      container,
    );
  visit(doc, {
    Scalar(key, node, parents) {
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
      else {
        const owner = parents[2];
        const domain =
          isPair(owner) && isScalar(owner.key)
            ? String(owner.key.value).split(" ")[0]
            : undefined;
        const direct =
          parents.length === 3 ||
          (parents.length === 4 && isSeq(parents[3])) ||
          (domain === "script" && parents.length === 5);
        const area = areas.get(node);
        includes.push({
          ...(cursor === undefined && parents.length === 2 && isSeq(parents[1])
            ? { rootItem: true as const }
            : {}),
          ...(area ? { area } : {}),
          ...(cursor === undefined &&
          direct &&
          (domain === "automation" ||
            domain === "script" ||
            domain === "template")
            ? { domain }
            : {}),
          tag,
          directory: tag !== "!include",
          path: value,
          start,
          end,
        });
      }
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
