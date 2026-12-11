/**
 * Live triggers and conditions in the YAML mode of the automation editor:
 * the lines of a trigger flash when it fires, and a condition gets a check
 * or a cross in the gutter, on its first line, for whether it passes right
 * now.
 *
 * What Home Assistant's own automation editor does for its rows, and no
 * more. Each trigger row validates its trigger (`validate_config`), and
 * subscribes to it (`subscribe_trigger`) only when valid, whatever its type
 * (`ha-automation-trigger-row.ts`). Each condition row subscribes to its
 * condition (`subscribe_condition`), but for `condition: trigger`, which
 * only an automation that runs can answer
 * (`ha-automation-condition-row.ts`). A condition written as a template
 * alone is a template condition to it (`ha-automation-condition.ts`). Spook
 * sends the same commands, for the same conditions. And for the same
 * triggers, but for the few where attaching a draft changes what the saved
 * automation or the house does, even inside a merged list: a webhook, a
 * sentence, the turning on of a TV. See `changesTheHouse`.
 *
 * Read from the draft as Home Assistant parsed it, never from Spook's own
 * reading of the text: the `config` of the automation editor, which it sets
 * from every text of its YAML editor that parses. While the text does not
 * parse, there is nothing: every subscription stops. An automation from a
 * blueprint (`use_blueprint`) has its triggers and conditions in the
 * blueprint: nothing then either.
 *
 * Which lines a trigger or a condition is, Spook reads from the text: the
 * items of the list under `triggers:` (or `trigger:`), and of the one under
 * `conditions:` (or `condition:`). Only when that is certain: as many items
 * as the parsed draft has, in block style, under one key at the top. Any
 * doubt, and that list gets nothing at all. A flash on the wrong lines is
 * worse than none.
 *
 * Only for administrators, like the editor itself: core takes
 * `subscribe_trigger` from nobody else. The first `MAX_LIVE` of each list.
 * A subscription that fails, or a condition core cannot check, shows
 * nothing: saying what is wrong with them is the job of validation.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  type DecorationTheme,
  type GutterKit,
  installDecorationLayer,
  installLintColumnMarks,
} from "./decorations";
import { readLines } from "./yaml-place";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

// A moment after typing stops, the draft is subscribed to anew. Home
// Assistant waits on its rows too: the triggers that did not change keep
// their subscription.
const RESUBSCRIBE_DELAY_IN_MS = 1000;

// How long the lines of a trigger that fired light up, fading out.
const FLASH_IN_MS = 1500;

// Subscriptions a list at most: a huge automation stays cheap for core.
// For the triggers, what core attaches counts: every trigger of a merged
// list (`- triggers: [...]`) on its own.
export const MAX_LIVE = 20;

// The values one trigger or condition holds at most, counted as written
// out. An alias repeats what it points to wherever it is used: a few lines
// of YAML can hold millions of values (or itself, without end). Such a
// list is not sure, and gets nothing.
const MAX_VALUES = 2000;
// And the characters of its keys and strings, written out: one long string
// an alias repeats is as much.
const MAX_TEXT = 100_000;

// What Spook says of a condition when Home Assistant's strings do not
// come: a mark with no name is no mark for a screen reader.
const FALLBACK_LABELS = {
  passes: "Passes right now",
  fails: "Does not pass right now",
};

const TRIGGER_KEYS = ["triggers", "trigger"] as const;
const CONDITION_KEYS = ["conditions", "condition"] as const;

// Two classes that look the same, with an animation each: a trigger that
// fires again while it still fades gets the other one, and starts over.
const FLASH_CLASSES = ["spook-live-trigger-a", "spook-live-trigger-b"];
const CONDITION_CLASS = "spook-live-condition";
const GUTTER_CLASS = "cm-gutter-spook-live";

// The icons of Home Assistant's own live test (`mdiCheckCircle` and
// `mdiCloseCircle`, in `ha-automation-row-live-test.ts`).
const PASS_PATH =
  "M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M10 17L5 12L6.41 10.59L10 14.17L17.59 6.58L19 8L10 17Z";
const FAIL_PATH =
  "M12,2C17.53,2 22,6.47 22,12C22,17.53 17.53,22 12,22C6.47,22 2,17.53 2,12C2,6.47 6.47,2 12,2M15.59,7L12,10.59L8.41,7L7,8.41L10.59,12L7,15.59L8.41,17L12,13.41L15.59,17L17,15.59L13.41,12L17,8.41L15.59,7Z";

const flash = (color: string) => ({
  from: { backgroundColor: color },
  to: { backgroundColor: "transparent" },
});

// The primary colour of the theme, faint, so the text stays readable in
// light and dark. The colours of a condition are the ones of Home
// Assistant's live test: green when it passes, orange when it does not.
const PRIMARY = "rgba(var(--rgb-primary-color, 3, 169, 244), 0.3)";
const THEME: DecorationTheme = {
  "@keyframes spook-live-trigger-a": flash(PRIMARY),
  "@keyframes spook-live-trigger-b": flash(PRIMARY),
  [`.${FLASH_CLASSES[0]}`]: {
    animation: `spook-live-trigger-a ${FLASH_IN_MS}ms ease-out forwards`,
  },
  [`.${FLASH_CLASSES[1]}`]: {
    animation: `spook-live-trigger-b ${FLASH_IN_MS}ms ease-out forwards`,
  },
  // Without motion: the lines light up as long as the flash lasts.
  "@media (prefers-reduced-motion: reduce)": {
    [`.${FLASH_CLASSES[0]}, .${FLASH_CLASSES[1]}`]: {
      animation: "none",
      backgroundColor: PRIMARY,
    },
  },
};

// A mark where the lint column draws its own: the lint column is 1.4em
// wide, its marker 1em, with 0.2em on either side (`lintGutterTheme` in
// `@codemirror/lint`). Spook's column has no width, right after it.
const GUTTER_THEME: DecorationTheme = {
  [`.${CONDITION_CLASS}`]: {
    position: "absolute",
    top: "0",
    bottom: "0",
    right: "0.2em",
    width: "1em",
    display: "flex",
    alignItems: "center",
    userSelect: "none",
  },
  [`.${CONDITION_CLASS} svg`]: {
    width: "1em",
    height: "1em",
    fill: "currentColor",
  },
  [`.${CONDITION_CLASS}[data-state="pass"]`]: {
    color: "var(--ha-color-green-60, var(--success-color))",
  },
  [`.${CONDITION_CLASS}[data-state="fail"]`]: {
    color: "var(--ha-color-orange-60, var(--warning-color))",
  },
};

/** Where an item of a list is in the text: its first line to its last. */
export interface ItemPlace {
  from: number;
  to: number;
}

