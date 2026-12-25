import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  parseDocument,
  Scalar,
  visit,
  type YAMLMap,
} from "yaml";

import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import type { Edit } from "../../yaml/spans.ts";
import { yamlText } from "../../yaml/write.ts";
import type { BlueprintKind } from "../catalog.ts";
import { isTemplate } from "./jinja.ts";

// An automation or script, as text that means the same in a file of Home
// Assistant. It starts at the first column.
export type Source = {
  kind: BlueprintKind;
  text: string;
  root: YAMLMap;
  config: Record<string, unknown>;
};

// A secret is only a name here, and Spook does not look it up.
const secret = { tag: "!secret", resolve: (name: string) => "!secret " + name };

const input = { tag: "!input", resolve: (name: string) => Symbol(name) };

export const isSecret = (node: Scalar) => node.tag === "!secret";

function parsed(text: string) {
  return parseDocument(text, {
    stringKeys: true,
    customTags: [secret, input],
    prettyErrors: false,
    logLevel: "error",
  });
}

export function applied(text: string, edits: Edit[]) {
  let result = text;
  const lastFirst = [...edits].sort((a, b) => b.start - a.start);
  for (const { start, end, text: next } of lastFirst)
    result = result.slice(0, start) + next + result.slice(end);
  return result;
}

// A draft goes to Home Assistant as values, and a file as text that it reads by
// other rules. There, an on without quotes is not a word.
function quoted(text: string) {
  const edits: Edit[] = [];
  visit(parsed(text), {
    Scalar(_, node) {
      if (node.type !== "PLAIN" || node.tag || !node.range) return;
      const { value, source = "" } = node;
      const read = homeReads(source);
      const same =
        read.type === "text"
          ? typeof value === "string"
          : read.type === "nothing"
            ? value === null
            : "value" in read && read.value === value;
      const [start, end] = node.range;
      if (!same) edits.push({ start, end, text: JSON.stringify(value) });
    },
  });
  return applied(text, edits);
}

// Home Assistant itself writes a long template between quotes, with escapes and
// line breaks that are not in the template. Written out as it is, an ID in it
// can become a variable.
function withPlainTemplates(text: string) {
  const edits: Edit[] = [];
  visit(parsed(text), {
    Map: (_, { flow }) => (flow ? visit.SKIP : undefined),
    Seq: (_, { flow }) => (flow ? visit.SKIP : undefined),
    Scalar(key, node, parents) {
      const { value, type, range } = node;
      if (key === "key" || !range || !isTemplate(value)) return;
      if (type !== "QUOTE_DOUBLE" && type !== "QUOTE_SINGLE") return;

      const [start, end] = range;
      const isPlain = text.slice(start + 1, end - 1) === value;
      const restOfLine = /[^\n]*/y;
      restOfLine.lastIndex = end;
      if (isPlain || restOfLine.exec(text)![0].trim() || !fitsBlock(value))
        return;

      const parent = parents.at(-1);
      const above = isPair(parent) && isScalar(parent.key) && parent.key.range;
      const from = above ? above[0] : start;
      const column = from - (text.lastIndexOf("\n", from - 1) + 1);
      const indent = " ".repeat(column + (above ? 2 : 0));
      const ends = value.endsWith("\n");
      const lines = (ends ? value.slice(0, -1) : value)
        .split("\n")
        .map((line) => (line ? indent + line : line));
      const block = [ends ? "|" : "|-", ...lines].join("\n");
      edits.push({ start, end, text: block });
    },
  });
  if (!edits.length) return text;

  const next = applied(text, edits);
  const [before, after] = [text, next].map((one) => parsed(one).toJSON());
  return JSON.stringify(before) === JSON.stringify(after) ? next : text;
}

// Without a first space or a second line break at the end, a block needs no
// signs that nobody knows.
function fitsBlock(value: string) {
  return !/^\s|\n\n$|\n\s+$|[^\P{C}\n]/u.test(value);
}

