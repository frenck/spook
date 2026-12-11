/**
 * The name behind an ID, quietly after it in the line: the name of an
 * entity after `light.kitchen`, the name of an area after `living_room`,
 * and the names of a device, a floor and a label after theirs.
 *
 * A wrong hint is worse than none. Spook hints only where it is already
 * certain the text is a reference: where Ctrl select opens an entity (see
 * `navigate.ts`), and the value of an `area_id`, `device_id`, `floor_id`
 * or `label_id` key in YAML. Not in a template: `device_attr(...)` takes
 * an ID of anything. Only for one Home Assistant has, and only when the
 * name says more than the ID already does: `light.kitchen` named
 * "Kitchen" gets no hint.
 *
 * The name of a device is the one Home Assistant shows: the name somebody
 * gave it, before the one of its integration (`computeDeviceName` of the
 * frontend). The labels are no part of `hass`: Spook follows them itself,
 * see `labels.ts`.
 *
 * The name of an entity is the one Home Assistant's code editor shows on
 * its own hover in a template: `formatEntityName` of the state, the name in
 * the registry for an entity without one.
 *
 * Drawn a moment after the text changes, and when the names of Home
 * Assistant change. Not on every change of a state in the house: the hints
 * are drawn anew only when they differ from what is drawn.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { ownValue } from "./action-help";
import { inlay, installDecorationLayer } from "./decorations";
import { templateNames, yamlValues } from "./navigate";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is Home
   Assistant's copy, and its types are not ours to import. */

const REDRAW_DELAY_IN_MS = 300;

// A huge dashboard stays cheap: the hints of the first references only.
export const MAX_HINTS = 500;

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

const HINT_CLASS = "spook-inlay-hint";

// Quiet: the colours of the editor's own secondary text, so it follows the
// theme of the page and the one Spook gives the editor (`theme.ts`). Not
// selectable: it is no text of the document.
const THEME = {
  [`.${HINT_CLASS}`]: {
    marginLeft: "6px",
    padding: "0 4px",
    borderRadius: "4px",
    fontSize: "0.85em",
    fontFamily: "var(--ha-font-family-body)",
    color: "var(--secondary-text-color)",
    backgroundColor: "rgba(var(--rgb-secondary-text-color), 0.08)",
    userSelect: "none",
    pointerEvents: "none",
  },
};

type Names = Pick<
  HomeAssistant,
  "states" | "entities" | "areas" | "devices" | "floors" | "formatEntityName"
>;

/** The labels of Home Assistant, by their ID: only the names are read. */
export type LabelNames = Readonly<Record<string, { name?: unknown }>>;

/** What a hint names. Each kind has a switch of its own. */
export type HintKind = "entity" | "area" | "device" | "floor" | "label";

export const ALL_HINT_KINDS: ReadonlySet<HintKind> = new Set([
  "entity",
  "area",
  "device",
  "floor",
  "label",
]);

// The key a YAML value of each kind but entities sits under.
const KIND_OF_KEY: Readonly<Record<string, HintKind>> = {
  area_id: "area",
  device_id: "device",
  floor_id: "floor",
  label_id: "label",
};

/** A hint: its text, and where in the text it goes, right after the ID. */
export interface InlayHint {
  at: number;
  text: string;
}

export interface InlayHintsOptions {
  /**
   * The kinds of hints the user has switched on. None while Spook is
   * switched off in the code editor.
   */
  kinds: () => ReadonlySet<HintKind>;
  hass: () => HomeAssistant | undefined;
  /** The labels, once known. Only asked while label hints are on. */
  labels: () => LabelNames | undefined;
}

interface CodeEditorElement extends HTMLElement {
  mode?: string;
  readOnly?: boolean;
}

/**
 * The hints for a text, in the order it is written, at most `limit`. `yaml`
 * when the text is YAML with templates in it, rather than one template.
 * Only of the `kinds` asked for.
 */
export function findHints(
  text: string,
  yaml: boolean,
  hass: Names,
  limit = MAX_HINTS,
  kinds: ReadonlySet<HintKind> = ALL_HINT_KINDS,
  labels?: LabelNames,
): InlayHint[] {
  const hints = new Map<number, string>();
  if (!kinds.size) {
    return [];
  }

  // In the order they are written, like the values of the YAML below.
  const inTemplates: number[] = [];
  for (const named of kinds.has("entity") ? templateNames(text, yaml) : []) {
    const name = entityName(hass, named.value);
    if (name) {
      hints.set(named.to, name);
      inTemplates.push(named.to);
    }
  }

  if (yaml) {
    // The values come in the order they are written. Once `limit` hints
    // lie before the one at hand, of both kinds, none further on makes the
    // list: the rest of a huge dashboard is not read.
    let fromYaml = 0;
    let templatesBefore = 0;
    for (const { key, named, target } of yamlValues(text)) {
      const kind = target?.kind === "entity" ? "entity" : KIND_OF_KEY[key];
      if (!kind || !kinds.has(kind)) {
        continue;
      }

      const name =
        target?.kind === "entity"
          ? entityName(hass, target.entityId)
          : registryName(hass, labels, key, named.value);
      if (!name) {
        continue;
      }

      hints.set(named.to, name);
      fromYaml++;
      while (
        templatesBefore < inTemplates.length &&
        inTemplates[templatesBefore] < named.to
      ) {
        templatesBefore++;
      }
      if (fromYaml + templatesBefore >= limit) {
        break;
      }
    }
  }

  return [...hints]
    .sort(([first], [second]) => first - second)
    .slice(0, limit)
    .map(([at, text]) => ({ at, text }));
}

