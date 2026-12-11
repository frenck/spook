/**
 * Live triggers and conditions in the YAML mode of the automation editor:
 * the lines of a trigger flash when it fires, and a condition gets a check
 * or a cross in the gutter, on its first line, for whether it passes right
 * now.
 *
 * What Home Assistant's own automation editor does for its rows, and no
 * more. Each trigger row validates its trigger (`validate_config`), and
 * subscribes to it (`subscribe_trigger`) only when valid: every type, a
 * webhook or a sentence too (`ha-automation-trigger-row.ts`). Each condition
 * row subscribes to its condition (`subscribe_condition`), but for
 * `condition: trigger`, which only an automation that runs can answer
 * (`ha-automation-condition-row.ts`). A condition written as a template
 * alone is a template condition to it (`ha-automation-condition.ts`). Spook
 * sends the same commands, for the same triggers and conditions.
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
export const MAX_LIVE = 20;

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
}

export interface LiveTriggersOptions {
  /** Whether the user has Spook in the code editor. */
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

/**
 * Where each item of the list under one of `keys` is, a key at the top of
 * the text. Undefined when the text has none of them, or when it is not
 * certain: the key twice, or two of them, a value on its line (a flow list,
 * an anchor, a tag), anything but items of one block list below it.
 */
export function listPlaces(
  text: string,
  keys: readonly string[],
): ItemPlace[] | undefined {
  if (DOCUMENT_MARKER.test(text)) {
    return undefined;
  }

  const lines = readLines(text);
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
  const starts: number[] = [];
  let column = -1;
  let end = lines.length;
  for (let number = holders[0] + 1; number < lines.length; number++) {
    const line = lines[number];
    if (!line) {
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

  const rows = text.split("\n");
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

    // A list with an item that does not go over the wire (like one that
    // holds itself through a YAML alias) is not sure: none of it goes.
    const listed: LiveItem[] = [];
    for (const [index, item] of configs.slice(0, MAX_LIVE).entries()) {
      const config = kind === "trigger" ? item : asCondition(item);
      if (isObject(config)) {
        listed.push({ kind, config, place: places[index] });
      }
    }
    if (listed.every(({ config }) => serializes(config))) {
      items.push(...listed);
    }
  }
  return items;
}

/** Whether a config turns into JSON: a cyclic one does not. */
function serializes(config: unknown): boolean {
  try {
    JSON.stringify(config);
    return true;
  } catch {
    return false;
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
 * One key a trigger or a condition of the draft, so an unchanged one keeps
 * its subscription when the text around it changes. Two the same get a
 * count behind it.
 */
function keysOf(items: LiveItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map(({ kind, config }) => {
    const key = `${kind}\u0000${JSON.stringify(config)}`;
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
        const label = localize?.(
          options.stringKey(live.passes ? "live.passes" : "live.fails"),
        );
        marks.push(
          (conditionMark(column.kit, live.passes, label ?? "") as any).range(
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

  const subscribe = async (
    hass: HomeAssistant,
    live: Live,
    config: unknown,
  ) => {
    if (live.kind === "trigger") {
      // Like Home Assistant's trigger row: only a valid trigger.
      const validated = await hass.callWS<{ triggers?: { valid?: boolean } }>({
        type: "validate_config",
        triggers: config,
      });
      if (validated?.triggers?.valid !== true || live.stopped) {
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
      subscribe(hass!, live, item.config).catch(() => {
        // An invalid trigger or condition, or a connection that went:
        // nothing to show for it.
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