/** What is subscribed to: an item of the draft, and where it is written. */
export interface LiveItem {
  kind: "trigger" | "condition";
  config: unknown;
  place: ItemPlace;
  /** The config as JSON, as it goes over the wire. */
  json: string;
}

export interface LiveTriggersOptions {
  /** Whether the user has Spook, and these marks, in the code editor. */
  on: () => boolean;
  hass: () => HomeAssistant | undefined;
  strings: () => Promise<LocalizeFunc>;
  stringKey: (key: string) => string;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
}

/** What Spook reads of Home Assistant's automation editor. */
interface AutomationEditor extends HTMLElement {
  config?: unknown;
  yamlErrors?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// A line that starts or ends a document: the text is no one automation.
const DOCUMENT_MARKER = /^(?:---|\.\.\.)(?:[ \t]|$)/m;

// A key at the top of an automation, like `triggers` or `max_exceeded`.
const TOP_KEY = /^[a-z_][a-z0-9_]*$/i;

/**
 * Where each item of the list under one of `keys` is, a key at the top of
 * the text. Undefined when the text has none of them, or when it is not
 * certain: the key twice, or two of them, a value on its line (a flow list,
 * an anchor, a tag), anything but items of one block list below it. Or a
 * key at the top Spook cannot read as a name, like an explicit one
 * (`? triggers`) or a merge (`<<: *base`): it can be one of `keys` too.
 */
export function listPlaces(
  text: string,
  keys: readonly string[],
): ItemPlace[] | undefined {
  if (DOCUMENT_MARKER.test(text)) {
    return undefined;
  }

  const lines = readLines(text);
  const unread = lines.some(
    (line) =>
      line?.indent === 0 &&
      line.dash < 0 &&
      (line.key === undefined || !TOP_KEY.test(line.key)),
  );
  if (unread) {
    return undefined;
  }

  const holders = [...lines.keys()].filter((number) => {
    const line = lines[number];
    return (
      line?.indent === 0 &&
      line.dash < 0 &&
      line.key !== undefined &&
      keys.includes(line.key)
    );
  });
  if (holders.length !== 1) {
    return undefined;
  }

  const holder = lines[holders[0]]!;
  if (holder.value || holder.goesOn) {
    return undefined;
  }

  // The items start on one column, the first one says which.
  const rows = text.split("\n");
  const starts: number[] = [];
  let column = -1;
  let end = lines.length;
  for (let number = holders[0] + 1; number < lines.length; number++) {
    const line = lines[number];
    if (!line) {
      // Read as the rest of a value, but written at the very start of its
      // line: no value goes on there. A quote or a flow collection Spook
      // reads as open, where YAML closed it: where the list ends, Spook
      // cannot say.
      if (/^[^\s#]/.test(rows[number] ?? "")) {
        return undefined;
      }
      continue;
    }

    if (column < 0) {
      if (line.dash < 0) {
        return undefined;
      }
      column = line.indent;
    }

    if (line.indent < column || (line.indent === column && line.dash < 0)) {
      // The next key at the top ends the list. Anything else between the
      // top and the items is no YAML Spook can be sure of.
      if (line.indent !== 0) {
        return undefined;
      }
      end = number;
      break;
    }

    if (line.indent === column) {
      starts.push(number);
    }
  }
  if (!starts.length) {
    return undefined;
  }

  const lineStarts: number[] = [];
  let offset = 0;
  for (const row of rows) {
    lineStarts.push(offset);
    offset += row.length + 1;
  }

  return starts.map((first, index) => {
    // Up to the next item, without the blank lines before it, nor the
    // comments on the column of the items: those are about the next one,
    // more often than not. A deeper one can be the text of a block scalar.
    let last = (starts[index + 1] ?? end) - 1;
    while (last > first && endsItem(rows[last], column)) {
      last--;
    }
    return {
      from: lineStarts[first],
      to: lineStarts[last] + rows[last].length,
    };
  });
}

/** A blank line, or a comment no deeper than the items. */
function endsItem(row: string, column: number): boolean {
  const comment = /^( *)#/.exec(row);
  return !row.trim() || (comment !== null && comment[1].length <= column);
}

/**
 * The triggers and conditions of a draft to subscribe to, with their place
 * in the text. Nothing for a list whose items Spook cannot place for
 * certain, and nothing at all for an automation from a blueprint.
 */
export function liveItems(text: string, draft: unknown): LiveItem[] {
  if (!isObject(draft) || "use_blueprint" in draft) {
    return [];
  }

  const items: LiveItem[] = [];
  const lists = [
    { kind: "trigger", keys: TRIGGER_KEYS, configs: draft.triggers },
    { kind: "condition", keys: CONDITION_KEYS, configs: draft.conditions },
  ] as const;
  for (const { kind, keys, configs } of lists) {
    if (!Array.isArray(configs) || !configs.length) {
      continue;
    }
    const places = listPlaces(text, keys);
    if (places?.length !== configs.length) {
      continue;
    }

    const listed: LiveItem[] = [];
    let budget = MAX_LIVE;
    let sure = true;
    for (const [index, item] of configs.entries()) {
      const config = kind === "trigger" ? item : asCondition(item);
      if (!isObject(config)) {
        continue;
      }

      // A merged list without triggers attaches nothing: nothing to send.
      const attached = kind === "trigger" ? attachedTriggers(config) : [config];
      if (!attached.length) {
        continue;
      }
      if (attached.length > budget) {
        break;
      }

      // An item that does not go over the wire, or not in a sane size,
      // makes the list not sure: none of it goes.
      const json = asJson(config);
      if (json === undefined) {
        sure = false;
        break;
      }
      if (attached.some(changesTheHouse)) {
        continue;
      }

      budget -= attached.length;
      listed.push({ kind, config, place: places[index], json });
    }
    if (sure) {
      items.push(...listed);
    }
  }
  return items;
}

/**
 * The triggers core attaches for an item of the list: the item, or each
 * trigger of a merged list, an item with `triggers` and nothing else.
 */
function attachedTriggers(item: Record<string, unknown>): unknown[] {
  const keys = Object.keys(item);
  if (keys.length !== 1 || keys[0] !== "triggers") {
    return [item];
  }
  return Array.isArray(item.triggers) ? item.triggers : [item.triggers];
}

// The triggers that do more than listen when they attach, in core:
// - `webhook`: the webhook is registered once, with the methods and the
//   `local_only` of the first trigger that attaches; every next one only
//   joins it (`webhook/trigger.py`). A draft that attaches first, like
//   while the saved automation is off or reloads, would decide how the
//   saved automation's webhook answers.
// - `conversation`: a sentence trigger is matched before any intent
//   (`conversation/default_agent.py`). A draft one would take a sentence
//   like "turn on the kitchen light" away from Assist, and do nothing.
// - The turning on of a TV: attaching one is what gives the TV its "turn
//   on" (`PluggableAction`), which then runs the draft, and nothing else.
//   Their device triggers are only that one.
const HOUSE_CHANGING_PLATFORMS = new Set([
  "webhook",
  "conversation",
  "lg_netcast.turn_on",
  "samsungtv.turn_on",
  "webostv.turn_on",
]);
const HOUSE_CHANGING_DEVICE_DOMAINS = new Set([
  "lg_netcast",
  "philips_js",
  "samsungtv",
  "webostv",
]);

/**
 * Whether attaching a trigger changes what the saved automation or the
 * house does: never subscribed to, unlike in Home Assistant's editor. A
 * miss is fine, a change is not.
 *
 * A trigger can hold other triggers, like Spook's debounce, sequence and
 * all of under their `options`, and attaching it attaches those. So every
 * object in it counts, at any depth: one that merely looks like such a
 * trigger, deep in event data, costs a live mark, nothing more.
 */
function changesTheHouse(trigger: unknown): boolean {
  // Only after `asJson`, which turned away anything cyclic or huge. A part
  // an alias repeats is still looked at once.
  const seen = new Set<unknown>();
  const pending: unknown[] = [trigger];
  while (pending.length) {
    const part = pending.pop();
    if (!part || typeof part !== "object" || seen.has(part)) {
      continue;
    }
    seen.add(part);

    if (isObject(part) && attachesHouseChanging(part)) {
      return true;
    }
    pending.push(...Object.values(part));
  }
  return false;
}

/** Whether this one trigger, without what it holds, changes the house. */
function attachesHouseChanging(trigger: Record<string, unknown>): boolean {
  const platform = trigger.trigger ?? trigger.platform;
  if (platform === "device") {
    // Its fields directly, or under `options` as core's validator also
    // takes them.
    const options = isObject(trigger.options) ? trigger.options : {};
    return HOUSE_CHANGING_DEVICE_DOMAINS.has(
      (trigger.domain ?? options.domain) as string,
    );
  }
  return HOUSE_CHANGING_PLATFORMS.has(platform as string);
}

/**
 * A config as JSON. Undefined when, written out, it holds more than
 * `MAX_VALUES` values (itself included) or more than `MAX_TEXT` characters
 * of keys and strings: counted before JSON writes it out.
 */
function asJson(config: unknown): string | undefined {
  let values = 1;
  let characters = 0;
  const pending: unknown[] = [config];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") {
      characters += value.length;
    }
    if (characters > MAX_TEXT) {
      return undefined;
    }
    if (typeof value !== "object" || value === null) {
      continue;
    }

    for (const [key, inner] of Object.entries(value)) {
      characters += key.length;
      if (++values > MAX_VALUES || characters > MAX_TEXT) {
        return undefined;
      }
      pending.push(inner);
    }
  }

