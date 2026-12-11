/**
 * Help with actions in YAML: the names of actions after `action:`, the
 * fields of the action under its `data:`, the values of a field that has a
 * fixed set of them, and a hover on an action or a field that says what it
 * is and does. All from `hass.services`, what the frontend already has.
 *
 * In Home Assistant's own words: the names and descriptions come from its
 * translations of the `services` category, the way its own action editor
 * loads them, and the labels of options from the `selector` one.
 *
 * Next to Home Assistant's completions, never in their place. Home
 * Assistant hands its completion sources to CodeMirror as `override`, an
 * array of its own per editor that CodeMirror reads again on every request.
 * Spook pushes one more source into that array. A second `autocompletion`
 * would not do: CodeMirror refuses two `override`s. The hover is a
 * `hoverTooltip` of its own, next to Home Assistant's.
 *
 * Where the cursor is comes from `yaml-place.ts`. The syntax tree of the
 * editor is asked first whether the place is plain YAML at all: not a
 * quoted string, a comment, a block of text or a template. Unsure, and
 * Spook offers nothing.
 */
import type {
  HassService,
  HassServiceField,
  HomeAssistant,
  LocalizeFunc,
} from "@spook/shared/hass";
import {
  ancestorKeys,
  parentMapping,
  placeAt,
  tokenAt,
  type YamlCache,
  type YamlMapping,
  type YamlPlace,
} from "./yaml-place";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

// The keys that name the action of a step, in the order they win. A card
// has `perform_action` next to `action: perform-action`, `service` is the
// old name.
export const ACTION_KEYS = ["perform_action", "action", "service"];

// Somewhere under these, `action` is something else: the action of a
// button on a notification, say, or anything somebody keeps in a variable.
const NOT_STEPS = new Set(["data", "event_data", "variables", "input"]);

// The nodes of the syntax tree a place may sit in: plain YAML, in Home
// Assistant's mix of Jinja on YAML. Anything else, like `QuotedLiteral`,
// `BlockLiteral`, `Comment`, `FlowMapping` or `Interpolation`, and the
// lines do not say what the place is. The canary reads this list.
//
// `⚠` is the node of what the parser could not read: a key half typed, at
// the end of the text, is one. The lines judge that place; a string or a
// template around it still has its own node higher up.
export const PLAIN_YAML_NODES = new Set([
  "Template",
  "Text",
  "Stream",
  "Document",
  "BlockMapping",
  "BlockSequence",
  "Item",
  "Pair",
  "Key",
  "Literal",
  ":",
  "-",
  "⚠",
]);

const HOVER_DELAY_IN_MS = 300;

/** What a completion looks like to CodeMirror. */
export interface ActionCompletion {
  label: string;
  detail?: string;
  apply?: string;
  boost?: number;
  section?: string;
  info?: () => HTMLElement;
}

export interface ActionCompletions {
  from: number;
  options: ActionCompletion[];
  validFor: RegExp;
}

