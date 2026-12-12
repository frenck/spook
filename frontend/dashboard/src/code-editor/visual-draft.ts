/**
 * Where an editor sits in the draft of Home Assistant's visual automation or
 * script editor: which step of it, and the draft around that.
 *
 * A template in the visual editor is alone in its editor, so its text says
 * nothing about where it runs. The page does. Around every template field is
 * the side panel, a bottom sheet on a narrow screen, and around that the
 * editor that holds the whole draft, as it is on screen. Those are elements
 * of Home Assistant's frontend, no public API: every one is checked, and
 * what is not what Spook knows gives nothing. The canary,
 * `scripts/check-code-editor.ts`, checks them all.
 *
 * Which step the side panel edits is what the editor's own rows say, by
 * their path in the draft. Never a step that looks the same: two equal steps
 * are two rows. The draft has to hold the very object the panel edits at that
 * path, or the step counts as unknown.
 *
 * The draft is written out as the YAML it stands for, with a place left open
 * where the editor is. `variables.ts` reads that like the YAML mode of the
 * same editors: one reader, one set of rules, however the draft is edited.
 * Nothing on the page is ever changed.
 */

// The editors that hold a draft, and the list in it whose first step knows
// the least: what it can read, every step can.
const DRAFT_EDITORS: Record<string, string> = {
  "manual-automation-editor": "actions",
  "manual-script-editor": "sequence",
};

const SIDE_PANEL = "ha-automation-sidebar";
const PANEL_CARD = "ha-automation-sidebar-card";

// The editors of one step in the panel. Straight in one of them, an editor
// holds the YAML of that whole step.
const STEP_EDITORS = new Set([
  "ha-automation-action-editor",
  "ha-automation-condition-editor",
  "ha-automation-trigger-editor",
  "ha-automation-sidebar-option",
]);

// A field of an action can hold steps of its own. Those are only data of
// the action around them, which is what runs.
const STEPS_AS_DATA = new Set([
  "ha-selector-action",
  "ha-selector-condition",
  "ha-selector-trigger",
]);

// The one field that matters by its name: core sets `wait` before it renders
// the template of a wait. Every other field of a step sees the same.
const WAIT_TEMPLATE_EDITOR = "ha-automation-action-wait_template";
const WAIT_TEMPLATE = "wait_template";
const ANY_FIELD = "data";

// How far up the page to look: past a field in a field, in a bottom sheet.
const MOST_ANCESTORS = 100;

// What is written out as it is. Anything else is text nobody reads here, and
// could look like YAML or like a template.
const PLAIN = /^\w[\w.]*$/;
const SOME_TEXT = '"-"';

type ConfigPath = (string | number)[];
type Mapping = Record<string, unknown>;

/** What Spook reads of the element that holds the draft. */
interface DraftEditor extends Element {
  config?: unknown;
  rowRegistry?: { selectedPath?: () => unknown };
}

/** What Spook reads of the side panel. */
interface SidePanel extends Element {
  config?: unknown;
}

/** The place left open in the draft. */
const PLACE = Symbol("place");

/** A draft written as YAML, and where the text of the editor is in it. */
export interface WrittenDraft {
  text: string;
  /** Where the place is: the value of the template, or the text asked about. */
  position: number;
}

/** An editor in the visual editor, and the draft around it. */
export interface VisualDraft {
  /** The draft, with a place left open. Undefined where nothing is sure. */
  config?: unknown;
}

const isMapping = (value: unknown): value is Mapping =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A list, the way Home Assistant reads one: a single step is a list too. */
const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [value];

/** What the draft holds at a path, or undefined. */
function valueAt(config: unknown, path: ConfigPath): unknown {
  let value = config;
  for (const segment of path) {
    if (typeof segment === "number") {
      value = value === undefined ? undefined : asList(value)[segment];
    } else {
      value = isMapping(value) ? value[segment] : undefined;
    }
  }
  return value;
}

/** A copy of the draft with the place left open at a path that is in it. */
function withPlace(config: unknown, path: ConfigPath): unknown {
  if (!path.length) {
    return PLACE;
  }

  const [segment, ...rest] = path;
  if (typeof segment === "number") {
    return asList(config).map((item, index) =>
      index === segment ? withPlace(item, rest) : item,
    );
  }
  const mapping = isMapping(config) ? config : {};
  return { ...mapping, [segment]: withPlace(mapping[segment], rest) };
}

/** The path in the draft of what the side panel edits, when that is sure. */
function editedStep(
  draftEditor: DraftEditor,
  panel: Mapping,
  whole: boolean,
): ConfigPath | undefined {
  const path = draftEditor.rowRegistry?.selectedPath?.();
  if (!Array.isArray(path) || !path.length) {
    return undefined;
  }

  const inDraft = valueAt(draftEditor.config, path);
  if (inDraft === undefined) {
    return undefined;
  }

  // The YAML of a whole step goes into the draft, and not back into the
  // panel: there, what the panel holds is how the step was when it opened.
  const { type, config } = panel;
  const inPanel =
    type === "action" && isMapping(config) ? config.action : config;
  return whole || inPanel === inDraft ? path : undefined;
}

