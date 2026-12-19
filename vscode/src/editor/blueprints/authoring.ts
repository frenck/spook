import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  type CancellationToken,
  type TextDocument,
} from "vscode";
import { selectorOptions } from "../completion/action-fields.ts";
import { instanceCatalog } from "./instance.ts";
import { acceptsEntity } from "./selectors.ts";
import type { ResolveSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { scalarText } from "../configuration/tags.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { mapping } from "../../protocol/values.ts";
import type {
  BlueprintInput,
  BlueprintKind,
  InstalledBlueprint,
} from "./catalog.ts";

type Span = { start: number; end: number };

export type BlueprintPosition = Span &
  (
    | { kind: "path"; quote: string }
    | { kind: "input"; path: string; used: Set<string> }
    | { kind: "value"; path: string; input: string; quote: string }
  );

export type BlueprintSuggestion = {
  label: string;
  kind: "blueprint" | "input" | "value" | "entity";
  insertText: string;
  detail?: string;
  card?: BlueprintCard;
  sortText?: string;
};

export type BlueprintCard = { title: string; lines: string[] };

// The cursor line must end where the scalar ends: at most a closing quote
// matching the opening one, spaces and a comment. Anything else is a value
// the user is in the middle of, which a replacement would mangle.
function lineAround(text: string, offset: number) {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const newline = text.indexOf("\n", offset);
  const suffix = text
    .slice(offset, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  return { start, prefix: text.slice(start, offset), suffix };
}

function closing(suffix: string, quote: string) {
  const match = /^(["']?) *(?:#.*)?$/.exec(suffix);
  if (!match || (match[1] && match[1] !== quote)) return;
  return match[1].length;
}

// Every position is confirmed by parsing a probe: the text with a harmless
// placeholder at the cursor. Only when the placeholder lands exactly where
// the cursor is, inside the use_blueprint of the document root, do we
// complete. Ambiguous or broken YAML parses to nothing, and so offers nothing.
export function blueprintPosition(
  text: string,
  offset: number,
): BlueprintPosition | undefined {
  if (!text.includes("use_blueprint")) return;
  const { start: line, prefix, suffix } = lineAround(text, offset);

  // An input can be named path too. When the probe does not land on the
  // blueprint path, try the line as an input value below.
  const path = /^( +path: +)(["']?)[\w./ -]*$/.exec(prefix);
  const pathTail = path ? closing(suffix, path[2]) : undefined;
  if (path && pathTail !== undefined) {
    const start = line + path[1].length;
    const end = offset + pathTail;
    const probe = text.slice(0, start) + "candidate.yaml" + text.slice(end);
    const item = instance(probe);
    if (item?.start === start && item.path === "candidate.yaml")
      return { kind: "path", start, end, quote: path[2] };
  }

  const key = /^( +)[\w-]*$/.exec(prefix);
  if (key) {
    if (closing(suffix, "") !== 0) return;
    const start = line + key[1].length;
    const probe =
      text.slice(0, start) + "spook_candidate: null" + text.slice(offset);
    const item = instance(probe);
    if (item?.inputs.get("spook_candidate")?.start !== start) return;
    item.inputs.delete("spook_candidate");
    return {
      kind: "input",
      start,
      end: offset,
      path: item.path,
      used: new Set(item.inputs.keys()),
    };
  }

  // A plain or quoted key, then a value that is still a simple word. Flow
  // collections, anchors, tags and block scalars are left alone.
  const value =
    /^( +)("[^"\\]*"|'[^']*'|[\w-]+): +(["']?)[^"'#:{}[\],&*!|>%@`]*$/.exec(
      prefix,
    );
  if (!value) return;
  const quote = value[3];
  const tail = closing(suffix, quote);
  if (tail === undefined) return;
  const keyStart = line + value[1].length;
  const start = keyStart + prefix.slice(value[1].length).indexOf(":") + 1;
  const valueStart = start + /^ +/.exec(text.slice(start))![0].length;
  const end = offset + tail;
  const probe = text.slice(0, valueStart) + "spook_candidate" + text.slice(end);
  const item = instance(probe);
  if (!item) return;
  // The parser knows which key the cursor belongs to. Match it by where the
  // key starts, so quoted and plain spellings resolve alike.
  const input = [...item.inputs].find(([, span]) => span.start === keyStart);
  if (!input) return;
  return {
    kind: "value",
    start: valueStart,
    end,
    path: item.path,
    input: input[0],
    quote,
  };
}

// Home Assistant reads unquoted words like on and 01 as booleans and
// numbers. A select option is a string, so keep it one.
function stringScalar(value: string, quote: string) {
  if (
    !quote &&
    /^(?:y|n|yes|no|true|false|on|off|null|~|[-+.]?\d[\d._:eE+-]*|\.inf|\.nan)$/i.test(
      value,
    )
  )
    return JSON.stringify(value);
  return scalarText(value, quote);
}

function selectorType(input: BlueprintInput) {
  if (input.selector) return Object.keys(input.selector)[0];
}

function selectorConfig(input: BlueprintInput) {
  const type = selectorType(input);
  return type ? input.selector?.[type] : undefined;
}

type Registry = Awaited<ReturnType<HomeData["targets"]>>;

// Scalar completions cannot stand in for a list of selections.
export function entityMatcher(input: BlueprintInput, registry?: Registry) {
  if (selectorType(input) !== "entity") return;
  const config = selectorConfig(input) ?? {};
  if (!mapping(config) || config.multiple === true) return;
  return (entity: Entity) =>
    acceptsEntity(config, entity, registry?.lookup("entity", entity.id));
}

function shortValue(value: unknown) {
  let text: string | undefined;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return;
  }
  if (text === undefined) return;
  return text.length > 120 ? text.slice(0, 119) + "…" : text;
}

export function inputCard(input: BlueprintInput): BlueprintCard {
  const lines = [
    input.name === input.id ? input.id : input.name + " · " + input.id,
  ];
  const facts = [
    selectorType(input),
    input.section,
    input.hidden
      ? "Hidden by current settings"
      : input.required
        ? "Required"
        : "Optional",
  ].filter(Boolean);
  lines.push(facts.join(" · "));
  if ("default" in input) {
    const value = shortValue(input.default);
    if (value !== undefined) lines.push("Default: " + value);
  }
  if (input.description) lines.push(input.description.slice(0, 400));
  return { title: "Blueprint input", lines };
}

export function blueprintCard(item: InstalledBlueprint): BlueprintCard {
  const lines = [item.name, item.path];
  const required = item.inputs.filter((input) => input.required).length;
  lines.push(
    item.inputs.length +
      (item.inputs.length === 1 ? " input" : " inputs") +
      (required ? ", " + required + " required" : ""),
  );
  if (item.description) lines.push(item.description.slice(0, 400));
  return { title: "Blueprint", lines };
}

// Two entries with one path cannot both be what the YAML means. Leave such a
// path out instead of guessing.
export function blueprintIndex(installed: InstalledBlueprint[]) {
  const index = new Map<string, InstalledBlueprint>();
  const duplicate = new Set<string>();
  for (const item of installed) {
    if (index.has(item.path)) duplicate.add(item.path);
    index.set(item.path, item);
  }
  for (const path of duplicate) index.delete(path);
  return index;
}

export function blueprintSuggestions(
  position: BlueprintPosition,
  installed: Map<string, InstalledBlueprint>,
  entities: Entity[] = [],
  registry?: Registry,
): BlueprintSuggestion[] {
  if (position.kind === "path")
    return [...installed.values()].map((item) => ({
      label: item.path,
      kind: "blueprint",
      insertText: scalarText(item.path, position.quote),
      detail: item.name,
      card: blueprintCard(item),
    }));

  const target = installed.get(position.path);
  if (!target) return [];
  if (position.kind === "input")
    return target.inputs
      .filter((input) => !input.hidden && !position.used.has(input.id))
      .map((input) => ({
        label: input.id,
        kind: "input",
        insertText: inputKey(input.id) + ": ",
        detail: input.required ? "Required" : "Optional",
        card: inputCard(input),
        sortText: (input.required ? "0" : "1") + input.id,
      }));

  const input = target.inputs.find((field) => field.id === position.input);
  if (!input || input.hidden) return [];
  if (selectorType(input) === "boolean" && !position.quote)
    return ["true", "false"].map((value) => ({
      label: value,
      kind: "value",
      insertText: value,
      detail: input.name,
    }));
  const options =
    selectorType(input) === "select"
      ? selectorOptions(input.selector).filter((option) => !option.type)
      : [];
  if (options.length)
    return options.map((option, index) => ({
      label: option.value,
      kind: "value",
      insertText: stringScalar(option.value, position.quote),
      detail: option.label,
      sortText: String(index).padStart(4, "0"),
    }));
  const matches = entityMatcher(input, registry);
  if (!matches) return [];
  return entities.filter(matches).map((entity) => ({
    label: entity.id,
    kind: "entity",
    insertText: scalarText(entity.id, position.quote),
    detail: entity.name,
  }));
}

// Hover reads the document as it is. A document that does not parse cleanly
// has no use_blueprint to explain.
export function blueprintHover(
  text: string,
  offset: number,
  installed: Map<string, InstalledBlueprint>,
): (Span & { card: BlueprintCard }) | undefined {
  if (!text.includes("use_blueprint")) return;
  const item = instance(text);
  if (!item) return;
  const target = installed.get(item.path);
  if (item.start <= offset && offset <= item.end) {
    const card = target
      ? blueprintCard(target)
      : {
          title: "Blueprint",
          lines: [item.path, "Not installed in this Home Assistant."],
        };
    return { start: item.start, end: item.end, card };
  }
  if (!target) return;
  for (const [id, span] of item.inputs) {
    if (offset < span.start || offset > span.end) continue;
    const input = target.inputs.find((field) => field.id === id);
    if (input) return { ...span, card: inputCard(input) };
    return;
  }
}

const icons = { Blueprint: "file-code", "Blueprint input": "symbol-parameter" };

function markdown(card: BlueprintCard) {
  const icon = icons[card.title as keyof typeof icons] ?? "info";
  const body = new MarkdownString(
    "$(" + icon + ") **" + card.title + "**",
    true,
  );
  for (const line of card.lines) {
    body.appendMarkdown("\n\n");
    body.appendText(line);
  }
  return body;
}

const completionKinds = {
  blueprint: CompletionItemKind.File,
  input: CompletionItemKind.Field,
  value: CompletionItemKind.EnumMember,
  entity: CompletionItemKind.Reference,
};

function kindOf(source: { kind?: string }): BlueprintKind | undefined {
  if (source.kind === "automation" || source.kind === "script")
    return source.kind;
}

export function registerBlueprintAuthoring(resolve: ResolveSource) {
  async function context(
    doc: TextDocument,
    offset: number,
    token: CancellationToken,
  ) {
    if (doc.uri.scheme !== "spook") return;
    const source = await resolve(doc, offset);
    const kind = source && kindOf(source);
    if (!source?.data || !kind || token.isCancellationRequested) return;
    const stale = () => token.isCancellationRequested || !source.current();
    if (stale()) return;
    return { source, data: source.data, kind, stale };
  }

  async function installed(data: HomeData, kind: BlueprintKind, text: string) {
    try {
      return blueprintIndex(await instanceCatalog(text, kind, data));
    } catch {
      return;
    }
  }

  const completion = languages.registerCompletionItemProvider(
    { scheme: "spook" },
    {
      async provideCompletionItems(doc, position, token) {
        if (!doc.getText().includes("use_blueprint")) return;
        const cursor = doc.offsetAt(position);
        const found = await context(doc, cursor, token);
        if (!found) return;
        const { source, data, kind, stale } = found;
        const offset = cursor - source.start;
        const hit = blueprintPosition(source.text, offset);
        if (!hit) return;
        const index = await installed(data, kind, source.text);
        if (!index || stale()) return;
        let entities: Entity[] = [];
        let registry: Registry;
        if (hit.kind === "value") {
          const input = index
            .get(hit.path)
            ?.inputs.find((field) => field.id === hit.input);
          if (input && entityMatcher(input)) {
            [entities, registry] = await Promise.all([
              data.entities().catch(() => []),
              data.targets(),
            ]);
            if (stale()) return;
          }
        }
        const replace = new Range(
          doc.positionAt(source.start + hit.start),
          doc.positionAt(source.start + hit.end),
        );
        return blueprintSuggestions(hit, index, entities, registry).map(
          (suggestion) => {
            const item = new CompletionItem(
              suggestion.label,
              completionKinds[suggestion.kind],
            );
            item.range = replace;
            item.insertText = suggestion.insertText;
            item.filterText = suggestion.insertText;
            item.detail = suggestion.detail;
            item.sortText = suggestion.sortText;
            if (suggestion.card) item.documentation = markdown(suggestion.card);
            return item;
          },
        );
      },
    },
    " ",
    "/",
  );

  const hover = languages.registerHoverProvider(
    { scheme: "spook" },
    {
      async provideHover(doc, position, token) {
        if (!doc.getText().includes("use_blueprint")) return;
        const cursor = doc.offsetAt(position);
        const found = await context(doc, cursor, token);
        if (!found) return;
        const { source, data, kind, stale } = found;
        const index = await installed(data, kind, source.text);
        if (!index || stale()) return;
        const hit = blueprintHover(source.text, cursor - source.start, index);
        if (!hit) return;
        return new Hover(
          markdown(hit.card),
          new Range(
            doc.positionAt(source.start + hit.start),
            doc.positionAt(source.start + hit.end),
          ),
        );
      },
    },
  );

  return Disposable.from(completion, hover);
}