  try {
    return JSON.stringify(config);
  } catch {
    return undefined;
  }
}

/**
 * A condition the way Home Assistant's editor subscribes to it: a template
 * alone is a template condition. `condition: trigger` it never subscribes
 * to: only an automation that runs knows what triggered it.
 */
function asCondition(condition: unknown): unknown {
  if (typeof condition === "string") {
    return { condition: "template", value_template: condition };
  }
  return isObject(condition) && condition.condition !== "trigger"
    ? condition
    : undefined;
}

/**
 * The draft of the automation editor this editor is the YAML mode of, as
 * Home Assistant parsed it. Undefined for any other editor, and while the
 * text does not parse.
 */
export function automationDraft(editor: HTMLElement): unknown {
  const yamlEditor = hostOf(editor);
  if (yamlEditor?.localName !== "ha-yaml-editor") {
    return undefined;
  }

  const automationEditor = hostOf(yamlEditor) as AutomationEditor | undefined;
  if (
    automationEditor?.localName !== "ha-automation-editor" ||
    automationEditor.yamlErrors
  ) {
    return undefined;
  }
  return automationEditor.config;
}

/** The element whose shadow root holds this one. None at the top. */
function hostOf(element: Element): Element | undefined {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
}

/** One subscription, to one trigger or condition of the draft. */
interface Live {
  kind: LiveItem["kind"];
  place: ItemPlace;
  stopped: boolean;
  stop?: () => Promise<void>;
  /** For a condition: whether it passes now, when core said so. */
  passes?: boolean;
  /** For a trigger: the class of its flash, while it shows. */
  flash?: string;
  flashTimer?: ReturnType<typeof setTimeout>;
}