/** What the completions and hovers need from the editor around them. */
export interface ActionHelpContext {
  hass: Pick<HomeAssistant, "services" | "localize">;
  /** Spook's own strings, and the full key of one. */
  translate: LocalizeFunc;
  stringKey: (key: string) => string;
  /** The ghost, under everything Spook says. */
  source: string;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

export interface ActionHelpOptions {
  /** Whether the user has Spook in the code editor. */
  on: () => boolean;
  hass: () => HomeAssistant | undefined;
  /** Spook's own strings. */
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
  source: string;
}

// Home Assistant's translations of actions and of selector options, loaded
// once a page. A failed load is tried again.
let serviceStrings: Promise<LocalizeFunc[]> | undefined;

function loadServiceStrings(hass: HomeAssistant): Promise<LocalizeFunc[]> {
  serviceStrings ??= Promise.all([
    hass.loadBackendTranslation("services"),
    hass.loadBackendTranslation("selector"),
  ]).catch((error: unknown) => {
    serviceStrings = undefined;
    throw error;
  });
  return serviceStrings;
}

/** What an object holds under a key itself, not what its prototype has. */
export function ownValue<T>(
  object: Record<string, T> | null | undefined,
  key: string,
): T | undefined {
  return object && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

/** The action of an ID like `light.turn_on`, if Home Assistant has it. */
function findAction(
  hass: ActionHelpContext["hass"],
  actionId: string | undefined,
): { domain: string; service: string; action: HassService } | undefined {
  const match = /^([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(actionId ?? "");
  // Own keys only: `__proto__.constructor` is no action.
  const services = match && ownValue(hass.services, match[1]);
  const action = match && ownValue(services, match[2]);
  return action ? { domain: match[1], service: match[2], action } : undefined;
}

/**
 * The action a step names, from the keys of its mapping. Only a key that
 * names the action of a step counts: a mapping under `variables` that
 * happens to hold `action:` is no step.
 */
function stepAction(
  hass: ActionHelpContext["hass"],
  mapping: YamlMapping | undefined,
  lines: YamlPlace["lines"],
) {
  if (!mapping) {
    return undefined;
  }

  for (const key of ACTION_KEYS) {
    const found =
      namesAction(key, mapping, lines) &&
      findAction(hass, mapping.entries.get(key)?.value);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * Whether `key` of this mapping names the action of a step. Every source
 * asks this, the fields, values and hovers under `data:` too.
 */
export function namesAction(
  key: string | undefined,
  mapping: YamlMapping,
  lines: YamlPlace["lines"],
  cache?: YamlCache,
): boolean {
  if (!key || !ACTION_KEYS.includes(key)) {
    return false;
  }

  // The `action` of a card's `tap_action` is `toggle`, `navigate` and the
  // like. Its action, if it performs one, is in `perform_action`.
  const holder = mapping.parent?.key ?? "";
  if (key === "action" && !mapping.item && holder.endsWith("_action")) {
    return false;
  }

  // Ancestors that could not all be read could be any of these.
  const ancestors = ancestorKeys(lines, mapping, cache);
  return (
    ancestors !== undefined &&
    !ancestors.some((ancestor) => NOT_STEPS.has(ancestor))
  );
}

/** The action whose `data:` this mapping is, if it is one. */
function dataOf(
  hass: ActionHelpContext["hass"],
  mapping: YamlMapping,
  lines: YamlPlace["lines"],
) {
  if (mapping.item || mapping.parent?.key !== "data") {
    return undefined;
  }
  return stepAction(hass, parentMapping(lines, mapping), lines);
}

/**
 * The fields of an action by their key, those of its sections too: the
 * advanced fields of `light.turn_on` sit in a section of their own.
 */
export function actionFields(
  action: HassService,
): Record<string, HassServiceField> {
  const fields: Record<string, HassServiceField> = {};
  for (const [key, field] of Object.entries(action.fields ?? {})) {
    if (field?.fields) {
      Object.assign(fields, field.fields);
    } else if (field) {
      fields[key] = field;
    }
  }
  return fields;
}

/** The name and description of an action, translated where Home Assistant has it. */
function actionText(
  hass: ActionHelpContext["hass"],
  domain: string,
  service: string,
  action: HassService,
): { name: string; description: string } {
  const key = `component.${domain}.services.${service}`;
  const placeholders = action.description_placeholders;
  return {
    name: hass.localize(`${key}.name`, placeholders) || action.name || service,
    description:
      hass.localize(`${key}.description`, placeholders) ||
      action.description ||
      "",
  };
}

/** The name and description of a field, translated where Home Assistant has it. */
function fieldText(
  hass: ActionHelpContext["hass"],
  domain: string,
  service: string,
  action: HassService,
  key: string,
  field: HassServiceField,
): { name: string; description: string } {
  const prefix = `component.${domain}.services.${service}.fields.${key}`;
  const placeholders = action.description_placeholders;
  return {
    name: hass.localize(`${prefix}.name`, placeholders) || field.name || key,
    description:
      hass.localize(`${prefix}.description`, placeholders) ||
      field.description ||
      "",
  };
}

type FieldValue = string | number | boolean;

const isFieldValue = (value: unknown): value is FieldValue =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean";

// What YAML reads as something else than the text itself, the way Home
// Assistant reads it (YAML 1.1): a boolean, null, a number, a date. Plain,
// `yes`, `off`, `~`, `0x1f`, `1_000`, `.inf` or `2026-12-10` stop being
// text.
const NOT_TEXT = new RegExp(
  [
    String.raw`^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF)$`,
    String.raw`^(?:~|null|Null|NULL)$`,
    String.raw`^[-+]?(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9_]+)(?:[eE][-+]?[0-9]+)?$`,
    String.raw`^[-+]?0(?:b[01_]+|x[0-9a-fA-F_]+|o?[0-7_]+)$`,
    String.raw`^[-+]?(?:\.(?:inf|Inf|INF)|[0-9][0-9_]*(?::[0-5]?[0-9])+(?:\.[0-9_]*)?)$`,
    String.raw`^\.(?:nan|NaN|NAN)$`,
    String.raw`^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}`,
  ].join("|"),
);

// What single quotes cannot hold as it is: a line break folds into a space
// there, and the rest is no printable character YAML takes literally.
// eslint-disable-next-line no-control-regex -- exactly those are looked for.
const NEEDS_ESCAPES = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]/;

// What JSON leaves as it is, but YAML does not take literally in double
// quotes either.
const UNPRINTABLE = /[\u007f-\u009f\u2028\u2029\ufeff]/g;

/**
 * A value or a key as YAML writes it, so it reads back as the same value: a
 * boolean or a number as it is (with a `.` before an exponent, `1.0e-7`),
 * text plain where YAML takes it as that text, in single quotes where it
 * would not, like `'on'`, `'123'` or `'a: b'`,
 * and in double quotes with escapes where it holds a line break or another
 * character single quotes cannot hold, like `"first\nsecond"`.
 */
export function yamlScalar(value: FieldValue): string {
  if (typeof value === "number") {
    // YAML 1.1 reads `1e-7` as text: its exponent wants a `.` before it.
    return String(value).replace(/^(-?\d+)e/, "$1.0e");
  }
  if (typeof value !== "string") {
    return String(value);
  }

  // Every escape JSON writes is one YAML's double quotes read the same.
  if (NEEDS_ESCAPES.test(value)) {
    return JSON.stringify(value).replace(
      UNPRINTABLE,
      (character) =>
        `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  }

  const plain =
    value !== "" &&
    value === value.trim() &&
    !NOT_TEXT.test(value) &&
    // Characters that start something else than text.
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(value) &&
    !/: |:$| #/.test(value);
  return plain ? value : `'${value.replace(/'/g, "''")}'`;
}

/**
 * The values a field takes, when its selector has a fixed set of them, with
 * their labels. Undefined for any other selector: the value is free, or Home
 * Assistant completes it itself, like an entity ID.
 */
function fieldValues(
  hass: ActionHelpContext["hass"],
  domain: string,
  field: HassServiceField,
): { value: FieldValue; label?: string }[] | undefined {
  const selector = field.selector ?? {};

  if ("boolean" in selector) {
    return [{ value: true }, { value: false }];
  }

  if ("constant" in selector) {
    const constant = selector.constant as { value?: unknown } | null;
    return isFieldValue(constant?.value)
      ? [{ value: constant.value }]
      : undefined;
  }

  const select = selector.select as {
    options?: unknown[];
    translation_key?: string;
    multiple?: boolean;
  } | null;
  // One that takes several wants a list, and lists are not completed.
  if (
    !("select" in selector) ||
    !Array.isArray(select?.options) ||
    select.multiple
  ) {
    return undefined;
  }

  return select.options.flatMap((option) => {
    const value =
      typeof option === "object" && option !== null
        ? (option as { value?: unknown }).value
        : option;
    if (!isFieldValue(value)) {
      return [];
    }

    const ownLabel =
      typeof option === "object" && option !== null
        ? (option as { label?: unknown }).label
        : undefined;
    const label =
      (select.translation_key &&
        hass.localize(
          `component.${domain}.selector.${select.translation_key}.options.${value}`,
        )) ||
      (typeof ownLabel === "string" ? ownLabel : undefined);
    return [{ value, label }];
  });
}

/** Markdown links as their text: the help is plain text. */
function plain(text: string): string {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();
}

/** An example as it would be written in YAML, near enough. */
function exampleText(example: unknown): string | undefined {
  if (example === undefined || example === null || example === "") {
    return undefined;
  }
  return typeof example === "object"
    ? JSON.stringify(example)
    : String(example);
}

export function element(
  tag: string,
  style: string,
  text?: string,
): HTMLElement {
  const created = document.createElement(tag);
  created.style.cssText = style;
  if (text !== undefined) {
    created.textContent = text;
  }
  return created;
}

export const SECONDARY = "color: var(--secondary-text-color);";
export const CODE = "font-family: var(--ha-font-family-code, monospace);";

/**
 * The help of an action or a field: its ID and name, what it does, and for
 * a field whether it is required and an example. With the ghost under it.
 */
export function helpCard(
  context: ActionHelpContext,
  help: {
    id: string;
    name: string;
    description: string;
    required?: boolean;
    example?: string;
  },
): HTMLElement {
  const card = element(
    "div",
    "display: grid; gap: 4px; padding: 6px 10px; max-width: 360px; line-height: 1.5; white-space: normal;",
  );
  card.className = "spook-action-help";

  const heading = element("div", "font-size: 0.9em;");
  heading.append(element("strong", CODE, help.id));
  if (help.name && help.name !== help.id) {
    heading.append(" ", element("span", SECONDARY, help.name));
  }
  card.append(heading);

  if (help.description) {
    card.append(
      element("div", `${SECONDARY} font-size: 0.9em;`, plain(help.description)),
    );
  }

  if (help.required) {
    const required = context.translate(
      context.stringKey("action_help.required"),
    );
    if (required) {
      card.append(element("div", "font-size: 0.9em;", required));
    }
  }

  if (help.example) {
    const example = context.translate(
      context.stringKey("action_help.example"),
      { example: help.example },
    );
    if (example) {
      card.append(element("div", `${SECONDARY} font-size: 0.9em;`, example));
    }
  }

  card.append(element("div", `${SECONDARY} font-size: 0.8em;`, context.source));
  return card;
}

/** The help of an action, by its ID. */
function actionHelp(
  context: ActionHelpContext,
  found: NonNullable<ReturnType<typeof findAction>>,
): Parameters<typeof helpCard>[1] {
  return {
    id: `${found.domain}.${found.service}`,
    ...actionText(context.hass, found.domain, found.service, found.action),
  };
}

/** The help of a field of an action. */
function fieldHelp(
  context: ActionHelpContext,
  found: NonNullable<ReturnType<typeof findAction>>,
  key: string,
  field: HassServiceField,
): Parameters<typeof helpCard>[1] {
  return {
    id: key,
    ...fieldText(
      context.hass,
      found.domain,
      found.service,
      found.action,
      key,
      field,
    ),
    required: field.required === true,
    example: exampleText(field.example),
  };
}

/** Every action Home Assistant has, as completions. */
function actionCompletions(context: ActionHelpContext): ActionCompletion[] {
  const options: ActionCompletion[] = [];
  for (const [domain, services] of Object.entries(
    context.hass.services ?? {},
  )) {
    for (const [service, action] of Object.entries(services)) {
      const found = { domain, service, action };
      const help = actionHelp(context, found);
      options.push({
        label: help.id,
        detail: help.name !== service ? help.name : undefined,
        section: context.source,
        info: () => helpCard(context, help),
      });
    }
  }
  return options;
}

/**
 * A value with the spaces YAML needs around it at the place: after a colon
 * that has none yet, the way Home Assistant's entity completion adds it,
 * and before a comment right behind the cursor.
 */
function spaced(value: string, place: YamlPlace): string {
  return `${place.spaceBefore ? " " : ""}${value}${place.spaceAfter ? " " : ""}`;
}

/**
 * What to offer at a place, if anything. The place comes from `placeAt`:
 * plain YAML, nothing quoted, nothing after the cursor.
 */
export function completionsAt(
  place: YamlPlace,
  context: ActionHelpContext,
): ActionCompletions | undefined {
  const { hass, source } = context;

  // The value of `action:`: the actions.
  if (place.kind === "value") {
    if (namesAction(place.key, place.mapping, place.lines)) {
      const options = actionCompletions(context).map((option) => ({
        ...option,
        apply: spaced(option.label, place),
      }));
      return options.length
        ? { from: place.from, options, validFor: /^[\w.]*$/ }
        : undefined;
    }
  }

  const found = dataOf(hass, place.mapping, place.lines);
  if (!found) {
    return undefined;
  }
  const fields = actionFields(found.action);

  // A new key under `data:`: the fields not written yet.
  if (place.kind === "key") {
    const options = Object.entries(fields)
      .filter(([key]) => !place.mapping.entries.has(key))
      .map(([key, field]): ActionCompletion => {
        const help = fieldHelp(context, found, key, field);
        return {
          label: key,
          detail: help.name !== key ? help.name : undefined,
          // The field of a script can be any text, like `01` or `a: b`.
          apply: `${yamlScalar(key)}: `,
          // The required ones first, where they match as well.
          boost: help.required ? 1 : 0,
          section: source,
          info: () => helpCard(context, help),
        };
      });
    return options.length
      ? { from: place.from, options, validFor: /^[\w-]*$/ }
      : undefined;
  }

  // The value of a field under `data:`: its values, if it has a set.
  const field =
    place.key === undefined ? undefined : ownValue(fields, place.key);
  const values = field && fieldValues(hass, found.domain, field);
  if (!values?.length) {
    return undefined;
  }
  return {
    from: place.from,
    options: values.map(({ value, label }) => ({
      label: String(value),
      detail: label && label !== String(value) ? label : undefined,
      apply: spaced(yamlScalar(value), place),
      section: source,
    })),
    validFor: /^[\w.-]*$/,
  };
}

/** What a hover over a place says, if anything, and where it covers. */
export function hoverAt(
  text: string,
  position: number,
  context: ActionHelpContext,
):
  | { from: number; to: number; help: Parameters<typeof helpCard>[1] }
  | undefined {
  const token = tokenAt(text, position);
  if (!token) {
    return undefined;
  }
  const { kind, from, to, line, mapping, lines } = token;

  if (kind === "value" && namesAction(line.key, mapping, lines)) {
    const found = findAction(context.hass, line.value);
    return found ? { from, to, help: actionHelp(context, found) } : undefined;
  }

  if (kind === "key") {
    const found = dataOf(context.hass, mapping, lines);
    const field = found && ownValue(actionFields(found.action), line.key!);
    return found && field
      ? { from, to, help: fieldHelp(context, found, line.key!, field) }
      : undefined;
  }

  return undefined;
}

/**
 * Whether a place is plain YAML, by the syntax tree of the editor. No tree,
 * or one that does not reach the place yet, and it is not: there is no
 * telling.
 */
export function inPlainYaml(
  codemirror: any,
  state: any,
  position: number,
  side: -1 | 1,
): boolean {
  try {
    // The tree can end before the text does, while CodeMirror still parses:
    // past its end, it does not know either.
    const tree = codemirror.syntaxTree?.(state);
    if (!tree || position > tree.length) {
      return false;
    }

    let node = tree.resolveInner?.(position, side);
    if (!node) {
      return false;
    }
    for (; node; node = node.parent) {
      if (!PLAIN_YAML_NODES.has(node.name)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The array of completion sources Home Assistant handed `autocompletion`
 * as `override`. Its config facet is not exported, but `autocompletion()`
 * provides it: the facet is read off the editor's state with that.
 */
export function completionSources(
  codemirror: any,
  state: any,
): any[] | undefined {
  try {
    const extensions = [codemirror.autocompletion({})].flat(Infinity);
    for (const extension of extensions) {
      const facet = extension?.facet;
      if (!facet) {
        continue;
      }
      const config = state.facet(facet);
      if (config && "activateOnTyping" in config) {
        return Array.isArray(config.override) ? config.override : undefined;
      }
    }
  } catch {
    // Not the CodeMirror Spook knows: no completions then.
  }
  return undefined;
}

/**
 * Adds the completions and the hover to an editor. Each asks, every time,
 * whether the switch is on and the editor is in YAML mode.
 */
export function installActionHelp(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: ActionHelpOptions,
): void {
  const contextFor = async (
    hass: HomeAssistant,
  ): Promise<ActionHelpContext | undefined> => {
    // Without the translations, the names are the ones `hass.services`
    // has, and the help has no "Required".
    const [translate, loaded] = await Promise.all([
      options.strings().catch(() => () => ""),
      loadServiceStrings(hass).catch((): LocalizeFunc[] => []),
    ]);

    // A newer `hass` holds what just loaded, once Home Assistant hands it
    // out. Until then, the translators the loads returned have it.
    const current = options.hass() ?? hass;
    const localize: LocalizeFunc = (key, values) => {
      for (const translator of [current.localize, ...loaded]) {
        const text = translator(key, values);
        if (text) {
          return text;
        }
      }
      return "";
    };

    return options.on()
      ? {
          hass: { services: current.services, localize },
          translate,
          stringKey: options.stringKey,
          source: options.source,
        }
      : undefined;
  };

  const ready = (): HomeAssistant | undefined => {
    const hass = options.hass();
    return options.on() && editor.mode === "yaml" && hass?.services
      ? hass
      : undefined;
  };

  const complete = async (completion: any) => {
    try {
      const hass = ready();
      if (
        !hass ||
        !inPlainYaml(codemirror, completion.state, completion.pos, -1)
      ) {
        return null;
      }

      const place = placeAt(completion.state.doc.toString(), completion.pos);
      if (!place || (!place.typed && !completion.explicit)) {
        return null;
      }

      const context = await contextFor(hass);
      return (context && completionsAt(place, context)) ?? null;
    } catch {
      return null;
    }
  };

  const hover = async (hoverView: any, position: number, side: -1 | 1) => {
    try {
      const hass = ready();
      if (!hass || !inPlainYaml(codemirror, hoverView.state, position, side)) {
        return null;
      }

      const text = hoverView.state.doc.toString();
      // Cheap first: most of the text is no action and no field.
      const plainContext = {
        hass,
        translate: () => "",
        stringKey: options.stringKey,
        source: options.source,
      };
      if (!hoverAt(text, position, plainContext)) {
        return null;
      }

      const context = await contextFor(hass);
      const found = context && hoverAt(text, position, context);
      return found
        ? {
            pos: found.from,
            end: found.to,
            above: true,
            create: () => ({ dom: helpCard(context, found.help) }),
          }
        : null;
    } catch {
      return null;
    }
  };

  // Once a view: the array is the editor's own, and so is the view.
  completionSources(codemirror, view.state)?.push(complete);

  // `StateEffect` is not exported: the class of the effect `scrollIntoView`
  // makes, like the linter does.
  const StateEffect = view.constructor?.scrollIntoView?.(0)?.constructor;
  if (
    typeof codemirror.hoverTooltip === "function" &&
    typeof StateEffect?.appendConfig?.of === "function"
  ) {
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        codemirror.hoverTooltip(hover, { hoverTime: HOVER_DELAY_IN_MS }),
      ),
    });
  }
}