/** The name of an entity Home Assistant has, when it says more than its ID. */
function entityName(hass: Names, entityId: string): string | undefined {
  if (!ENTITY_ID.test(entityId)) {
    return undefined;
  }

  const stateObj = ownValue(hass.states, entityId);
  let name: unknown;
  if (stateObj) {
    try {
      name = hass.formatEntityName(stateObj);
    } catch {
      name = stateObj.attributes?.friendly_name;
    }
  } else {
    name = ownValue(hass.entities, entityId)?.name;
  }
  return addsToId(name, entityId.split(".")[1]);
}

/**
 * The name of an area, a device, a floor or a label Home Assistant has,
 * when it says more than its ID.
 */
function registryName(
  hass: Names,
  labels: LabelNames | undefined,
  key: string,
  id: string,
): string | undefined {
  if (key === "device_id") {
    const device = ownValue(hass.devices, id);
    return addsToId((device?.name_by_user || device?.name)?.trim(), id);
  }

  const entry =
    key === "area_id"
      ? ownValue(hass.areas, id)
      : key === "floor_id"
        ? ownValue(hass.floors, id)
        : ownValue(labels, id);
  return addsToId(entry?.name, id);
}

/**
 * The name, unless it is the ID with spaces for underscores: a hint like
 * that is noise.
 */
function addsToId(name: unknown, id: string): string | undefined {
  if (typeof name !== "string" || !name.trim()) {
    return undefined;
  }
  return name.trim().toLowerCase() === id.replace(/_/g, " ").toLowerCase()
    ? undefined
    : name;
}

/** A list of hints as one text, to tell whether two lists are the same. */
const keyOf = (hints: InlayHint[]) =>
  hints.map(({ at, text }) => `${at}\u0000${text}`).join("\u0001");

/**
 * Adds the hints to an editor. Returns what to call when Home Assistant
 * may have changed a name, or the switch flipped: cheap when nothing did.
 * Undefined when the editor's CodeMirror is not what Spook expects.
 */
export function installInlayHints(
  editor: CodeEditorElement,
  view: any,
  codemirror: any,
  options: InlayHintsOptions,
): (() => void) | undefined {
  const layer = installDecorationLayer(view, codemirror, THEME);
  if (!layer) {
    return undefined;
  }
  const { Decoration, EditorView, StateEffect } = layer.kit;

  // The hints drawn, as one text. Undefined once an edit moved them.
  let drawn: string | undefined = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  // What the hints were last found with: a change in any of them can
  // change a name, or whether there are hints at all. Home Assistant makes
  // an editor read-only on the same view, and builds `formatEntityName`
  // anew when a device or a floor changes a name.
  let seen: unknown[] = [];
  const sources = () => {
    const hass = options.hass();
    const kinds = options.kinds();
    return [
      [...kinds].join(" "),
      editor.mode,
      editor.readOnly,
      hass?.states,
      hass?.entities,
      hass?.areas,
      hass?.devices,
      hass?.floors,
      kinds.has("label") ? options.labels() : undefined,
      hass?.formatEntityName,
    ];
  };

  const draw = () => {
    timer = undefined;
    if (!view.dom?.isConnected) {
      return;
    }

    seen = sources();
    const hass = options.hass();
    const kinds = options.kinds();
    const yaml = editor.mode === "yaml";
    const hints =
      kinds.size &&
      !editor.readOnly &&
      hass?.states &&
      (yaml || editor.mode === "jinja2")
        ? findHints(
            view.state.doc.toString(),
            yaml,
            hass,
            MAX_HINTS,
            kinds,
            kinds.has("label") ? options.labels() : undefined,
          )
        : [];

    // Mostly a state changed somewhere in the house, and every hint is
    // what it was: nothing to draw then.
    const key = keyOf(hints);
    if (key === drawn) {
      return;
    }
    drawn = key;
    layer.set(
      hints.map(({ at, text }) =>
        Decoration.widget({
          widget: inlay(layer.kit, text, HINT_CLASS),
          side: 1,
        }).range(at),
      ),
    );
  };

  view.dispatch({
    effects: StateEffect.appendConfig.of(
      EditorView.updateListener.of((update: any) => {
        if (update.docChanged) {
          // What is drawn moved with the edit, and can sit somewhere else
          // than the same hints would go now: after Enter right behind an
          // ID, its hint is on the next line. Drawn anew whatever comes out.
          drawn = undefined;
          // Typing on pushes the redraw back: the hints move along with
          // the text meanwhile.
          clearTimeout(timer);
          timer = setTimeout(draw, REDRAW_DELAY_IN_MS);
        }
      }),
    ),
  });

  const refresh = () => {
    if (timer !== undefined) {
      return;
    }
    const now = sources();
    if (now.some((source, index) => source !== seen[index])) {
      // Not reset by the next change: a busy house still gets its hints.
      timer = setTimeout(draw, REDRAW_DELAY_IN_MS);
    }
  };

  draw();
  return refresh;
}
