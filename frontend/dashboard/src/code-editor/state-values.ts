/**
 * The values a state or an attribute can have, where a template compares
 * one: `is_state('light.kitchen', '‸')`, `is_state_attr('climate.x',
 * 'hvac_mode', '‸')`, `states('sensor.x') == '‸'` and the like.
 *
 * Only what that entity can have. A wrong value is worse than none, so when
 * in doubt, nothing. In order of trust: what the entity has now, the list of
 * options it carries itself (like `hvac_modes`, `options` or `effect_list`),
 * the states Home Assistant's frontend knows for its domain (its own state
 * picker offers the same, from `src/common/entity/get_states.ts`), and
 * `unavailable` and `unknown`. Each labeled the way Home Assistant shows it,
 * from its translations of the `entity_component` and `entity` categories.
 *
 * Where a template sits, and how YAML quotes it, is what `states-hints.ts`
 * knows. The source goes into Home Assistant's completion sources the way
 * the ones of `action-help.ts` do.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import { completionSources, ownValue } from "./action-help";
import {
  JINJA_BLOCK,
  ownDefinition,
  ownYamlVariable,
  type Quote,
  RAW_BLOCK,
  yamlQuoteAt,
} from "./states-hints";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

// What a state is when the entity is not there, or does not know.
const UNAVAILABLE_STATES = ["unavailable", "unknown"];

// The states of a domain, whatever the entity: Home Assistant's frontend,
// `FIXED_DOMAIN_STATES` of `get_states.ts`.
const DOMAIN_STATES: Record<string, string[]> = {
  alarm_control_panel: [
    "armed_away",
    "armed_custom_bypass",
    "armed_home",
    "armed_night",
    "armed_vacation",
    "arming",
    "disarmed",
    "disarming",
    "pending",
    "triggered",
  ],
  alert: ["on", "off", "idle"],
  assist_satellite: ["idle", "listening", "responding", "processing"],
  automation: ["on", "off"],
  binary_sensor: ["on", "off"],
  calendar: ["on", "off"],
  camera: ["idle", "recording", "streaming"],
  cover: ["closed", "closing", "open", "opening"],
  device_tracker: ["home", "not_home"],
  fan: ["on", "off"],
  humidifier: ["on", "off"],
  input_boolean: ["on", "off"],
  lawn_mower: ["error", "paused", "mowing", "returning", "docked", "idle"],
  light: ["on", "off"],
  lock: [
    "jammed",
    "locked",
    "locking",
    "unlocked",
    "unlocking",
    "opening",
    "open",
  ],
  media_player: [
    "off",
    "on",
    "idle",
    "playing",
    "paused",
    "standby",
    "buffering",
  ],
  person: ["home", "not_home"],
  plant: ["ok", "problem"],
  remote: ["on", "off"],
  schedule: ["on", "off"],
  script: ["on", "off"],
  siren: ["on", "off"],
  sun: ["above_horizon", "below_horizon"],
  switch: ["on", "off"],
  timer: ["active", "idle", "paused"],
  update: ["on", "off"],
  vacuum: ["cleaning", "docked", "error", "idle", "paused", "returning"],
  valve: ["closed", "closing", "open", "opening"],
  weather: [
    "clear-night",
    "cloudy",
    "exceptional",
    "fog",
    "hail",
    "lightning-rainy",
    "lightning",
    "partlycloudy",
    "pouring",
    "rainy",
    "snowy-rainy",
    "snowy",
    "sunny",
    "windy-variant",
    "windy",
  ],
};

// States only an entity that supports a feature gets into, by the bit of
// `supported_features` for it. Home Assistant's frontend offers them all.
// An alarm that cannot be armed for the night is never `armed_night`.
const FEATURE_STATES: Record<string, Record<string, number>> = {
  alarm_control_panel: {
    armed_home: 1,
    armed_away: 2,
    armed_night: 4,
    armed_custom_bypass: 16,
    armed_vacation: 32,
  },
  lock: { open: 1, opening: 1 },
};

// The values of attributes that change while the entity runs, from
// `FIXED_DOMAIN_ATTRIBUTE_STATES` of `get_states.ts`. Left out are the
// ones fixed for an entity, like `device_class`: what it has now is all
// it ever has.
const DOMAIN_ATTRIBUTE_STATES: Record<string, Record<string, string[]>> = {
  climate: {
    hvac_action: [
      "off",
      "idle",
      "preheating",
      "defrosting",
      "heating",
      "cooling",
      "drying",
      "fan",
    ],
  },
  fan: { direction: ["forward", "reverse"] },
  humidifier: { action: ["off", "idle", "humidifying", "drying"] },
  media_player: {
    media_content_type: [
      "album",
      "app",
      "artist",
      "channel",
      "channels",
      "composer",
      "contributing_artist",
      "episode",
      "game",
      "genre",
      "image",
      "movie",
      "music",
      "playlist",
      "podcast",
      "season",
      "track",
      "tvshow",
      "url",
      "video",
    ],
    repeat: ["off", "one", "all"],
  },
  water_heater: { away_mode: ["on", "off"] },
};

// Which attribute of the entity lists the options of its state (`_`) or of
// another attribute: `DOMAIN_OPTIONS_ATTRIBUTES` of `get_states.ts`. The
// names differ per domain.
const OPTIONS_ATTRIBUTES: Record<string, Record<string, string>> = {
  climate: {
    _: "hvac_modes",
    fan_mode: "fan_modes",
    preset_mode: "preset_modes",
    swing_mode: "swing_modes",
    swing_horizontal_mode: "swing_horizontal_modes",
  },
  cover: { speed: "supported_speeds" },
  event: { event_type: "event_types" },
  fan: { preset_mode: "preset_modes" },
  humidifier: { mode: "available_modes" },
  input_select: { _: "options" },
  select: { _: "options" },
  light: { effect: "effect_list", color_mode: "supported_color_modes" },
  media_player: { sound_mode: "sound_mode_list", source: "source_list" },
  remote: { current_activity: "activity_list" },
  sensor: { _: "options" },
  vacuum: { fan_speed: "fan_speed_list" },
  water_heater: { _: "operation_list", operation_mode: "operation_list" },
};

// A number or a moment: a measurement, not a value anybody compares as
// text. Its state now is no suggestion.
const MEASUREMENT = /^-?\d+(?:\.\d+)?$|^\d{4}-\d{2}-\d{2}/;

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

// A template that makes its own one of these compares something else.
const HELPERS = "states|state_attr|is_state|is_state_attr";
const OWN_HELPERS = ownDefinition(HELPERS);
const OWN_HELPERS_YAML = ownYamlVariable(HELPERS);

// What can come right before the left side of a comparison, so the
// comparison is all of it: `'a' ~ states('x') == 'b'` compares the joined
// text, not the state.
const BEFORE_COMPARED = new Set(["{{", "{%", "(", "[", ",", "="]);
const NAMES_BEFORE_COMPARED = new Set([
  "if",
  "elif",
  "else",
  "and",
  "or",
  "not",
]);
const ATTRIBUTE = /^\w+$/;

/** The entity, and its attribute, whose value goes at a place. */
export interface ValueSlot {
  entityId: string;
  attribute?: string;
}

