import {
  CST,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  Parser,
  visit,
} from "yaml";

import { parseRaw } from "../yaml/parse.ts";
import { configurationSections, forwardsSection } from "./authoring/domains.ts";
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

// Home Assistant reads yes and no as true and false, and keeps a single y or n.
const singleLetters = {
  tag: "tag:yaml.org,2002:str",
  default: true,
  test: /^[yn]$/i,
  resolve: (value: string) => value,
};

// Every value gets the type it has in Home Assistant, which reads YAML 1.1.
export function parseTyped(
  text: string,
  references: typeof referenceTags = [],
) {
  return parseDocument(text, {
    schema: "yaml-1.1",
    customTags: (tags) => [singleLetters, ...tags, ...references],
    resolveKnownTags: false,
    prettyErrors: false,
  });
}

export function readTags(text: string, cursor?: number, container?: string) {
  const doc = parseRaw(text, { keepSourceTokens: cursor === undefined });
  const includes: Include[] = [];
  const secrets: SecretRef[] = [];
  const missingPaths: { start: number; end: number }[] = [];
  const missingSecretKeys: { start: number; end: number }[] = [];
  const areas = new Map<unknown, string>();
  const domains = new Map<unknown, Domain>();
  function flow(domain: Domain, node: unknown) {
    domains.set(node, domain);
    if (domain === "script" && isMap(node) && !node.tag) {
      for (const { key, value } of node.items)
        if (isScalar(key) && !key.tag) domains.set(value, domain);
    } else if (domain !== "script" && isSeq(node) && !node.tag) {
      for (const item of node.items) domains.set(item, domain);
    }
  }
  if (cursor === undefined) {
    const root = doc.contents;
    configurationSections(
      root,
      (name, node) => areas.set(node, name),
      container,
      flow,
    );
    // A script dictionary may delegate each script to its own file. Never
    // treat a single script's sequence or variables as another script.
    if (
      container === "script" &&
      isMap(root) &&
      !root.has("sequence") &&
      !root.has("use_blueprint") &&
      !root.has("alias")
    )
      flow("script", root);
    if (isScalar(root) && root.tag?.startsWith("!include_dir_") && container) {
      if (
        container === "packages" ||
        container === "package" ||
        container === "homeassistant" ||
        (!doc.errors.length &&
          !root.anchor &&
          forwardsSection(container, root.tag))
      )
        areas.set(root, container);
      if (
        container === "script" ||
        container === "automation" ||
        container === "template"
      )
        domains.set(root, container);
    }
  }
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
      if (cursor === undefined && !value) {
        const missing = tag === "!secret" ? missingSecretKeys : missingPaths;
        // An absent argument has no range of its own. Highlight the actual
        // tag, even when a comment repeats its name before an empty string.
        const parent = parents.at(-1);
        let tokens;
        if (isPair(parent)) tokens = parent.srcToken?.sep;
        else if (
          isSeq(parent) &&
          typeof key === "number" &&
          CST.isCollection(parent.srcToken)
        )
          tokens = parent.srcToken?.items[key]?.start;
        else if (parent === doc) {
          // The document itself does not retain source tokens.
          for (const token of new Parser().parse(text))
            if (token.type === "document") {
              tokens = token.start;
              break;
            }
        }
        const token = tokens?.find((t) => t.type === "tag" && t.source === tag);
        if (token)
          missing.push({
            start: token.offset,
            end: token.offset + tag.length,
          });
        return;
      }
      // YAML trims the space just typed in an unquoted filename such as
      // "Living Room". Include it in the completion edit, not the lookup.
      if (
        cursor === end + 1 &&
        tag !== "!secret" &&
        type === "PLAIN" &&
        start < end &&
        text[end] === " "
      )
        end = cursor;
      if (cursor !== undefined && (cursor < start || cursor > end)) return;
      if (tag === "!secret") secrets.push({ name: value, start, end });
      else {
        const domain = domains.get(node);
        let area = areas.get(node) ?? domain;
        const parent = parents.at(-1);
        if (
          tag === "!include" &&
          isSeq(parent) &&
          !parent.tag &&
          areas.get(parent) === "scene"
        )
          area = "scene";
        // A packages map needs names, supplied by a directory or in each file.
        if (
          (area === "packages" ||
            area === "package" ||
            area === "homeassistant") &&
          tag !== "!include" &&
          tag !== "!include_dir_merge_named" &&
          !(area === "packages" && tag === "!include_dir_named")
        )
          area = undefined;
        includes.push({
          ...(cursor === undefined && parents.length === 2 && isSeq(parents[1])
            ? { rootItem: true as const }
            : {}),
          ...(area ? { area } : {}),
          ...(domain ? { domain } : {}),
          tag,
          directory: tag !== "!include",
          path: value,
          start,
          end,
        });
      }
    },
  });
  return {
    includes,
    secrets,
    ...(missingPaths.length ? { missingPaths } : {}),
    ...(missingSecretKeys.length ? { missingSecretKeys } : {}),
  };
}

export function scalarText(value: string, quote: string) {
  if (quote === "'") return "'" + value.replaceAll("'", "''") + "'";
  if (quote === '"' || value === "-" || !/^[a-zA-Z0-9_./-]+$/.test(value))
    return JSON.stringify(value);
  return value;
}