/**
 * The draft around an editor, when it is in the visual editor of an
 * automation or a script. Undefined anywhere else, like in the YAML mode of
 * those, or for an automation from a blueprint.
 */
export function visualDraft(editor: HTMLElement): VisualDraft | undefined {
  let whole = false;
  let waitTemplate = false;
  let field: unknown;
  let stepElement = false;
  let panel: SidePanel | undefined;

  let node: Node | null = editor.parentNode;
  for (let depth = 0; node && depth < MOST_ANCESTORS; depth++) {
    if (node instanceof Element) {
      const name = node.localName;
      const list = DRAFT_EDITORS[name];
      if (list) {
        return panel ? around(node, list, panel, whole, waitTemplate) : {};
      }

      if (name === SIDE_PANEL) {
        panel = node;
      } else if (STEPS_AS_DATA.has(name)) {
        whole = false;
        waitTemplate = false;
      } else if (name === "ha-selector") {
        field = (node as Element & { name?: unknown }).name;
      } else if (name === WAIT_TEMPLATE_EDITOR) {
        waitTemplate = field === WAIT_TEMPLATE;
      } else if (!stepElement && STEP_EDITORS.has(name)) {
        whole = true;
      }

      // Only the first element of a step decides. From a field, that is the
      // one of its kind of step, like `ha-automation-condition-template`.
      stepElement ||= name.startsWith("ha-automation-") && name !== PANEL_CARD;
    }
    node = node instanceof ShadowRoot ? node.host : node.parentNode;
  }

  return undefined;
}

/** The draft of an editor, with the place left open where the panel is. */
function around(
  draftEditor: DraftEditor,
  list: string,
  panel: SidePanel,
  whole: boolean,
  waitTemplate: boolean,
): VisualDraft {
  const { config } = draftEditor;
  if (!isMapping(config) || !isMapping(panel.config)) {
    return {};
  }

  const field = whole ? [] : [waitTemplate ? WAIT_TEMPLATE : ANY_FIELD];
  const step = editedStep(draftEditor, panel.config, whole);
  if (step) {
    return { config: withPlace(config, [...step, ...field]) };
  }

  // Not sure which step: then only what every step can read, which is what
  // a step before all others does. A trigger reads less than that, so for
  // one of those there is nothing sure.
  const { type } = panel.config;
  if (type !== "action" && type !== "condition") {
    return {};
  }
  const steps = config[list] === undefined ? [] : asList(config[list]);
  return {
    config: withPlace({ ...config, [list]: [{}, ...steps] }, [
      list,
      0,
      ...field,
    ]),
  };
}

/**
 * Writes a draft as YAML. At the place left open goes the value of a
 * template, or `yaml`, the text of an editor that holds YAML itself: then
 * `at` is a position in that text, and the position is where that went.
 */
export function writeDraft(
  config: unknown,
  yaml?: string,
  at = 0,
): WrittenDraft | undefined {
  let text = "";
  let position: number | undefined;

  const place = (pad: string) => {
    if (yaml === undefined) {
      position = text.length + 1;
      text += ` ${SOME_TEXT}\n`;
      return;
    }

    const linesBefore = yaml.slice(0, at).split("\n").length;
    position = text.length + 1 + linesBefore * pad.length + at;
    text += `\n${yaml
      .split("\n")
      .map((line) => pad + line)
      .join("\n")}\n`;
  };

  // What comes after a `-` or a key.
  const write = (value: unknown, pad: string) => {
    if (value === PLACE) {
      place(pad);
    } else if (Array.isArray(value)) {
      text += "\n";
      for (const item of value) {
        text += `${pad}-`;
        write(item, `${pad}  `);
      }
    } else if (isMapping(value)) {
      text += "\n";
      writeMapping(value, pad);
    } else if (value === undefined || value === null) {
      text += "\n";
    } else {
      const scalar = String(value);
      text += ` ${PLAIN.test(scalar) ? scalar : SOME_TEXT}\n`;
    }
  };

  const writeMapping = (mapping: Mapping, pad: string) => {
    for (const [key, value] of Object.entries(mapping)) {
      if (value !== undefined) {
        text += `${pad}${PLAIN.test(key) ? key : SOME_TEXT}:`;
        write(value, `${pad}  `);
      }
    }
  };

  if (!isMapping(config)) {
    return undefined;
  }
  writeMapping(config, "");
  return position === undefined ? undefined : { text, position };
}