/** A place in a template where a value goes, and how to write one there. */
export interface ValuePlace extends ValueSlot {
  /** Where the value starts: right after its opening quote. */
  from: number;
  /** The quote to write after the value, empty when it is there already. */
  close: string;
  /** In YAML, outside a quoted string: plain or a block of text. */
  plainYaml: boolean;
}

/** One value, and how Home Assistant shows it. */
export interface StateValue {
  value: string;
  label?: string;
  boost?: number;
}

/** What a completion looks like to CodeMirror. */
export interface ValueCompletion {
  label: string;
  displayLabel?: string;
  detail?: string;
  apply: string;
  boost?: number;
  section: string;
}

export interface ValueCompletions {
  from: number;
  options: ValueCompletion[];
  validFor: RegExp;
}

export interface StateValuesContext {
  hass: Pick<HomeAssistant, "states" | "entities" | "localize">;
  /** The ghost, under everything Spook says. */
  source: string;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

export interface StateValuesOptions {
  /** Whether the user has Spook in the code editor. */
  on: () => boolean;
  hass: () => HomeAssistant | undefined;
  source: string;
}

// A character of Jinja, and where it sits in the text. Inside a quoted YAML
// string, one character of Jinja can take two of the text: `''` or `\"`.
export interface Character {
  character: string;
  from: number;
  to: number;
}

// Where a token sits in the text, from its first character to past its
// last: what is under the mouse.
interface Placed {
  from: number;
  to: number;
}

export type Token =
  | ({ kind: "name" | "symbol"; value: string } & Placed)
  | ({
      kind: "string";
      value: string;
      closed: boolean;
      opening: Character;
      /** The quote that closes it, when it is closed. */
      closing?: Character;
    } & Placed);

const SYMBOLS = new Set(["==", "!=", "<=", ">=", "{{", "}}", "{%", "%}"]);

/**
 * The characters of a piece of Jinja as Jinja reads them, with YAML's
 * escapes undone. Undefined where the YAML string ends, or holds an escape
 * that is not a quote: then this is not one template any more.
 */
export function jinjaCharacters(
  piece: string,
  offset: number,
  yamlQuote: Quote | undefined,
): Character[] | undefined {
  const characters: Character[] = [];

  for (let at = 0; at < piece.length; at++) {
    const from = offset + at;
    let character = piece[at];

    if (yamlQuote === "'" && character === "'") {
      if (piece[at + 1] !== "'") {
        return undefined;
      }
      at++;
    } else if (yamlQuote === '"' && character === '"') {
      return undefined;
    } else if (yamlQuote === '"' && character === "\\") {
      character = piece[at + 1];
      if (character !== '"' && character !== "\\") {
        return undefined;
      }
      at++;
    }

    characters.push({ character, from, to: offset + at + 1 });
  }

  return characters;
}

/** The tokens of a piece of Jinja: names, strings and symbols. */
export function tokenize(characters: Character[]): Token[] {
  const tokens: Token[] = [];
  // Where the token ends that ends before character `at`.
  const endBefore = (at: number) =>
    characters[Math.min(at, characters.length) - 1].to;

  for (let at = 0; at < characters.length;) {
    const { character } = characters[at];

    if (/\s/.test(character)) {
      at++;
      continue;
    }

    if (character === "'" || character === '"') {
      const opening = characters[at];
      let value = "";
      let closing: Character | undefined;
      for (at++; at < characters.length; at++) {
        const inner = characters[at].character;
        if (inner === character) {
          closing = characters[at];
          at++;
          break;
        }
        // An escape is kept as it is: no entity ID or value has one.
        if (inner === "\\") {
          value += inner;
          at++;
        }
        value += characters[at]?.character ?? "";
      }
      tokens.push({
        kind: "string",
        value,
        closed: closing !== undefined,
        opening,
        closing,
        from: opening.from,
        to: endBefore(at),
      });
      continue;
    }

    if (/[A-Za-z_]/.test(character)) {
      const from = characters[at].from;
      let value = "";
      for (
        ;
        at < characters.length && /\w/.test(characters[at].character);
        at++
      ) {
        value += characters[at].character;
      }
      tokens.push({ kind: "name", value, from, to: endBefore(at) });
      continue;
    }

    const pair = character + (characters[at + 1]?.character ?? "");
    const symbol = SYMBOLS.has(pair) ? pair : character;
    tokens.push({
      kind: "symbol",
      value: symbol,
      from: characters[at].from,
      to: endBefore(at + symbol.length),
    });
    at += symbol.length;

    // The whitespace control of an opening, like `{{-`, is part of it.
    if (
      (symbol === "{{" || symbol === "{%") &&
      /[-+]/.test(characters[at]?.character ?? "")
    ) {
      at++;
    }
  }

  return tokens;
}

export const isSymbol = (token: Token | undefined, value: string) =>
  token?.kind === "symbol" && token.value === value;

export const isName = (token: Token | undefined, value?: string) =>
  token?.kind === "name" && (value === undefined || token.value === value);

const closedString = (token: Token | undefined) =>
  token?.kind === "string" && token.closed ? token.value : undefined;

/**
 * The name of a function called at `open`, its `(`. Not a method, like
 * `foo.is_state(`: that is somebody else's.
 */
function calledName(tokens: Token[], open: number): string | undefined {
  const name = tokens[open - 1];
  return name?.kind === "name" && !isSymbol(tokens[open - 2], ".")
    ? name.value
    : undefined;
}

/**
 * The arguments between `from` and `to`, each as the text of the one string
 * it is. Undefined when one is anything else, like a variable.
 */
function stringArguments(
  tokens: Token[],
  from: number,
  to: number,
): string[] | undefined {
  const values: string[] = [];
  for (let at = from; at < to; at += 2) {
    const value = closedString(tokens[at]);
    const next = tokens[at + 1];
    if (value === undefined || (at + 1 < to && !isSymbol(next, ","))) {
      return undefined;
    }
    values.push(value);
  }
  return values;
}

/**
 * What `states('x')` or `state_attr('x', 'y')` closing at `close` reads,
 * and where its name starts.
 */
function calledSlot(
  tokens: Token[],
  close: number,
): { slot: ValueSlot; start: number } | undefined {
  let open = close - 1;
  while (open >= 0 && !isSymbol(tokens[open], "(")) {
    open--;
  }

  const name = calledName(tokens, open);
  const values = stringArguments(tokens, open + 1, close);
  if (name === "states" && values?.length === 1) {
    return { slot: { entityId: values[0] }, start: open - 1 };
  }
  if (name === "state_attr" && values?.length === 2) {
    return {
      slot: { entityId: values[0], attribute: values[1] },
      start: open - 1,
    };
  }
  return undefined;
}

/**
 * What the left side of a comparison ending at `end` reads: `states('x')`,
 * `state_attr('x', 'y')`, `states.light.x.state` or
 * `states.light.x.attributes.y`. Nothing else, a filter after it neither:
 * `| lower` changes the value.
 */
function comparedSlot(tokens: Token[], end: number): ValueSlot | undefined {
  const found = leftSide(tokens, end);
  if (!found) {
    return undefined;
  }

  const before = tokens[found.start - 1];
  const alone =
    before === undefined ||
    (before.kind === "symbol" && BEFORE_COMPARED.has(before.value)) ||
    (before.kind === "name" && NAMES_BEFORE_COMPARED.has(before.value));
  return alone ? found.slot : undefined;
}

/** The left side of a comparison ending at `end`, and where it starts. */
function leftSide(
  tokens: Token[],
  end: number,
): { slot: ValueSlot; start: number } | undefined {
  if (isSymbol(tokens[end - 1], ")")) {
    return calledSlot(tokens, end - 1);
  }

  const names: string[] = [];
  let at = end - 1;
  while (isName(tokens[at])) {
    names.unshift(tokens[at].value);
    if (!isSymbol(tokens[at - 1], ".")) {
      break;
    }
    at -= 2;
  }
  // Something before `states.`, like `trigger.` or `(x).`: not the states.
  if (!isName(tokens[at]) || names[0] !== "states") {
    return undefined;
  }

  const [, domain, objectId, field, attribute] = names;
  if (names.length === 4 && field === "state") {
    return { slot: { entityId: `${domain}.${objectId}` }, start: at };
  }
  if (names.length === 5 && field === "attributes") {
    return {
      slot: { entityId: `${domain}.${objectId}`, attribute },
      start: at,
    };
  }
  return undefined;
}

/**
 * The value of `is_state` or `is_state_attr`, when the string typed is the
 * argument after the comma at `comma`. `is_state` takes a list of values
 * too; `is_state_attr` does not.
 */
function argumentSlot(
  tokens: Token[],
  comma: number,
  list: boolean,
): ValueSlot | undefined {
  let open = comma - 1;
  for (let depth = 0; open >= 0; open--) {
    const token = tokens[open];
    if (isSymbol(token, ")") || isSymbol(token, "]")) {
      depth++;
    } else if (isSymbol(token, "(") || isSymbol(token, "[")) {
      if (depth === 0) {
        break;
      }
      depth--;
    }
  }
  if (!isSymbol(tokens[open], "(")) {
    return undefined;
  }

  const name = calledName(tokens, open);
  const values = stringArguments(tokens, open + 1, comma);
  if (name === "is_state" && values?.length === 1) {
    return { entityId: values[0] };
  }
  if (name === "is_state_attr" && !list && values?.length === 2) {
    return { entityId: values[0], attribute: values[1] };
  }
  return undefined;
}

/**
 * Whose value the string typed last is, from the tokens before it. In a
 * list after `in`, or the one `is_state` takes, the values before it are
 * skipped first.
 */
function slotOf(tokens: Token[]): ValueSlot | undefined {
  let end = tokens.length;
  let list = false;

  let at = end;
  while (isSymbol(tokens[at - 1], ",") && closedString(tokens[at - 2])) {
    at -= 2;
  }
  if (
    isSymbol(tokens[at - 1], "[") ||
    (isSymbol(tokens[at - 1], "(") && isName(tokens[at - 2], "in"))
  ) {
    list = true;
    end = at - 1;
  }

  const before = tokens[end - 1];
  if (
    list
      ? isName(before, "in")
      : isSymbol(before, "==") || isSymbol(before, "!=")
  ) {
    const left = isName(tokens[end - 2], "not") ? end - 2 : end - 1;
    return comparedSlot(tokens, left);
  }
  if (isSymbol(before, ",")) {
    return argumentSlot(tokens, end - 1, list);
  }
  return undefined;
}

/**
 * The place a value goes, when the cursor sits in the string where a state
 * or an attribute value of an entity goes. `yaml` when the text is YAML
 * with templates in it, rather than one template.
 */
export function valuePlaceAt(
  text: string,
  position: number,
  yaml: boolean,
): ValuePlace | undefined {
  if (OWN_HELPERS.test(text) || (yaml && OWN_HELPERS_YAML.test(text))) {
    return undefined;
  }

  // Comments and the text of `{% raw %}` are blanked, keeping every
  // position: a template in there is no template.
  const code = text.replace(RAW_BLOCK, (raw) => " ".repeat(raw.length));

  for (const block of code.matchAll(JINJA_BLOCK)) {
    const start = block.index ?? 0;
    const closed = /(?:\}\}|%\})$/.test(block[0]);
    const end = start + block[0].length - (closed ? 2 : 0);
    if (position > start + 1 && position <= end) {
      return placeInBlock(text, code, start, position, yaml);
    }
  }
  return undefined;
}

