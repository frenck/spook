/**
 * Ctrl select (Cmd on macOS) on what the text names, to go there: an
 * entity to its more-info dialog, a script to its editor. And a hover on
 * an entity ID that says where X-ray finds it used, with a link there.
 *
 * What counts as a name, in YAML: a value that is the ID of an entity Home
 * Assistant has, plain, quoted, a list item or in a flow list like
 * `[light.a, light.b]`. The value of `action:` (or the old `service:`)
 * when it is a script. In a template: a string that is such an ID, like
 * `states('light.kitchen')`, and `states.light.kitchen`. Anything else,
 * and anything Spook is not sure of, is no name: a key, a comment of YAML
 * or of Jinja, `{% raw %}`, a template that makes its own `states`.
 *
 * CodeMirror binds Mod and select to adding a cursor. Spook takes that over
 * only on a name it resolved. Everywhere else the editor does what it
 * always does.
 *
 * Home Assistant's own ways in: the more-info dialog opens on the
 * `hass-more-info` event, the way its frontend fires it. Going to a page
 * is a select on a link, which Home Assistant catches and hands to its
 * `navigate`: that one also asks first when the page has unsaved changes.
 *
 * Where a template sits, and how YAML quotes it, is what `states-hints.ts`
 * and `state-values.ts` know. Where a value sits in YAML is what
 * `yaml-place.ts` knows. The hover is a `hoverTooltip` next to Home
 * Assistant's, the way the one of `action-help.ts` is. Home Assistant
 * shows the name and state of an entity in a template itself: Spook adds
 * only where X-ray finds it, never that again.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  ACTION_KEYS,
  element,
  namesAction,
  ownValue,
  SECONDARY,
} from "./action-help";
import {
  inYamlComment,
  isName,
  isSymbol,
  jinjaCharacters,
  tokenize,
} from "./state-values";
import {
  JINJA_BLOCK,
  ownDefinition,
  ownYamlVariable,
  RAW_BLOCK,
  yamlQuoteReader,
} from "./states-hints";
import {
  lineNumber,
  mappingAt,
  newYamlCache,
  parentMapping,
  readLines,
  type YamlCache,
  type YamlLine,
  type YamlMapping,
} from "./yaml-place";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

const HOVER_DELAY_IN_MS = 300;

// What X-ray said about an entity is used again within this. Long enough
// for a hover that comes back, short enough to follow an edit elsewhere.
const IMPACT_FRESH_IN_MS = 30_000;

// Spook stops waiting for X-ray after this: the card shows without it.
const ANSWER_TIMEOUT_IN_MS = 5000;

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

// The actions of the script integration itself. Home Assistant gives no
// script these names.
const SCRIPT_ACTIONS = new Set(["turn_on", "turn_off", "toggle", "reload"]);

// The mappings of a step whose `entity_id` is what the action acts on.
const TARGET_MAPPINGS = new Set(["target", "data"]);

// A template that makes its own `states` means something else by it.
const OWN_STATES = ownDefinition("states");
const OWN_STATES_YAML = ownYamlVariable("states");

// The kinds of place X-ray finds a use in, in the order it says them.
export const PLACE_KINDS = [
  "automation",
  "script",
  "scene",
  "group",
  "helper",
  "template",
  "dashboard",
] as const;

/** What a place in the text names, if it names anything Spook can open. */
export type NavigateTarget =
  | {
      kind: "entity";
      entityId: string;
      from: number;
      to: number;
      /** Whether it is what an action acts on: its target. */
      actedOn: boolean;
    }
  | { kind: "script"; scriptId: string; from: number; to: number };

/** A piece of text that may name something, and where it is. */
interface Named {
  value: string;
  from: number;
  to: number;
}