// The other way around: what Home Assistant makes of a file.
function readLikeHome(document: ReturnType<typeof parsed>) {
  let date = false;
  visit(document, {
    Scalar(key, node) {
      if (node.type !== "PLAIN" || node.tag) return;
      const read = homeReads(node.source ?? "");
      if (read.type === "date") date = true;
      else if (key === "key" || read.type === "text")
        node.value = node.source ?? "";
      else node.value = "value" in read ? read.value : null;
    },
  });
  return !date;
}

function withoutStart(text: string) {
  return text.replace(/^\uFEFF?(?:---[ \t]*(?:#.*)?\r?\n)?/, "");
}

const cannotRead = () =>
  t("Spook cannot read this YAML. Fix the mistake in it first.");

// What a blueprint cannot hold, with the words for it.
function problemIn(document: ReturnType<typeof parsed>) {
  const { contents: root, errors, warnings } = document;
  const tagged = /^!(?!secret(?:\s|$))/;
  let other: string | undefined;
  visit(document, {
    Pair(_, { key }) {
      if (!isScalar(key) || key.value !== "<<") return;
      other = "&";
      return visit.BREAK;
    },
    Node(key, node) {
      if (isAlias(node) || node.anchor) other = "&";
      else if (
        node.tag &&
        (tagged.test(node.tag) || !isScalar(node) || key === "key")
      )
        other = node.tag;
      if (other) return visit.BREAK;
    },
  });
  if (other === "&")
    return t(
      "This YAML uses anchors, like &name and *name. Write those parts out first, then make a blueprint of it.",
    );
  if (other)
    return t(
      "This YAML uses {0}, and a blueprint cannot have that. Write that part out first, then make a blueprint of it.",
      other,
    );
  if (errors.length || warnings.length || !isMap(root)) return cannotRead();
}

export function sourceOf(
  kind: BlueprintKind,
  written: string,
  // The text is in a file already, so Home Assistant reads it as it is.
  inFile = false,
): Source | { problem: string } {
  let text = withoutStart(written).replaceAll("\r\n", "\n");
  const problem = problemIn(parsed(text));
  if (problem) return { problem };

  if (!inFile) text = quoted(text);
  text = withPlainTemplates(text);
  let document = parsed(text);
  let root = document.contents as YAMLMap;
  if (root.flow) {
    // On one line there is no room for what a blueprint adds.
    text = yamlText(root.toJSON(), { lineWidth: 0 });
    document = parsed(text);
    root = document.contents as YAMLMap;
  }
  if (!readLikeHome(document))
    return {
      problem: t(
        "This YAML has a date without quotes. Put quotes around it first, then make a blueprint of it.",
      ),
    };

  if (root.has("use_blueprint") || root.has("blueprint"))
    return { problem: t("This is made from a blueprint already.") };
  const acts =
    kind === "script"
      ? root.has("sequence")
      : root.has("actions") || root.has("action");
  if (!acts)
    return {
      problem:
        kind === "script"
          ? t("This script does nothing yet, so there is nothing to share.")
          : t(
              "This automation does nothing yet, so there is nothing to share.",
            ),
    };

  const { id: _, ...config } = document.toJS({ maxAliasCount: 0 }) as Record<
    string,
    unknown
  >;
  return { kind, text, root, config };
}

// A part of a file starts further to the right than a file does.
export function outdented(text: string) {
  const column = /^[ \t]*/.exec(text)![0].length;
  if (!column) return text;
  return text.replace(new RegExp(`^[ \\t]{1,${column}}`, "gm"), "");
}

// A blueprint the way Home Assistant reads it, with a symbol for each input.
export function blueprintConfig(text: string) {
  const document = parsed(text);
  if (document.errors.length || !readLikeHome(document)) return;
  const config: unknown = document.toJS({ maxAliasCount: 0 });
  if (mapping(config)) return config;
}

const times = /^\d+:\d\d/;

// Home Assistant reads 10:30:00 without quotes as a number. Quotes around every
// time look the same everywhere.
export function writtenValue(value: unknown) {
  if (typeof value !== "string" || !times.test(value)) return value;
  const node = new Scalar(value);
  node.type = "QUOTE_DOUBLE";
  return node;
}

// The name of a secret is not a text, so it goes without quotes.
export function secretsAsTags(text: string) {
  return text.replace(/"(!secret [\w-]+)"/g, "$1");
}