/**
 * Whether a template starting at `start` sits in a YAML comment: outside a
 * quoted string, a `#` on the line before it makes it one.
 */
export function inYamlComment(
  text: string,
  start: number,
  yamlQuote: Quote | undefined,
): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return !yamlQuote && /(?:^|\s)#/.test(text.slice(lineStart, start));
}

function placeInBlock(
  text: string,
  code: string,
  start: number,
  position: number,
  yaml: boolean,
): ValuePlace | undefined {
  const yamlQuote = yaml ? yamlQuoteAt(text, start) : undefined;
  if (yaml && inYamlComment(text, start, yamlQuote)) {
    return undefined;
  }

  const characters = jinjaCharacters(
    code.slice(start, position),
    start,
    yamlQuote,
  );
  if (!characters) {
    return undefined;
  }

  const tokens = tokenize(characters);
  const typed = tokens[tokens.length - 1];
  if (typed?.kind !== "string" || typed.closed || /['"\\]/.test(typed.value)) {
    return undefined;
  }

  const slot = slotOf(tokens.slice(0, -1));
  if (
    !slot ||
    !ENTITY_ID.test(slot.entityId) ||
    (slot.attribute !== undefined && !ATTRIBUTE.test(slot.attribute))
  ) {
    return undefined;
  }

  // The quote as the text writes it: `''` in a single quoted YAML string,
  // `\"` in a double quoted one. Closed where it is not closed yet. In the
  // middle of a value, like `'clear‸-night'`, the rest of it would stay
  // behind: nothing then. Only the end of the value, or what Jinja has
  // after an argument, may follow.
  const quote = text.slice(typed.opening.from, typed.opening.to);
  const after = text.slice(position);
  if (!after.startsWith(quote) && /^[^\s)\],}%]/.test(after)) {
    return undefined;
  }

  // A quote further on the line may close this string there: the cursor
  // could be inside the value, like `'Qui‸ mode'` or `'Qui‸ }} mode'`. A
  // string may hold `}}`, so where the template ends tells nothing.
  const rest = after.split("\n", 1)[0];
  if (!after.startsWith(quote) && rest.includes(quote)) {
    return undefined;
  }

  return {
    ...slot,
    from: typed.opening.to,
    close: after.startsWith(quote) ? "" : quote,
    plainYaml: yaml && !yamlQuote,
  };
}