/** What X-ray says about an entity, as much as the hover reads. */
export interface EntityUsage {
  /** How many places use it, by kind. */
  kinds: Partial<Record<(typeof PLACE_KINDS)[number], number>>;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

export interface NavigateOptions {
  /** Whether the user has Spook in the code editor. */
  on: () => boolean;
  hass: () => HomeAssistant | undefined;
  /** Spook's own strings. */
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
  source: string;
}

/**
 * Whether the mouse at `position` is over the range. `side` says on which
 * side of the position it is, the way CodeMirror tells a hover: -1 is the
 * character before it.
 */
function covers(
  range: { from: number; to: number },
  position: number,
  side: number,
): boolean {
  return side < 0
    ? position > range.from && position <= range.to
    : position >= range.from && position < range.to;
}

/**
 * What a template names at a place. Undefined when the place is in no
 * template, null when it is in one but on nothing Spook reads as a name.
 */
export function templateNamedAt(
  text: string,
  position: number,
  side: number,
  yaml: boolean,
): Named | null | undefined {
  for (const block of templateBlocks(text, yaml)) {
    if (position < block.from || position > block.to) {
      continue;
    }
    return block.names.find((named) => covers(named, position, side)) ?? null;
  }

  return undefined;
}

/** Everything the templates in a text name, in the order it is written. */
export function templateNames(text: string, yaml: boolean): Named[] {
  return [...templateBlocks(text, yaml)].flatMap((block) => block.names);
}

/**
 * Every `{{ ... }}`, `{% ... %}` and `{# ... #}` of a text, with what it
 * names: a string, like the one of `states('light.kitchen')`, and
 * `states.light.kitchen`. A block in a comment of YAML names nothing.
 */
function* templateBlocks(
  text: string,
  yaml: boolean,
): Generator<{ from: number; to: number; names: Named[] }> {
  // Comments and the text of `{% raw %}` are blanked, keeping every
  // position: what they hold names nothing.
  const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));
  // A template that makes its own `states` means something else by it.
  const ownStates =
    OWN_STATES.test(text) || (yaml && OWN_STATES_YAML.test(text));
  // The blocks come in the order they are written: the text is read from
  // the top once for all of them.
  const yamlQuoteAt = yaml ? yamlQuoteReader(text) : undefined;

  for (const block of code.matchAll(JINJA_BLOCK)) {
    const from = block.index ?? 0;
    const to = from + block[0].length;
    const yamlQuote = yamlQuoteAt?.(from);
    if (yaml && inYamlComment(text, from, yamlQuote)) {
      yield { from, to, names: [] };
      continue;
    }

    const characters = jinjaCharacters(block[0], from, yamlQuote);
    const tokens = characters ? tokenize(characters) : [];
    const names: Named[] = [];
    for (const [at, token] of tokens.entries()) {
      // A string: what is between its quotes.
      if (token.kind === "string" && token.closing) {
        names.push({
          value: token.value,
          from: token.opening.to,
          to: token.closing.from,
        });
        continue;
      }

      // `states.light.kitchen`, not `trigger.states.light.kitchen`.
      if (
        !ownStates &&
        isName(token, "states") &&
        !isSymbol(tokens[at - 1], ".") &&
        isSymbol(tokens[at + 1], ".") &&
        isName(tokens[at + 2]) &&
        isSymbol(tokens[at + 3], ".") &&
        isName(tokens[at + 4])
      ) {
        names.push({
          value: `${tokens[at + 2].value}.${tokens[at + 4].value}`,
          from: token.from,
          to: tokens[at + 4].to,
        });
      }
    }
    yield { from, to, names };
  }
}

/**
 * The scalars of a flow list on one line, like `[light.a, 'light.b']`, by
 * where they are. Undefined for anything deeper, like a list in the list or
 * a mapping: those are not read.
 */