// One class of condition mark per copy of CodeMirror, like the inlay of
// `decorations.ts`.
const markClasses = new WeakMap<
  object,
  new (passes: boolean, label: string) => object
>();

/**
 * The check or the cross in the gutter, on the first line of a condition.
 */
export function conditionMark(
  kit: Pick<GutterKit, "GutterMarker">,
  passes: boolean,
  label: string,
): object {
  let Mark = markClasses.get(kit.GutterMarker);
  if (!Mark) {
    Mark = class extends (kit.GutterMarker as new () => object) {
      passes: boolean;
      label: string;

      constructor(passes: boolean, label: string) {
        super();
        this.passes = passes;
        this.label = label;
      }

      eq(other: { passes?: boolean; label: string }): boolean {
        return other.passes === this.passes && other.label === this.label;
      }

      toDOM(): HTMLElement {
        const element = document.createElement("span");
        element.className = CONDITION_CLASS;
        const svg = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "svg",
        );
        svg.setAttribute("viewBox", "0 0 24 24");
        element.append(svg);
        element.dataset.state = this.passes ? "pass" : "fail";
        element.setAttribute("role", "img");
        if (this.label) {
          element.setAttribute("aria-label", this.label);
          element.title = this.label;
        }
        const path = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "path",
        );
        path.setAttribute("d", this.passes ? PASS_PATH : FAIL_PATH);
        svg.append(path);
        return element;
      }
    };
    markClasses.set(kit.GutterMarker, Mark);
  }
  return new Mark(passes, label);
}