/** Whether a number of `supported_features` has a bit. */
function supports(
  entity: { attributes: Record<string, unknown> },
  bit: number,
) {
  const features = entity.attributes.supported_features;
  return typeof features === "number" && (features & bit) !== 0;
}

/** The text values of a list attribute, if the entity has it. */
function listed(attributes: Record<string, unknown>, name: string | undefined) {
  const list = name === undefined ? undefined : ownValue(attributes, name);
  return Array.isArray(list)
    ? list.filter((item): item is string => typeof item === "string")
    : [];
}

/** The values of the state of an entity, and of the zones it can be in. */
function stateValues(
  hass: StateValuesContext["hass"],
  entity: {
    entity_id: string;
    state: string;
    attributes: Record<string, unknown>;
  },
  domain: string,
): string[] {
  const { attributes } = entity;
  const values: string[] = [];

  const features = ownValue(FEATURE_STATES, domain) ?? {};
  values.push(
    ...(ownValue(DOMAIN_STATES, domain) ?? []).filter(
      (state) => !(state in features) || supports(entity, features[state]),
    ),
  );

  // Sensors list their options only with the device class `enum`.
  if (domain !== "sensor" || attributes.device_class === "enum") {
    values.push(...listed(attributes, ownValue(OPTIONS_ATTRIBUTES, domain)?._));
  }

  // Away from home, the state is the name of the zone. Not of a passive
  // zone, and not for a tracker that only knows home or away. A zone
  // without a name would be a guess.
  const sourceType = attributes.source_type;
  if (
    domain === "person" ||
    (domain === "device_tracker" &&
      (sourceType === undefined || sourceType === "gps"))
  ) {
    for (const [entityId, zone] of Object.entries(hass.states)) {
      const name = zone.attributes.friendly_name;
      if (
        entityId.startsWith("zone.") &&
        entityId !== "zone.home" &&
        zone.attributes.passive !== true &&
        typeof name === "string"
      ) {
        values.push(name);
      }
    }
  }

  return values;
}