function flowItems(raw: string, offset: number): Named[] | undefined {
  if (!raw.endsWith("]")) {
    return undefined;
  }

  const items: Named[] = [];
  let start = 1;
  let quote: string | undefined;
  for (let at = 1; at < raw.length; at++) {
    const character = raw[at];
    if (quote) {
      // YAML's escapes: `''` in single quotes, a backslash in double ones.
      if (quote === "'" && character === "'" && raw[at + 1] === "'") {
        at++;
      } else if (quote === '"' && character === "\\") {
        at++;
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    // A quote opens a quoted item only where the item starts: in
    // `[Bob's light, light.kitchen]` it is part of the text.
    if (
      (character === "'" || character === '"') &&
      !raw.slice(start, at).trim()
    ) {
      quote = character;
    } else if ("[]{}".includes(character) && at !== raw.length - 1) {
      return undefined;
    } else if (character === "," || at === raw.length - 1) {
      const item = scalarItem(raw.slice(start, at), offset + start);
      if (item) {
        items.push(item);
      }
      start = at + 1;
    }
  }
  return items;
}

/**
 * One scalar as written, with the spaces around it trimmed. A quoted one
 * is what is between its quotes: an entity ID needs no escapes, and one
 * that has any is no entity ID anyway.
 */
function scalarItem(written: string, offset: number): Named | undefined {
  const trimmed = written.trim();
  if (!trimmed) {
    return undefined;
  }

  const from = offset + written.indexOf(trimmed);
  const quoted = /^(['"]).*\1$/.test(trimmed) && trimmed.length > 1;
  return quoted
    ? {
        value: trimmed.slice(1, -1),
        from: from + 1,
        to: from + trimmed.length - 1,
      }
    : { value: trimmed, from, to: from + trimmed.length };
}

/**
 * What a walk over every line of a text has worked out already: the
 * mappings and list holders, and whether the `entity_id` of a mapping is
 * what an action acts on. The items of a long list share all of those.
 */
interface Walk {
  yaml: YamlCache;
  actsOn: WeakMap<YamlMapping, boolean>;
}

/** The key that holds a value on a line, and the mapping that key is in. */
function holderOf(
  lines: (YamlLine | undefined)[],
  index: number,
  line: YamlLine,
  cache?: YamlCache,
): { key: string; mapping: YamlMapping } | undefined {
  if (line.key !== undefined) {
    const mapping = mappingAt(lines, index, line.column, line.dash, cache);
    return mapping && { key: line.key, mapping };
  }

  // A list item: the key that holds the list.
  const holder = mappingAt(lines, index, line.column, line.dash, cache)?.parent;
  if (holder?.key === undefined) {
    return undefined;
  }
  const mapping = mappingAt(
    lines,
    cache ? lineNumber(lines, holder, cache) : lines.indexOf(holder),
    holder.column,
    holder.dash,
    cache,
  );
  return mapping && { key: holder.key, mapping };
}

/** Whether a mapping is a step that performs an action. */
function isStep(
  mapping: YamlMapping,
  lines: (YamlLine | undefined)[],
  cache?: YamlCache,
) {
  return ACTION_KEYS.some(
    (key) =>
      mapping.entries.has(key) && namesAction(key, mapping, lines, cache),
  );
}

/**
 * Whether the `entity_id` in a mapping is what an action acts on: in the
 * step itself, the old way, or under its `target:` or `data:`.
 */
function actsOn(
  mapping: YamlMapping,
  lines: (YamlLine | undefined)[],
  cache?: YamlCache,
): boolean {
  if (isStep(mapping, lines, cache)) {
    return true;
  }
  const holder = mapping.parent?.key ?? "";
  if (mapping.item || !TARGET_MAPPINGS.has(holder)) {
    return false;
  }
  const step = parentMapping(lines, mapping, cache);
  if (step === undefined || !isStep(step, lines, cache)) {
    return false;
  }

  // `action: script.morning` runs that script itself: what is under its
  // `data:` are the script's variables, never what it acts on.
  return !(holder === "data" && runsScriptItself(step));
}

/** Whether a step runs a script by its own action, like `script.morning`. */
function runsScriptItself(step: YamlMapping): boolean {
  return ACTION_KEYS.some((key) => {
    const scriptId = /^script\.([a-z0-9_]+)$/.exec(
      step.entries.get(key)?.value ?? "",
    )?.[1];
    return scriptId !== undefined && !SCRIPT_ACTIONS.has(scriptId);
  });
}

/** The values written on one line of YAML, and the key that holds them. */
interface YamlValues {
  key: string;
  mapping: YamlMapping;
  line: YamlLine;
  lines: (YamlLine | undefined)[];
  items: Named[];
  walk?: Walk;
}

/**
 * The values on a line, plain or in a flow list. Not a key, nothing in a
 * comment, a block of text or a string over several lines: the lines leave
 * those out. Not a template either: that is read as one, in
 * `templateBlocks`.
 */
function valuesOnLine(
  text: string,
  lines: (YamlLine | undefined)[],
  index: number,
  walk?: Walk,
): YamlValues | undefined {
  // A value that goes on on the lines below is more than what this line
  // shows: `icon: mdi:fan` with `  is the one` under it is one text.
  const line = lines[index];
  if (!line || line.goesOn) {
    return undefined;
  }

  const written = text.slice(line.valueFrom, line.valueTo);
  if (/\{[{%#]/.test(written)) {
    return undefined;
  }

  const items = written.startsWith("[")
    ? flowItems(written, line.valueFrom)
    : [scalarItem(written, line.valueFrom)];
  // A key without a value, like the entity of a scene that holds a
  // mapping: nothing to name, and no mapping to work out for it.
  const named = items?.filter((item) => item !== undefined);
  if (!named?.length) {
    return undefined;
  }

  const holder = holderOf(lines, index, line, walk?.yaml);
  if (!holder) {
    return undefined;
  }
  return { ...holder, line, lines, items: named, walk };
}

/** What one value names: an entity ID, or the script of an action. */
function yamlTarget(
  values: YamlValues,
  { from, to, value }: Named,
): NavigateTarget | undefined {
  const { key, mapping, lines, walk } = values;

  // The value of `action:` names an action, or on a card something like
  // `toggle`: never an entity. Only the action of a step is a script.
  if (ACTION_KEYS.includes(key)) {
    const scriptId = /^script\.([a-z0-9_]+)$/.exec(value)?.[1];
    return scriptId &&
      !SCRIPT_ACTIONS.has(scriptId) &&
      namesAction(key, mapping, lines, walk?.yaml)
      ? { kind: "script", scriptId, from, to }
      : undefined;
  }

  return ENTITY_ID.test(value)
    ? {
        kind: "entity",
        entityId: value,
        from,
        to,
        actedOn: key === "entity_id" && actsOnOnce(mapping, lines, walk),
      }
    : undefined;
}

/** `actsOn`, worked out once a mapping during a walk. */
function actsOnOnce(
  mapping: YamlMapping,
  lines: (YamlLine | undefined)[],
  walk: Walk | undefined,
): boolean {
  if (!walk) {
    return actsOn(mapping, lines);
  }
  if (!walk.actsOn.has(mapping)) {
    walk.actsOn.set(mapping, actsOn(mapping, lines, walk.yaml));
  }
  return walk.actsOn.get(mapping)!;
}

/** What a YAML value names at a place: an entity ID, or the script of an action. */
export function yamlTargetAt(
  text: string,
  position: number,
  side: number,
): NavigateTarget | undefined {
  const index = text.slice(0, position).split("\n").length - 1;
  const lines = readLines(text, index);
  const line = lines[index];
  if (!line || position < line.valueFrom || position > line.valueTo) {
    return undefined;
  }

  const values = valuesOnLine(text, lines, index);
  const named = values?.items.find((item) => covers(item, position, side));
  return values && named && yamlTarget(values, named);
}

/**
 * Every value of a YAML text, with the key that holds it, in the order it
 * is written. Each document of the text on its own, the way `yamlTargetAt`
 * reads one.
 */
export function* yamlValues(text: string): Generator<{
  key: string;
  named: Named;
  line: YamlLine;
  target?: NavigateTarget;
}> {
  const count = text.split("\n").length;
  let lines: (YamlLine | undefined)[] = [];
  let documentEnd = -1;
  let walk: Walk | undefined;

  for (let index = 0; index < count; index++) {
    // What a walk works out is about the lines of one document.
    if (index > documentEnd) {
      lines = readLines(text, index);
      documentEnd = documentEndOf(text, index);
      walk = { yaml: newYamlCache(), actsOn: new WeakMap() };
    }

    const values = valuesOnLine(text, lines, index, walk);
    for (const named of values?.items ?? []) {
      yield {
        key: values!.key,
        named,
        line: values!.line,
        target: yamlTarget(values!, named),
      };
    }
  }
}

/** The number of the last line of the YAML document a line is in. */
function documentEndOf(text: string, index: number): number {
  const lines = text.split("\n");
  for (let next = index + 1; next < lines.length; next++) {
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(lines[next])) {
      return next - 1;
    }
  }
  return lines.length - 1;
}

/**
 * What the text names at a place, if it names something Home Assistant
 * has: an entity it knows, or a script it has an action for. `yaml` when
 * the text is YAML with templates in it, rather than one template.
 */
export function targetAt(
  text: string,
  position: number,
  side: number,
  yaml: boolean,
  hass: Pick<HomeAssistant, "states" | "entities" | "services">,
): NavigateTarget | undefined {
  const inTemplate = templateNamedAt(text, position, side, yaml);
  let target: NavigateTarget | undefined;
  if (inTemplate) {
    target = {
      kind: "entity",
      entityId: inTemplate.value,
      from: inTemplate.from,
      to: inTemplate.to,
      actedOn: false,
    };
  } else if (inTemplate === undefined && yaml) {
    target = yamlTargetAt(text, position, side);
  }

  if (target?.kind === "script") {
    const scripts = ownValue(hass.services, "script");
    return ownValue(scripts, target.scriptId) ? target : undefined;
  }

  return target &&
    ENTITY_ID.test(target.entityId) &&
    (ownValue(hass.states, target.entityId) ||
      ownValue(hass.entities, target.entityId))
    ? target
    : undefined;
}

/**
 * Whether Mod is held for a select, and nothing else: the select CodeMirror
 * turns into another cursor. Cmd on macOS, Ctrl elsewhere, the way
 * CodeMirror tells them apart.
 */
export function isModSelect(event: MouseEvent): boolean {
  const mac =
    /Mac/.test(navigator.platform) || /Mobile\/\w+/.test(navigator.userAgent);
  return (
    event.button === 0 &&
    !event.shiftKey &&
    !event.altKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/** The name of the key for Mod, the way the user's keyboard says it. */
function modKey(): string {
  return /Mac/.test(navigator.platform) ||
    /Mobile\/\w+/.test(navigator.userAgent)
    ? "Cmd"
    : "Ctrl";
}

/**
 * The frame on Home Assistant's page that holds an editor, like the
 * preview in Spook's panel: Home Assistant listens on its own page, and
 * an event or a select in the frame's document never reaches it. Undefined
 * for an editor on Home Assistant's page itself.
 */
function frameAround(from: Element): Element | undefined {
  if (from.ownerDocument === document) {
    return undefined;
  }

  const frame = from.ownerDocument.defaultView?.frameElement;
  return frame?.ownerDocument === document ? frame : undefined;
}

/**
 * Goes to a page of Home Assistant the way a link in it does: a select on
 * a link, which Home Assistant catches and hands to its own `navigate`.
 * That one asks first when the page has unsaved changes, and closes open
 * dialogs. Without Home Assistant around, the browser follows the link.
 * From a frame, the link goes next to the frame: in the frame, the frame
 * itself would follow it.
 */
export function goTo(from: HTMLElement, path: string): void {
  const link = document.createElement("a");
  link.href = path;
  link.hidden = true;
  (frameAround(from)?.parentNode ?? from).appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}

/** Opens the more-info dialog of an entity, the way Home Assistant does. */
export function openMoreInfo(from: HTMLElement, entityId: string): void {
  (frameAround(from) ?? from).dispatchEvent(
    new CustomEvent("hass-more-info", {
      detail: { entityId },
      bubbles: true,
      composed: true,
    }),
  );
}

/** The editor of a script, by the key Home Assistant gives it. */
export const scriptEditorPath = (scriptId: string): string =>
  `/config/script/edit/${encodeURIComponent(scriptId)}`;

/** The page of an entity in X-ray, in Spook's panel. */
export const xrayPath = (entityId: string): string =>
  `/spook/xray/entity/${encodeURIComponent(entityId)}`;

/**
 * What a Mod select on a target does, or undefined when it does nothing:
 * then the select stays CodeMirror's. Only an administrator can open an
 * editor. A script an action acts on opens in its editor, by the key of
 * the script, which the entity registry has: its entity ID may have been
 * renamed. Any other entity opens its more-info dialog.
 */
export function opener(
  target: NavigateTarget,
  editor: HTMLElement,
  hass: Pick<HomeAssistant, "entities" | "user" | "callWS">,
): (() => Promise<void>) | undefined {
  const admin = hass.user?.is_admin === true;

  if (target.kind === "script") {
    return admin
      ? async () => goTo(editor, scriptEditorPath(target.scriptId))
      : undefined;
  }

  const { entityId } = target;
  if (
    admin &&
    target.actedOn &&
    ownValue(hass.entities, entityId)?.platform === "script"
  ) {
    return async () => {
      const entry = await hass.callWS<{
        platform?: unknown;
        unique_id?: unknown;
      }>({ type: "config/entity_registry/get", entity_id: entityId });
      // Not a script after all: nothing, rather than a guess.
      if (entry?.platform === "script" && typeof entry.unique_id === "string") {
        goTo(editor, scriptEditorPath(entry.unique_id));
      }
    };
  }

  return async () => openMoreInfo(editor, entityId);
}

/** What `spook/xray/impact` answered, as much as the hover reads. */
export function readUsage(answer: unknown): EntityUsage | undefined {
  const uses = (answer as { uses?: unknown } | undefined)?.uses;
  if (typeof uses !== "object" || uses === null) {
    return undefined;
  }

  const kinds: EntityUsage["kinds"] = {};
  for (const kind of PLACE_KINDS) {
    const places = (uses as Record<string, unknown>)[kind];
    if (Array.isArray(places) && places.length) {
      kinds[kind] = places.length;
    }
  }
  return { kinds };
}

/** The words of a list in the language of the user, or with commas. */
function listed(parts: string[], language: string | undefined): string {
  try {
    return new Intl.ListFormat(language, { type: "unit" }).format(parts);
  } catch {
    return parts.join(", ");
  }
}

/**
 * The card of a hover: where X-ray finds the entity used, with a link
 * there, and how to open it. Without `usage`, only the last.
 */
export function navigateCard(
  entityId: string,
  usage: EntityUsage | undefined,
  translate: LocalizeFunc,
  stringKey: (key: string) => string,
  source: string,
  language?: string,
): HTMLElement {
  const card = element(
    "div",
    "display: grid; gap: 4px; padding: 6px 10px; max-width: 360px; line-height: 1.5; white-space: normal;",
  );
  card.className = "spook-navigate";
  const words = (key: string, values?: Record<string, string | number>) =>
    translate(stringKey(`navigate.${key}`), values);
  const line = (text: string, style = "") => {
    if (text) {
      card.append(element("div", `font-size: 0.9em; ${style}`, text));
    }
  };

  if (usage) {
    const parts = PLACE_KINDS.flatMap((kind) => {
      const count = usage.kinds[kind];
      return count ? [words(`kinds.${kind}`, { count })] : [];
    });

    // Found nowhere is what X-ray can read, never "unused": a place that
    // works out what it uses only when it runs can use it all the same.
    line(
      parts.length
        ? words("used_by", { kinds: listed(parts, language) })
        : words("found_nowhere"),
    );

    const label = words("show_in_xray");
    if (label) {
      const link = element(
        "a",
        "font-size: 0.9em; color: var(--primary-color);",
        label,
      ) as HTMLAnchorElement;
      const path = xrayPath(entityId);
      link.href = path;
      // In a frame, the frame would follow the link itself: Home Assistant
      // goes there instead. A select with a modifier, like for a new tab,
      // stays the browser's.
      link.addEventListener("click", (event) => {
        const plain =
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey;
        if (plain && frameAround(link)) {
          event.preventDefault();
          goTo(link, path);
        }
      });
      card.append(link);
    }
  }

  line(words("open", { key: modKey() }), SECONDARY);
  card.append(element("div", `${SECONDARY} font-size: 0.8em;`, source));
  return card;
}

/**
 * Adds the Mod select and the hover to an editor. Each asks, every time,
 * whether the switch is on and the editor holds YAML or a template.
 */
export function installNavigate(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: NavigateOptions,
): void {
  const ready = (): { hass: HomeAssistant; yaml: boolean } | undefined => {
    const hass = options.hass();
    const yaml = editor.mode === "yaml";
    return options.on() && hass?.states && (yaml || editor.mode === "jinja2")
      ? { hass, yaml }
      : undefined;
  };

  // What X-ray said about each entity, for the life of the editor. A
  // failed ask is not kept: the next hover asks again.
  const usages = new Map<
    string,
    { usage: Promise<EntityUsage | undefined>; at: number }
  >();
  const usageOf = (hass: HomeAssistant, entityId: string) => {
    const kept = usages.get(entityId);
    if (kept && Date.now() - kept.at < IMPACT_FRESH_IN_MS) {
      return kept.usage;
    }

    const usage = hass
      .callWS({ type: "spook/xray/impact", entity_id: entityId })
      .then(readUsage, () => undefined);
    const asked = { usage, at: Date.now() };
    usages.set(entityId, asked);
    usage.then((read) => {
      if (!read && usages.get(entityId) === asked) {
        usages.delete(entityId);
      }
    });
    return usage;
  };

  // The hover that waits, for X-ray and for Spook's strings. Home
  // Assistant cannot take a question back, but a hover nobody looks at any
  // more stops waiting, and shows nothing when the answer comes after all.
  let waiting: AbortController | undefined;
  const stopWaiting = () => waiting?.abort();
  view.dom?.addEventListener?.("mouseleave", stopWaiting);

  const awaitUsage = (
    usage: Promise<EntityUsage | undefined>,
    stopped: AbortSignal,
  ): Promise<EntityUsage | undefined | "stopped"> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_IN_MS);
      stopped.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve("stopped");
      });
      usage.then((read) => {
        clearTimeout(timer);
        resolve(read);
      });
    });

  const hover = async (hoverView: any, position: number, side: -1 | 1) => {
    try {
      const found = ready();
      const target =
        found &&
        targetAt(
          hoverView.state.doc.toString(),
          position,
          side,
          found.yaml,
          found.hass,
        );
      // Only an entity: an action has the hover of `action-help.ts`.
      if (!found || target?.kind !== "entity") {
        stopWaiting();
        return null;
      }

      stopWaiting();
      const controller = new AbortController();
      waiting = controller;

      const { hass } = found;
      const usage =
        hass.user?.is_admin === true
          ? await awaitUsage(usageOf(hass, target.entityId), controller.signal)
          : undefined;
      const translate = usage !== "stopped" && (await options.strings());
      if (controller.signal.aborted || !translate || !options.on()) {
        return null;
      }

      return {
        pos: target.from,
        end: target.to,
        above: true,
        create: () => ({
          dom: navigateCard(
            target.entityId,
            usage,
            translate,
            options.stringKey,
            options.source,
            hass.language,
          ),
        }),
      };
    } catch {
      return null;
    }
  };

  const mousedown = (event: MouseEvent, eventView: any): boolean => {
    try {
      const found = isModSelect(event) ? ready() : undefined;
      const position =
        found && eventView.posAtCoords({ x: event.clientX, y: event.clientY });
      if (!found || typeof position !== "number") {
        return false;
      }

      // Which side of the position the mouse is on, like a hover says.
      const left = eventView.coordsAtPos?.(position)?.left;
      const side = typeof left === "number" && event.clientX < left ? -1 : 1;
      const target = targetAt(
        eventView.state.doc.toString(),
        position,
        side,
        found.yaml,
        found.hass,
      );
      const open = target && opener(target, editor, found.hass);
      if (!open) {
        return false;
      }

      open().catch(() => {
        // Home Assistant did not answer: nothing opens.
      });
      // Taken: CodeMirror adds no cursor for this select, and the browser
      // does not move the caret there either.
      event.preventDefault();
      return true;
    } catch {
      return false;
    }
  };

  // `StateEffect` is not exported: the class of the effect `scrollIntoView`
  // makes, like the linter does.
  const EditorView = view.constructor;
  const StateEffect = EditorView?.scrollIntoView?.(0)?.constructor;
  if (typeof StateEffect?.appendConfig?.of !== "function") {
    return;
  }

  if (typeof codemirror.hoverTooltip === "function") {
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        codemirror.hoverTooltip(hover, { hoverTime: HOVER_DELAY_IN_MS }),
      ),
    });
  }
  if (typeof EditorView.domEventHandlers === "function") {
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.domEventHandlers({ mousedown }),
      ),
    });
  }
}