/** Stops a subscription, quietly: a connection that went took it along. */
function stopLive(live: Live): void {
  live.stopped = true;
  clearTimeout(live.flashTimer);
  live.stop?.().catch(() => {});
}

/**
 * Whether a command failed because the connection went, the way
 * `home-assistant-js-websocket` says so (`isConnectionLost`): its code
 * `ERR_CONNECTION_LOST`, bare or as the error of a result.
 */
function connectionLost(error: unknown): boolean {
  const CONNECTION_LOST = 3;
  return (
    error === CONNECTION_LOST ||
    (isObject(error) &&
      isObject(error.error) &&
      error.error.code === CONNECTION_LOST)
  );
}

/**
 * One key a trigger or a condition of the draft, so an unchanged one keeps
 * its subscription when the text around it changes. Two the same get a
 * count behind it.
 */
function keysOf(items: LiveItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map(({ kind, json }) => {
    const key = `${kind}\u0000${json}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return `${key}\u0000${count}`;
  });
}

/**
 * Adds the live triggers and conditions to an editor. Returns what to call
 * when the editor changed, or the switch flipped: cheap when nothing did.
 * Undefined when the editor's CodeMirror is not what Spook expects.
 */
export function installLiveTriggers(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: LiveTriggersOptions,
): (() => void) | undefined {
  const layer = installDecorationLayer(view, codemirror, THEME);
  // Only a plugin hears that the view is gone, and every subscription has
  // to go along with it.
  if (!layer?.kit.ViewPlugin) {
    return undefined;
  }
  const { Decoration, StateEffect, ViewPlugin } = layer.kit;

  // The marks of the conditions, in the space of Home Assistant's lint
  // column. Without it (a read-only editor has none), no condition is
  // subscribed to: there is no room for its mark, and the gutter never
  // gets wider for one.
  const column = installLintColumnMarks(
    view,
    codemirror,
    GUTTER_CLASS,
    GUTTER_THEME,
  );
  const room = () => column?.hasRoom() === true;

  const lives = new Map<string, Live>();
  let localize: LocalizeFunc | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let drawn = false;
  let marked = false;
  // What the subscriptions were last made with: a change in any of them
  // can mean none at all.
  let seen: unknown[] = [];
  const sources = () => {
    const hass = options.hass();
    return [
      options.on(),
      editor.mode,
      hass?.user?.is_admin,
      hass?.connection,
      room(),
    ];
  };

  // Read-only too: Home Assistant's rows are live in an automation it
  // cannot edit, like one from YAML or the preview of taking control.
  const allowed = (hass: HomeAssistant | undefined): hass is HomeAssistant =>
    !destroyed &&
    options.on() &&
    editor.mode === "yaml" &&
    hass?.user?.is_admin === true &&
    view.dom?.isConnected === true;

  const draw = () => {
    if (destroyed) {
      return;
    }

    const doc = view.state.doc;
    const decorations: any[] = [];
    const marks: any[] = [];
    for (const live of lives.values()) {
      const { from, to } = live.place;
      if (from > to || to > doc.length) {
        continue;
      }

      if (live.flash) {
        for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
          decorations.push(
            Decoration.line({ class: live.flash }).range(line.from),
          );
          if (line.to >= to || line.number >= doc.lines) {
            break;
          }
        }
      }

      if (column && live.passes !== undefined) {
        const which = live.passes ? "passes" : "fails";
        const label =
          localize?.(options.stringKey(`live.${which}`)) ||
          FALLBACK_LABELS[which];
        marks.push(
          (conditionMark(column.kit, live.passes, label) as any).range(
            doc.lineAt(from).from,
          ),
        );
      }
    }

    // Nothing drawn, and nothing to draw: the editor is left alone.
    if (drawn || decorations.length) {
      drawn = decorations.length > 0;
      layer.set(decorations);
    }

    // The same for the marks.
    if (column && (marked || marks.length)) {
      marked = marks.length > 0;
      column.set(marks);
    }
  };

  const fired = (live: Live) => {
    if (live.stopped) {
      return;
    }
    live.flash =
      live.flash === FLASH_CLASSES[0] ? FLASH_CLASSES[1] : FLASH_CLASSES[0];
    clearTimeout(live.flashTimer);
    live.flashTimer = setTimeout(() => {
      live.flash = undefined;
      draw();
    }, FLASH_IN_MS);
    draw();
  };

  const checked = (live: Live, message: unknown) => {
    if (live.stopped) {
      return;
    }
    // Only a plain answer: an error, or a condition that is switched off
    // and answers neither, shows nothing.
    const result = isObject(message) ? message.result : undefined;
    const passes =
      isObject(message) && !message.error && typeof result === "boolean"
        ? result
        : undefined;
    if (passes !== live.passes) {
      live.passes = passes;
      draw();
    }
  };

  // Resolved once the connection is up, or the editor is gone. A command
  // sent while it is down waits in the connection, and goes out on its
  // own once it is back: by then, Spook may no longer want it.
  const waitingForConnection = new Set<() => void>();
  const connected = (hass: HomeAssistant) => {
    const { connection } = hass;
    if (connection.connected !== false) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const done = () => {
        connection.removeEventListener("ready", done);
        waitingForConnection.delete(done);
        resolve();
      };
      waitingForConnection.add(done);
      connection.addEventListener("ready", done);
    });
  };

  const subscribe = async (
    hass: HomeAssistant,
    live: Live,
    config: unknown,
  ) => {
    await connected(hass);
    if (live.stopped) {
      return;
    }

    if (live.kind === "trigger") {
      // Like Home Assistant's trigger row: only a valid trigger.
      const validated = await hass.callWS<{ triggers?: { valid?: boolean } }>({
        type: "validate_config",
        triggers: config,
      });
      if (validated?.triggers?.valid !== true || live.stopped) {
        return;
      }

      await connected(hass);
      if (live.stopped) {
        return;
      }
    }

    const stop = await hass.connection.subscribeMessage(
      (message) =>
        live.kind === "trigger" ? fired(live) : checked(live, message),
      live.kind === "trigger"
        ? { type: "subscribe_trigger", trigger: config }
        : { type: "subscribe_condition", condition: config },
    );
    if (live.stopped) {
      stop().catch(() => {});
    } else {
      live.stop = stop;
    }
  };

  // Takes the listener for the connection to come back off again: set while
  // one waits, so a closed editor is not kept around by it.
  let stopWaiting: (() => void) | undefined;
  const retryWhenReady = (hass: HomeAssistant) => {
    if (stopWaiting) {
      return;
    }

    const { connection } = hass;
    // Without an edit waiting for typing to stop: right away. With one,
    // that one subscribes, once typing stops.
    const ready = () => {
      stopWaiting?.();
      if (!destroyed && timer === undefined) {
        timer = setTimeout(sync, 0);
      }
    };
    stopWaiting = () => {
      connection.removeEventListener("ready", ready);
      stopWaiting = undefined;
    };
    connection.addEventListener("ready", ready);
  };

  // While the connection is down, core says nothing: what a condition said
  // before may no longer be so. Its mark comes back with the next answer,
  // once the connection subscribed anew.
  let watched: HomeAssistant["connection"] | undefined;
  const forget = () => {
    let changed = false;
    for (const live of lives.values()) {
      changed ||= live.passes !== undefined;
      live.passes = undefined;
    }
    if (changed) {
      draw();
    }
  };
  const watch = (connection: HomeAssistant["connection"] | undefined) => {
    if (connection === watched) {
      return;
    }
    watched?.removeEventListener("disconnected", forget);
    watched = connection;
    watched?.addEventListener("disconnected", forget);
  };

  const stopAll = () => {
    for (const live of lives.values()) {
      stopLive(live);
    }
    lives.clear();
  };

  /**
   * Makes the subscriptions what the draft holds now. Without `subscribe`,
   * only what is gone or changed stops, and the rest moves to its new
   * place: what is new waits until typing stops.
   */
  const reconcile = (subscribeNew: boolean) => {
    seen = sources();
    const hass = options.hass();
    const draft = allowed(hass) ? automationDraft(editor) : undefined;
    watch(draft ? hass?.connection : undefined);
    const items = (
      draft ? liveItems(view.state.doc.toString(), draft) : []
    ).filter((item) => item.kind === "trigger" || room());

    // What is still there keeps its subscription, at its new place.
    const keys = keysOf(items);
    const wanted = new Map(keys.map((key, index) => [key, items[index]]));
    for (const [key, live] of lives) {
      if (!wanted.has(key)) {
        stopLive(live);
        lives.delete(key);
      }
    }
    for (const [key, item] of wanted) {
      const kept = lives.get(key);
      if (kept) {
        kept.place = item.place;
        continue;
      }
      if (!subscribeNew) {
        continue;
      }

      const live: Live = { kind: item.kind, place: item.place, stopped: false };
      lives.set(key, live);
      subscribe(hass!, live, item.config).catch((error) => {
        // A trigger or a condition core refused: nothing to show for it.
        // A connection that went before core said whether a trigger is
        // valid: tried again once it is back. A subscription itself the
        // connection subscribes to anew on its own.
        if (connectionLost(error) && lives.get(key) === live) {
          lives.delete(key);
          retryWhenReady(hass!);
        }
      });
    }

    if (items.some((item) => item.kind === "condition") && !localize) {
      options.strings().then(
        (loaded) => {
          localize = loaded;
          draw();
        },
        () => {
          // No strings: the marks go without their label.
        },
      );
    }
    draw();
  };

  const sync = () => {
    timer = undefined;
    reconcile(true);
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(sync, RESUBSCRIBE_DELAY_IN_MS);
  };

  view.dispatch({
    effects: StateEffect.appendConfig.of(
      ViewPlugin.define(() => {
        // CodeMirror makes the plugin again when the view gets a state
        // anew (`setState`), like when Home Assistant's editor changes the
        // phrases of its language. The one before stopped everything:
        // subscribed anew, once the view is done.
        if (destroyed) {
          destroyed = false;
          clearTimeout(timer);
          timer = setTimeout(sync, 0);
        }
        return {
          update(update: any) {
            if (!update.docChanged) {
              return;
            }
            // What is drawn moves along with the edit, and so do the places
            // it is drawn anew at, until the draft is read again.
            for (const live of lives.values()) {
              live.place = {
                from: update.changes.mapPos(live.place.from, 1),
                to: update.changes.mapPos(live.place.to, -1),
              };
            }
            schedule();

            // Right away, not once typing stops: a draft that no longer
            // parses stops everything, and a trigger or a condition that
            // changed or went stops flashing or showing its mark on lines
            // that may no longer be its own. Once this update is done:
            // Home Assistant parses the text in it, and nothing is sent to
            // the view from inside it.
            queueMicrotask(() => {
              if (!destroyed) {
                reconcile(false);
              }
            });
          },
          destroy() {
            destroyed = true;
            clearTimeout(timer);
            stopWaiting?.();
            watch(undefined);
            for (const done of waitingForConnection) {
              done();
            }
            stopAll();
          },
        };
      }),
    ),
  });

  const refresh = () => {
    if (destroyed) {
      return;
    }
    const now = sources();
    if (now.some((source, index) => source !== seen[index])) {
      clearTimeout(timer);
      sync();
    }
  };

  sync();
  return refresh;
}