/** The values of an attribute of an entity, if it has that attribute. */
function attributeValues(
  entity: { attributes: Record<string, unknown> },
  domain: string,
  attribute: string,
): string[] {
  const { attributes } = entity;
  // `_` stands for the state in the table of options, it is no attribute.
  const optionsAttribute =
    attribute === "_"
      ? undefined
      : ownValue(OPTIONS_ATTRIBUTES, domain)?.[attribute];
  const options = listed(attributes, optionsAttribute);
  const has = Object.prototype.hasOwnProperty.call(attributes, attribute);

  // An attribute the entity does not have, or lists no options of, has no
  // values to offer: it may not support it at all.
  if (!has && !options.length) {
    return [];
  }

  const values = [...options];
  if (has) {
    values.push(
      ...(ownValue(DOMAIN_ATTRIBUTE_STATES, domain)?.[attribute] ?? []),
    );
  }
  return values;
}

/** How Home Assistant shows a value of an entity, if it translates it. */
function valueLabel(
  hass: StateValuesContext["hass"],
  entityId: string,
  deviceClass: unknown,
  value: string,
  attribute: string | undefined,
): string | undefined {
  if (attribute === undefined && UNAVAILABLE_STATES.includes(value)) {
    return hass.localize(`state.default.${value}`) || undefined;
  }

  // The order Home Assistant shows a state in: the integration's own
  // translation of the entity, then its device class, then its domain.
  const domain = entityId.split(".", 1)[0];
  const registry = ownValue(hass.entities, entityId);
  const tail =
    attribute === undefined
      ? `state.${value}`
      : `state_attributes.${attribute}.state.${value}`;
  const keys = [
    registry?.platform && registry.translation_key
      ? `component.${registry.platform}.entity.${domain}.${registry.translation_key}.${tail}`
      : undefined,
    typeof deviceClass === "string"
      ? `component.${domain}.entity_component.${deviceClass}.${tail}`
      : undefined,
    `component.${domain}.entity_component._.${tail}`,
  ];

  for (const key of keys) {
    const label = key && hass.localize(key);
    if (label) {
      return label;
    }
  }
  return undefined;
}

