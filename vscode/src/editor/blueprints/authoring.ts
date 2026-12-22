import { countText, t } from "../../i18n.ts";
import { managedInputEntities } from "./entity-inputs.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  Hover,
  languages,
  MarkdownString,
  Range,
  SnippetString,
  type CancellationToken,
  type TextDocument,
  type Position,
} from "vscode";
import { completeInputs } from "../completion/required-command.ts";
import { selectorKind, selectorOptions } from "../completion/action-fields.ts";
import {
  needsStates,
  selectorCandidates,
  targetKinds,
  type Candidate,
} from "./candidates.ts";
import {
  fieldKeySpot,
  fieldValueSpot,
  itemSpot,
  type TargetField,
} from "./input-position.ts";
import { lineAround, pathPosition, type PathPosition } from "./paths.ts";
import { instanceCatalog } from "./instance.ts";
import type { renderInputTarget } from "./input-hover.ts";
import type { CompletionSource, ResolveSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { scalarText } from "../configuration/tags.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetFields } from "../targets/target-position.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { mapping } from "../../protocol/values.ts";
import type {
  BlueprintInput,
  BlueprintKind,
  InstalledBlueprint,
} from "./catalog.ts";

type Span = { start: number; end: number };

// A value is either written right after its key, or is an item of a list.
// Right after the key and unquoted, block says where a list or mapping
// written in its place would start, and how far its key is indented.
type ValuePosition = {
  kind: "value";
  path: string;
  input: string;
  quote: string;
  field?: TargetField;
  list: boolean;
  existing: string[];
  block?: { start: number; indent: number };
};

export type BlueprintPosition = Span &
  (
    | PathPosition
    | {
        kind: "input";
        path: string;
        used: Set<string>;
        expansion?: { prefix: string; filter: string };
      }
    | { kind: "field"; path: string; input: string; used: Set<string> }
    | ValuePosition
  );

// A suggestion replaces the span of its position, unless it starts earlier:
// a list or mapping written where a plain value was begins after the colon.
export type BlueprintSuggestion = {
  label: string;
  kind: "blueprint" | "folder" | "input" | "value" | "entity";
  insertText: string;
  detail?: string;
  card?: BlueprintCard;
  sortText?: string;
  start?: number;
  filterText?: string;
};

export type BlueprintCard = {
  icon: "file-code" | "symbol-parameter";
  title: string;
  lines: string[];
};

// The cursor line must end where the scalar ends: at most a closing quote
// matching the opening one, spaces and a comment. Anything else is a value
// the user is in the middle of, which a replacement would mangle.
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
  const cursor = lineAround(text, offset);
  const { start: line, prefix, suffix } = cursor;

  // An input can be named path too. When the probe does not land on the
  // blueprint path, try the line as an input value below.
  const path = pathPosition(cursor);
  if (path) {
    const probe =
      text.slice(0, path.start) + "candidate.yaml" + text.slice(path.end);
    const item = instance(probe);
    if (item?.start === path.start && item.path === "candidate.yaml")
      return path;
  }

  // Drafts with only optional inputs start with an empty mapping.
  const empty = /^( +)input:( +\{ *\})( +#.*| *)$/.exec(prefix + suffix);
  if (empty) {
    const start = line + empty[1].length + "input:".length;
    if (offset < start || offset > start + empty[2].length) return;
    const item = instance(text);
    if (!item || item.inputKey !== line + empty[1].length) return;
    const comment = empty[3].trim() ? empty[3] : "";
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    return {
      kind: "input",
      start,
      end: offset + suffix.length,
      path: item.path,
      used: new Set(),
      expansion: {
        prefix: comment + newline + empty[1] + "  ",
        filter: text.slice(start, offset),
      },
    };
  }

  const key = /^( +)[\w-]*$/.exec(prefix);
  if (key) {
    if (closing(suffix, "") !== 0) return;
    const start = line + key[1].length;
    const probe =
      text.slice(0, start) + "spook_candidate: null" + text.slice(offset);
    const item = instance(probe);
    if (!item) return;
    if (item.inputs.get("spook_candidate")?.start === start) {
      item.inputs.delete("spook_candidate");
      return {
        kind: "input",
        start,
        end: offset,
        path: item.path,
        used: new Set(item.inputs.keys()),
      };
    }

    // One level deeper: a key in the mapping of an input, like a target.
    const spot = fieldKeySpot(probe, start);
    if (!spot) return;
    return { kind: "field", start, end: offset, path: item.path, ...spot };
  }

  // An item of a block list, still a simple word like a value below.
  const listItem = /^( +- +)(["']?)[^"'#:{}[\],&*!|>%@`]*$/.exec(prefix);
  if (listItem) {
    const quote = listItem[2];
    const tail = closing(suffix, quote);
    if (tail === undefined) return;
    const start = line + listItem[1].length;
    const end = offset + tail;
    const probe = text.slice(0, start) + "spook_candidate" + text.slice(end);
    const path = instance(probe)?.path;
    const spot = path && itemSpot(probe, start);
    if (!spot) return;
    return { kind: "value", start, end, path, quote, ...spot };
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
  const start = keyStart + value[2].length + 1;
  const valueStart = start + /^ +/.exec(text.slice(start))![0].length;
  const end = offset + tail;
  const probe = text.slice(0, valueStart) + "spook_candidate" + text.slice(end);
  const item = instance(probe);
  if (!item) return;
  // The parser knows which key the cursor belongs to. Match it by where the
  // key starts, so quoted and plain spellings resolve alike.
  const block = quote ? undefined : { start, indent: value[1].length };
  const input = [...item.inputs].find(([, span]) => span.start === keyStart);
  if (input)
    return {
      kind: "value",
      start: valueStart,
      end,
      path: item.path,
      input: input[0],
      quote,
      list: false,
      existing: [],
      block,
    };

  const spot = fieldValueSpot(probe, keyStart, valueStart);
  if (!spot) return;
  return {
    kind: "value",
    start: valueStart,
    end,
    path: item.path,
    quote,
    block,
    ...spot,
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
      ? t("Hidden by current settings")
      : input.required
        ? t("Required")
        : t("Optional"),
  ].filter(Boolean);
  lines.push(facts.join(" · "));
  if ("default" in input) {
    const value = shortValue(input.default);
    if (value !== undefined) lines.push(t("Default: {0}", value));
  }
  if (input.description) lines.push(input.description.slice(0, 400));
  return { icon: "symbol-parameter", title: t("Blueprint input"), lines };
}

export function blueprintCard(item: InstalledBlueprint): BlueprintCard {
  const lines = [item.name, item.path];
  const required = item.inputs.filter((input) => input.required).length;
  lines.push(
    required
      ? countText(
          item.inputs.length,
          "{0} input, {1} required",
          "{0} inputs, {1} required",
          required,
        )
      : countText(item.inputs.length, "{0} input", "{0} inputs"),
  );
  if (item.description) lines.push(item.description.slice(0, 400));
  return { icon: "file-code", title: t("Blueprint"), lines };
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

// Keep full-path search alongside one level of folder navigation. Only
// suggest directories that lead to a blueprint in this domain's catalog.
function pathSuggestions(
  position: PathPosition,
  paths: Iterable<string>,
  metadata: (path: string) => Pick<BlueprintSuggestion, "detail" | "card">,
): BlueprintSuggestion[] {
  const { directory, quote } = position;
  const folders = new Set<string>();
  const suggestions: BlueprintSuggestion[] = [];
  for (const path of paths) {
    if (!path.startsWith(directory) || /[\\:{}\p{Cc}\p{Cf}]/u.test(path))
      continue;
    const label = path.slice(directory.length);
    const slash = label.indexOf("/");
    if (slash >= 0) folders.add(label.slice(0, slash + 1));
    suggestions.push({
      label,
      kind: "blueprint",
      insertText: scalarText(path, quote),
      filterText: quote ? undefined : path,
      sortText: "1" + label,
      ...metadata(path),
    });
  }
  for (const label of folders)
    suggestions.push({
      label,
      kind: "folder",
      insertText: scalarText(directory + label, quote),
      filterText: quote ? undefined : directory + label,
      sortText: "0" + label,
      detail: t("Browse blueprints"),
    });
  return suggestions;
}

export function blueprintSuggestions(
  position: BlueprintPosition,
  installed: Map<string, InstalledBlueprint>,
  entities: Entity[] = [],
  registry?: Registry,
): BlueprintSuggestion[] {
  if (position.kind === "path")
    return pathSuggestions(position, installed.keys(), (path) => {
      const item = installed.get(path)!;
      return { detail: item.name, card: blueprintCard(item) };
    });

  const target = installed.get(position.path);
  if (!target) return [];
  if (position.kind === "input")
    return target.inputs
      .filter((input) => !input.hidden && !position.used.has(input.id))
      .map((input) => ({
        label: input.id,
        kind: "input",
        insertText:
          (position.expansion?.prefix ?? "") + inputKey(input.id) + ": ",
        ...(position.expansion && {
          filterText: position.expansion.filter + input.id,
        }),
        detail: input.required ? t("Required") : t("Optional"),
        card: inputCard(input),
        sortText: (input.required ? "0" : "1") + input.id,
      }));

  const input = target.inputs.find((field) => field.id === position.input);
  return input && !input.hidden
    ? valueSuggestions(position, input, entities, registry)
    : [];
}

function valueSuggestions(
  position: Exclude<BlueprintPosition, { kind: "path" | "input" }>,
  input: BlueprintInput,
  entities: Entity[],
  registry?: Registry,
): BlueprintSuggestion[] {
  const type = selectorType(input);
  const raw = selectorConfig(input);
  const config = mapping(raw) ? raw : {};

  if (type === "target")
    return targetSuggestions(position, config, entities, registry);
  if (position.kind === "field" || position.field) return [];

  if (type === "boolean")
    return shaped(
      position,
      "single",
      ["true", "false"].map((value) => ({
        value,
        kind: "value",
        detail: input.name,
        // Quoted, true is a string. Leave quoted booleans alone.
        insert: (quote) => (quote ? undefined : value),
      })),
    );

  if (type === "select") {
    // The options of a multiple select are those of a single one, each
    // an item of the list.
    const multiple = config.multiple === true;
    const options = selectorOptions({
      select: { ...config, multiple: false },
    }).filter((option) => !option.type);
    return shaped(
      position,
      multiple ? "many" : "single",
      options.map((option, index) => ({
        value: option.value,
        label: option.label,
        kind: "value",
        detail: option.label ? option.value : undefined,
        sortText: String(index).padStart(4, "0"),
        insert: (quote) => stringScalar(option.value, quote),
      })),
    );
  }

  const kind = selectorKind(input.selector);
  if (!kind || (raw !== null && !mapping(raw))) return [];
  return shaped(
    position,
    config.multiple === true ? "many" : "single",
    selectorCandidates(registry, entities, config, kind).map(entityChoice),
  );
}

type Choice = {
  value: string;
  label?: string;
  kind: BlueprintSuggestion["kind"];
  detail?: string;
  sortText?: string;
  search?: string;
  // The scalar as written with this quote, or nothing when it cannot be.
  insert: (quote: string) => string | undefined;
};

function entityChoice(candidate: Candidate): Choice {
  return {
    value: candidate.id,
    kind: "entity",
    detail:
      candidate.kind === "entity"
        ? candidate.name
        : [candidate.name, candidate.detail].filter(Boolean).join(" · ") ||
          undefined,
    search: candidate.search,
    insert: (quote) => stringScalar(candidate.id, quote),
  };
}

// How many values the YAML at the cursor may hold: one scalar, a list of
// them, or either (a target field takes an ID or a list of IDs).
type Shape = "single" | "many" | "either";

function shaped(
  position: ValuePosition,
  shape: Shape,
  choices: Choice[],
): BlueprintSuggestion[] {
  const scalar = (choice: Choice, quote: string) => {
    const insertText = choice.insert(quote);
    if (insertText === undefined) return [];
    const { label, value, kind, detail, sortText } = choice;
    const filterText = label ? insertText + " " + label : undefined;
    return [
      { label: label ?? value, kind, insertText, detail, sortText, filterText },
    ];
  };

  if (position.list) {
    if (shape === "single") return [];
    return choices
      .filter((choice) => !position.existing.includes(choice.value))
      .flatMap((choice) => scalar(choice, position.quote));
  }
  if (shape !== "many")
    return choices.flatMap((choice) => scalar(choice, position.quote));

  // A list where a plain value was typed: start it on the next line, one
  // level deeper than its key.
  const { block } = position;
  if (!block) return [];
  const prefix = "\n" + " ".repeat(block.indent + 2) + "- ";
  return choices.flatMap((choice) =>
    scalar(choice, "").map((item) => ({
      ...item,
      insertText: prefix + item.insertText,
      start: block.start,
      filterText: choice.search ?? item.filterText ?? choice.value,
    })),
  );
}

function targetSuggestions(
  position: Exclude<BlueprintPosition, { kind: "path" | "input" }>,
  config: Record<string, unknown>,
  entities: Entity[],
  registry?: Registry,
): BlueprintSuggestion[] {
  const field = (id: TargetField, index: number) => ({
    label: id,
    kind: "input" as const,
    insertText: id + ": ",
    sortText: String(index),
  });

  if (position.kind === "field")
    return targetFields.flatMap((id, index) =>
      position.used.has(id) ? [] : [field(id, index)],
    );

  if (!position.field) {
    // A target is a mapping. Typed where a plain value was, it starts on
    // the next line, one level deeper than its key.
    const { block } = position;
    if (position.list || !block) return [];
    const prefix = "\n" + " ".repeat(block.indent + 2);
    return targetFields.map((id, index) => ({
      ...field(id, index),
      insertText: prefix + id + ": ",
      start: block.start,
      filterText: id,
    }));
  }

  const kind = position.field.slice(0, -3) as TargetKind;
  return shaped(
    position,
    "either",
    selectorCandidates(registry, entities, config, undefined, [kind]).map(
      entityChoice,
    ),
  );
}

// Which of the home's data the suggestions at this position need.
export function inventoryKind(
  position: BlueprintPosition,
  input: BlueprintInput,
) {
  if (position.kind !== "value") return;
  if (selectorType(input) === "target")
    return targetKinds.find((kind) => position.field === kind + "_id");
  if (!position.field) return selectorKind(input.selector);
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
    const card: BlueprintCard = target
      ? blueprintCard(target)
      : {
          icon: "file-code",
          title: t("Blueprint"),
          lines: [item.path, t("Not installed in this Home Assistant.")],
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

function markdown(card: BlueprintCard) {
  const body = new MarkdownString(
    "$(" + card.icon + ") **" + card.title + "**",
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
  folder: CompletionItemKind.Folder,
  input: CompletionItemKind.Field,
  value: CompletionItemKind.EnumMember,
  entity: CompletionItemKind.Reference,
};

function render(
  doc: TextDocument,
  position: BlueprintPosition,
  suggestions: BlueprintSuggestion[],
  base: number,
): CompletionItem[] {
  const end = doc.positionAt(base + position.end);
  return suggestions.map((suggestion) => {
    const item = new CompletionItem(
      suggestion.label,
      completionKinds[suggestion.kind],
    );
    const start = suggestion.start ?? position.start;
    item.range = new Range(doc.positionAt(base + start), end);
    item.insertText = suggestion.insertText;
    if (suggestion.kind === "blueprint") item.command = completeInputs();
    if (suggestion.kind === "folder") {
      const path = suggestion.insertText;
      if (path.startsWith("'") || path.startsWith('"'))
        item.insertText = new SnippetString()
          .appendText(path.slice(0, -1))
          .appendTabstop(0)
          .appendText(path.slice(-1));
      item.command = {
        command: "editor.action.triggerSuggest",
        title: t("Browse blueprints"),
      };
    }
    item.filterText = suggestion.filterText ?? suggestion.insertText;
    // A list or mapping on the next lines carries its own indent.
    if (suggestion.insertText.includes("\n")) item.keepWhitespace = true;
    item.detail = suggestion.detail;
    item.sortText = suggestion.sortText;
    if (suggestion.card) item.documentation = markdown(suggestion.card);
    return item;
  });
}

export function localPathCompletions(
  doc: TextDocument,
  position: PathPosition,
  paths: string[],
  domain: string,
) {
  return render(
    doc,
    position,
    pathSuggestions(position, paths, () => ({
      detail:
        domain === "automation"
          ? t("automation blueprint")
          : domain === "script"
            ? t("script blueprint")
            : domain === "template"
              ? t("Template blueprint")
              : t("{0} blueprint", domain),
    })),
    0,
  );
}

// A linked section can supply its input definition offline. Only entity and
// target IDs need the connected home's inventory.
export async function valueCompletions(
  doc: TextDocument,
  position: BlueprintPosition,
  input: BlueprintInput,
  data: HomeData | undefined,
  current: () => boolean,
  base = 0,
): Promise<CompletionItem[] | undefined> {
  if (
    (position.kind !== "value" && position.kind !== "field") ||
    position.input !== input.id ||
    input.hidden ||
    !current()
  )
    return;
  let entities: Entity[] = [];
  let registry: Registry;
  const kind = inventoryKind(position, input);
  if (kind) {
    if (!data) return;
    [entities, registry] = await Promise.all([
      needsStates(kind, selectorConfig(input))
        ? data.entities().catch(() => [])
        : [],
      data.targets().catch(() => undefined),
    ]);
    if (!current()) return;
  }
  return render(
    doc,
    position,
    valueSuggestions(position, input, entities, registry),
    base,
  );
}

function kindOf(source: { kind?: string }): BlueprintKind | undefined {
  if (source.kind === "automation" || source.kind === "script")
    return source.kind;
}

export function inputWord(doc: TextDocument, position: Position) {
  return doc.getWordRangeAtPosition(position, /[\p{L}\p{M}\p{N}_.-]+/u);
}

// A completion probe can also match a prefix. A hover needs the entire ID.
export function inputTargetKind(
  spot: BlueprintPosition,
  input: BlueprintInput,
  id: string,
  start: number,
) {
  if (
    spot.kind !== "value" ||
    spot.start + spot.quote.length !== start ||
    spot.end - spot.quote.length !== start + id.length
  )
    return;
  const kind = inventoryKind(spot, input);
  if (kind === "entity" && !/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id)) return;
  return kind;
}

async function installed(data: HomeData, kind: BlueprintKind, text: string) {
  try {
    return blueprintIndex(await instanceCatalog(text, kind, data));
  } catch {
    return;
  }
}

function inputTarget(
  doc: TextDocument,
  position: Position,
  source: CompletionSource,
  index: Map<string, InstalledBlueprint>,
) {
  const range = inputWord(doc, position);
  if (!range) return;
  const spot = blueprintPosition(
    source.text,
    doc.offsetAt(range.end) - source.start,
  );
  const id = doc.getText(range);
  const start = doc.offsetAt(range.start) - source.start;
  if (spot?.kind !== "value" && id.includes(".")) {
    const use = instance(source.text);
    const definition = use && index.get(use.path);
    if (
      use &&
      definition &&
      managedInputEntities(source.text, use, definition).some(
        (hit) => hit.start === start && hit.id === id,
      )
    )
      return { id, kind: "entity" as const, range };
  }
  if (spot?.kind !== "value") return;
  const field = index
    .get(spot.path)
    ?.inputs.find((input) => input.id === spot.input);
  if (!field) return;
  const kind = inputTargetKind(spot, field, id, start);
  if (kind) return { id, kind, range };
}

export async function managedInputTarget(
  doc: TextDocument,
  position: Position,
  source: CompletionSource,
  current: () => boolean,
): Promise<{ id: string; kind: TargetKind; range: Range } | undefined> {
  const kind = kindOf(source);
  const valid = () => current() && source.current();
  if (
    doc.uri.scheme !== "spook" ||
    !kind ||
    !source.data ||
    !valid() ||
    !source.text.includes("use_blueprint") ||
    !instance(source.text)
  )
    return;
  const index = await installed(source.data, kind, source.text);
  if (index && valid()) return inputTarget(doc, position, source, index);
}

export function registerBlueprintAuthoring(
  resolve: ResolveSource,
  renderTarget?: typeof renderInputTarget,
) {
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
        if (hit.kind === "value" || hit.kind === "field") {
          const input = index
            .get(hit.path)
            ?.inputs.find((field) => field.id === hit.input);
          if (!input) return [];
          return valueCompletions(
            doc,
            hit,
            input,
            data,
            () => !stale(),
            source.start,
          );
        }
        return render(doc, hit, blueprintSuggestions(hit, index), source.start);
      },
    },
    " ",
    "/",
    '"',
    "'",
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
        if (!hit) {
          if (!renderTarget) return;
          const target = inputTarget(doc, position, source, index);
          if (!target) return;
          const { kind: targetKind, id, range } = target;
          return renderTarget(
            data,
            targetKind,
            id,
            range,
            () => !stale(),
          ).catch(() => undefined);
        }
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