/**
 * The values a state or an attribute of an entity can have, labeled. None
 * for an entity Home Assistant does not have, or an attribute it does not
 * carry.
 */
export function entityValues(
  hass: StateValuesContext["hass"],
  slot: ValueSlot,
): StateValue[] {
  const entity = ownValue(hass.states, slot.entityId);
  if (!entity) {
    return [];
  }

  const domain = slot.entityId.split(".", 1)[0];
  const values =
    slot.attribute === undefined
      ? stateValues(hass, entity, domain)
      : attributeValues(entity, domain, slot.attribute);

  // What it has now comes first, but is no suggestion when it is a
  // measurement. Listed as an option too, it stays: a select can have `1`.
  const now =
    slot.attribute === undefined
      ? entity.state
      : ownValue(entity.attributes, slot.attribute);
  const current =
    typeof now === "string" && !MEASUREMENT.test(now) ? [now] : [];
  const unique = new Set([...current, ...values].filter(Boolean));
  if (slot.attribute === undefined) {
    UNAVAILABLE_STATES.forEach((state) => unique.delete(state));
  }

  const found: StateValue[] = [...unique].map((value) => ({
    value,
    label: valueLabel(
      hass,
      slot.entityId,
      entity.attributes.device_class,
      value,
      slot.attribute,
    ),
  }));

  // Any entity can be these, and they sink below the rest.
  if (slot.attribute === undefined) {
    for (const value of UNAVAILABLE_STATES) {
      found.push({
        value,
        label: valueLabel(hass, slot.entityId, undefined, value, undefined),
        boost: -1,
      });
    }
  }
  return found;
}

/**
 * Whether a value can be written at a place as it is. A quote or a
 * backslash would need an escape, a line break folds, and Jinja's own
 * brackets end the template for whoever reads it next. Outside a quoted
 * YAML string, `: ` and ` #` would end the value.
 */
function fits(value: string, place: ValuePlace): boolean {
  return (
    // eslint-disable-next-line no-control-regex -- exactly those are looked for.
    !/['"\\\u0000-\u001f\u007f]/.test(value) &&
    !/\{[{%#]|[}%#]\}/.test(value) &&
    !(place.plainYaml && /: |:$| #/.test(value))
  );
}

/** What to offer at a place: the values that fit there. */
export function valueCompletions(
  place: ValuePlace,
  context: StateValuesContext,
): ValueCompletions | undefined {
  const options = entityValues(context.hass, place)
    .filter(({ value }) => fits(value, place))
    .map(({ value, label, boost }): ValueCompletion => {
      const named = label && label !== value ? label : undefined;
      return {
        // Found by the value and by its name, shown by its name.
        label: named ? `${value} ${named}` : value,
        displayLabel: named,
        detail: named ? value : undefined,
        apply: `${value}${place.close}`,
        boost,
        section: context.source,
      };
    });

  return options.length
    ? { from: place.from, options, validFor: /^[^'"\\]*$/ }
    : undefined;
}

// Home Assistant's translations of states, loaded once a page. A failed
// load is tried again.
let stateStrings: Promise<LocalizeFunc[]> | undefined;

function loadStateStrings(hass: HomeAssistant): Promise<LocalizeFunc[]> {
  stateStrings ??= Promise.all([
    hass.loadBackendTranslation("entity_component"),
    hass.loadBackendTranslation("entity"),
  ]).catch((error: unknown) => {
    stateStrings = undefined;
    throw error;
  });
  return stateStrings;
}

/**
 * Adds the completions to an editor. Each asks, every time, whether the
 * switch is on and the editor holds YAML or a template.
 */
export function installStateValues(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: StateValuesOptions,
): void {
  const complete = async (completion: any) => {
    try {
      const hass = options.hass();
      const yaml = editor.mode === "yaml";
      if (
        !options.on() ||
        !hass?.states ||
        (!yaml && editor.mode !== "jinja2")
      ) {
        return null;
      }

      const place = valuePlaceAt(
        completion.state.doc.toString(),
        completion.pos,
        yaml,
      );
      if (!place) {
        return null;
      }

      // Without the translations, the values are shown as they are.
      const loaded = await loadStateStrings(hass).catch(
        (): LocalizeFunc[] => [],
      );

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

      if (!options.on()) {
        return null;
      }
      return (
        valueCompletions(place, {
          hass: {
            states: current.states,
            entities: current.entities,
            localize,
          },
          source: options.source,
        }) ?? null
      );
    } catch {
      return null;
    }
  };

  // Once a view: the array is the editor's own.
  completionSources(codemirror, view.state)?.push(complete);
}
