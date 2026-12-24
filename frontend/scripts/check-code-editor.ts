/**
 * The canary for Spook in Home Assistant's code editor.
 *
 * Spook enriches the code editor from the outside, through names of Home
 * Assistant's frontend that are no public API. When one goes, Spook stops
 * without a word: it checks every name before it uses it, so the editor
 * never breaks. This makes the silence loud. It reads the frontend's source
 * on GitHub, and runs the CodeMirror versions that source pins, and fails
 * on anything Spook leans on that is gone or behaves differently.
 *
 * Every check says why Spook needs it. The list is what Spook depends on.
 *
 * No browser: the CodeMirror parts that matter run in Node.js. Those are
 * installed into a temporary directory, so Spook does not depend on them.
 *
 * The last checks are not about the editor. First what Open in VS Code leans
 * on in the menus of Home Assistant: see `dashboard/src/open-in-vscode/`.
 * Then what Spook's panel leans on to open a repair in Home Assistant's own
 * dialog: see `panel/src/home-assistant-repairs.ts`.
 *
 * `HOME_ASSISTANT_FRONTEND_REF` picks the branch, tag or commit of
 * home-assistant/frontend. `dev` by default.
 *
 * The variables Spook offers in a template, like the fields of `trigger`,
 * are what Home Assistant's core sets when an automation or a script runs.
 * Those checks read core's source on GitHub the same way:
 * `HOME_ASSISTANT_CORE_REF` picks its branch, tag or commit, `dev` by
 * default.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/* eslint-disable @typescript-eslint/no-explicit-any -- CodeMirror is
   installed when this runs, its types are not there to import. */

const REF = process.env.HOME_ASSISTANT_FRONTEND_REF || "dev";
const CORE_REF = process.env.HOME_ASSISTANT_CORE_REF || "dev";

const CODEMIRROR_PACKAGES = [
  "@codemirror/autocomplete",
  "@codemirror/commands",
  "@codemirror/lang-jinja",
  "@codemirror/lang-yaml",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/state",
  "@codemirror/view",
];

interface LoadedCodeMirror {
  packages: Record<string, any>;
  // The types of `@codemirror/lint`, for what only a browser draws.
  lintTypes: string;
  // The code of `@codemirror/view`, for how it handles a select: no
  // browser here to make one.
  viewSource: string;
  // The code of `@codemirror/lint`, for the width of its column: only a
  // browser lays one out.
  lintSource: string;
}

interface Check {
  what: string;
  why: string;
  check: () => void | Promise<void>;
}

const sources = new Map<string, Promise<string>>();

/** GitHub turns a runner away when it is busy, which is over in a moment. */
async function patientFetch(url: string): Promise<Response> {
  for (const seconds of [5, 15, 45]) {
    const response = await fetch(url);
    if (response.status !== 429) return response;

    await sleep(seconds * 1000);
  }
  return fetch(url);
}

/** A file of a repository of Home Assistant, fetched once. */
function githubFile(repository: string, ref: string, path: string) {
  const url = `https://raw.githubusercontent.com/home-assistant/${repository}/${ref}/${path}`;
  let source = sources.get(url);
  if (!source) {
    source = patientFetch(url).then((response) => {
      if (!response.ok) {
        throw new Error(`${path}: ${response.status} from GitHub`);
      }
      return response.text();
    });
    sources.set(url, source);
  }
  return source;
}

/** A file of home-assistant/frontend, fetched once. */
function frontendFile(path: string): Promise<string> {
  return githubFile("frontend", REF, path);
}

/** A file of home-assistant/core, fetched once. */
function coreFile(path: string): Promise<string> {
  return githubFile("core", CORE_REF, `homeassistant/${path}`);
}

const EDITOR = "src/components/ha-code-editor.ts";
const REPAIRS = "src/panels/config/repairs";
const YAML_EDITOR = "src/components/ha-yaml-editor.ts";
const RESOURCES = "src/resources/codemirror.ts";
const STYLES = "src/resources/styles.ts";
const COLORS = "src/resources/theme/color/color.globals.ts";
const SEMANTIC_COLORS = "src/resources/theme/color/semantic.globals.ts";
const CORE_COLORS = "src/resources/theme/color/core.globals.ts";

// Spook's tables of the editor's colours, read as text: the canary runs in
// Node.js, without the bundle's imports.
const SPOOK_THEME = new URL(
  "../dashboard/src/code-editor/theme.ts",
  import.meta.url,
);

// The nodes of the syntax tree Spook takes for plain YAML, read as text too.
const SPOOK_ACTION_HELP = new URL(
  "../dashboard/src/code-editor/action-help.ts",
  import.meta.url,
);

// The states Spook offers in a template, copied from Home Assistant's
// frontend, read as text too.
const SPOOK_STATE_VALUES = new URL(
  "../dashboard/src/code-editor/state-values.ts",
  import.meta.url,
);
const GET_STATES = "src/common/entity/get_states.ts";
const JINJA_COMPLETIONS = "src/resources/jinja_ha_completions.ts";
const AUTOMATION_EDITOR =
  "src/panels/config/automation/ha-automation-editor.ts";
const SCRIPT_EDITOR = "src/panels/config/script/ha-script-editor.ts";
// The other pages with Open in VS Code.
const SCENE_EDITOR = "src/panels/config/scene/ha-scene-editor.ts";
const AUTOMATION_LIST = "src/panels/config/automation/ha-automation-picker.ts";
const SCRIPT_LIST = "src/panels/config/script/ha-script-picker.ts";
const SCENE_LIST = "src/panels/config/scene/ha-scene-dashboard.ts";
const DASHBOARD_PAGE = "src/panels/lovelace/hui-root.ts";
const TEMPLATE_TOOL = "src/panels/config/tools/template/tools-template.ts";

// The fields Spook offers after `trigger.`, `this.`, `repeat.` and `wait.`,
// copied from Home Assistant's core, read as text too.
const SPOOK_TRIGGER_FIELDS = new URL(
  "../dashboard/src/code-editor/trigger-fields.ts",
  import.meta.url,
);

// The icon sets and colours Spook previews, copied from Home Assistant's
// frontend and core, read as text too.
const SPOOK_PREVIEWS = new URL(
  "../dashboard/src/code-editor/previews.ts",
  import.meta.url,
);
// What Spook's live triggers and conditions mirror of the automation
// editor's rows, and of the commands of core they send.
const AUTOMATION_DATA = "src/data/automation.ts";
const TRIGGER_ROW =
  "src/panels/config/automation/trigger/ha-automation-trigger-row.ts";
const CONDITION_ROW =
  "src/panels/config/automation/condition/ha-automation-condition-row.ts";
const CONDITION_LIST =
  "src/panels/config/automation/condition/ha-automation-condition.ts";
const CONDITION_LIVE_TEST =
  "src/components/automation/ha-automation-condition-live-test.ts";
const ROW_LIVE_TEST =
  "src/components/automation/ha-automation-row-live-test.ts";
// Where the visual editors keep the draft, and what their side panel edits.
const MANUAL_AUTOMATION_EDITOR =
  "src/panels/config/automation/manual-automation-editor.ts";
const MANUAL_SCRIPT_EDITOR = "src/panels/config/script/manual-script-editor.ts";
const MANUAL_EDITOR_MIXIN =
  "src/panels/config/automation/ha-manual-editor-mixin.ts";
const AUTOMATION_PATH = "src/panels/config/automation/automation-path.ts";
const CONFIG_PATH = "src/common/util/config-path.ts";
const ACTION_ROW =
  "src/panels/config/automation/action/ha-automation-action-row.ts";
const SIDE_PANELS = "src/panels/config/automation/sidebar";
const WAIT_TEMPLATE =
  "src/panels/config/automation/action/types/ha-automation-action-wait_template.ts";
const EDITOR_MIXIN =
  "src/panels/config/automation/ha-automation-script-editor-mixin.ts";
const CORE_WEBSOCKET = "components/websocket_api/commands.py";
const SPOOK_LIVE_TRIGGERS = new URL(
  "../dashboard/src/code-editor/live-triggers.ts",
  import.meta.url,
);

const HA_ICON = "src/components/ha-icon.ts";
const HA_SVG_ICON = "src/components/ha-svg-icon.ts";
const ICONSETS = "src/data/iconsets.ts";
const CUSTOM_ICONS = "src/data/custom_icons.ts";
const CUSTOM_ICONSETS = "src/data/custom_iconsets.ts";
const COMPUTE_COLOR = "src/common/color/compute-color.ts";
const FIRE_EVENT = "src/common/dom/fire_event.ts";
const HA_SELECTOR = "src/components/ha-selector/ha-selector.ts";
const SELECTOR_UI_COLOR = "src/components/ha-selector/ha-selector-ui-color.ts";
const SELECTOR_COLOR_RGB =
  "src/components/ha-selector/ha-selector-color-rgb.ts";
const COLOR_PICKER = "src/components/ha-color-picker.ts";
const CORE_COLOR_UTIL = "util/color.py";

/** The strings of a `new Set([...])` or `[...]` after `const <name>` of previews.ts. */
function spookPreviewsList(name: string): string[] {
  const source = readFileSync(SPOOK_PREVIEWS, "utf8");
  const list = new RegExp(
    `const ${name}\\b[^=]*=\\s*(?:new Set\\()?\\[([^\\]]*)\\]`,
  ).exec(source)?.[1];
  expect(list, `no ${name} in previews.ts`);
  return [...list.matchAll(/"([^"]+)"/g)].map(([, value]) => value);
}

/** What one list has that the other has not, in a line, or nothing. */
function listDifference(homeAssistant: string[], spook: string[]): string {
  const missing = homeAssistant.filter((name) => !spook.includes(name));
  const extra = spook.filter((name) => !homeAssistant.includes(name));
  return [
    missing.length ? `Spook lacks ${missing.join(", ")}` : "",
    extra.length ? `Home Assistant lacks ${extra.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** The names of `LIGHT_COLOR_NAMES` of previews.ts: one long text, split. */
function spookLightColorNames(): string[] {
  const source = readFileSync(SPOOK_PREVIEWS, "utf8");
  const block =
    /const LIGHT_COLOR_NAMES = new Set\(([\s\S]*?)\.split\(" "\)/.exec(
      source,
    )?.[1];
  expect(block, "no LIGHT_COLOR_NAMES in previews.ts");
  return [...block.matchAll(/"([^"]*)"/g)]
    .map(([, part]) => part)
    .join("")
    .split(" ");
}

// Where core sets the fields of `trigger`, per trigger type. The ones of
// the new kind (`sun`, `zone` and `calendar`) get their `platform` and
// `description` from `helpers/trigger/__init__.py`.
const CORE_TRIGGERS: Record<string, string> = {
  state: "components/homeassistant/triggers/state.py",
  numeric_state: "components/homeassistant/triggers/numeric_state.py",
  event: "components/homeassistant/triggers/event.py",
  homeassistant: "components/homeassistant/triggers/homeassistant.py",
  time: "components/homeassistant/triggers/time.py",
  time_pattern: "components/homeassistant/triggers/time_pattern.py",
  template: "components/template/trigger.py",
  mqtt: "components/mqtt/trigger.py",
  webhook: "components/webhook/trigger.py",
  sun: "components/sun/trigger.py",
  zone: "components/zone/trigger.py",
  calendar: "components/calendar/trigger.py",
  tag: "components/tag/trigger.py",
  persistent_notification: "components/persistent_notification/trigger.py",
  conversation: "components/conversation/trigger.py",
  geo_location: "components/geo_location/trigger.py",
};
const NEW_KIND_TRIGGERS = new Set(["sun", "zone", "calendar"]);
const CORE_TRIGGER_HELPER = "helpers/trigger/__init__.py";
const CORE_SCRIPT = "helpers/script.py";
const CORE_SCRIPT_VARIABLES = "helpers/script_variables.py";
const CORE_AUTOMATION = "components/automation/entity.py";
const CORE_SCRIPT_ENTITY = "components/script/entity.py";
const CORE = "core.py";
const CORE_CONSTANTS = "const.py";

/**
 * A table of strings, lists of them, or tables of those, written as an
 * object literal after `const <name>` in TypeScript. Read as JSON, never
 * run: it comes from GitHub.
 */
function objectLiteral(source: string, name: string): any {
  const start = new RegExp(`const ${name}\\b[^=]*=\\s*\\{`).exec(source);
  expect(start, `no ${name}`);

  const open = start.index + start[0].length - 1;
  let depth = 0;
  let end = open;
  for (; end < source.length; end++) {
    if (source[end] === "{") {
      depth++;
    } else if (source[end] === "}" && --depth === 0) {
      break;
    }
  }

  const json = source
    .slice(open, end + 1)
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^(\s*)(\w+):/gm, '$1"$2":')
    .replace(/([{,]\s*)(\w+):/g, '$1"$2":')
    .replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(json);
}

/** A list of strings, written as `const <name> = [...]` in TypeScript. */
function stringList(source: string, name: string): string[] {
  const list = new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`).exec(
    source,
  )?.[1];
  expect(list, `no ${name}`);
  return [...list.matchAll(/"([^"]+)"/g)].map(([, value]) => value);
}

/**
 * The keys of a mapping core builds in Python, read from its source. Only
 * what is literally in the dict, or assigned to it by name. Anything the
 * reader cannot follow lands in `unreadable`, so the check fails on it
 * instead of guessing.
 */
interface PythonMapping {
  keys: Set<string>;
  // Spreads `trigger_data`: the `id`, `idx` and `alias` of every trigger.
  fromTriggerData: boolean;
  unreadable: string[];
}

/** Where the Python string opening at `start` ends. */
function pythonStringEnd(source: string, start: number): number {
  const quote = source[start];
  for (let at = start + 1; at < source.length; at++) {
    if (source[at] === "\\") {
      at++;
    } else if (source[at] === quote) {
      return at;
    }
  }
  return source.length;
}

/** The top-level entries of the Python dict literal opening at `open`. */
function pythonDictEntries(source: string, open: number): string[] {
  const entries: string[] = [];
  let depth = 0;
  let start = open + 1;

  for (let at = open; at < source.length; at++) {
    const char = source[at];
    if (char === '"' || char === "'") {
      at = pythonStringEnd(source, at);
    } else if (char === "#") {
      at = source.indexOf("\n", at);
    } else if ("([{".includes(char)) {
      depth++;
    } else if (")]}".includes(char) && --depth === 0) {
      entries.push(source.slice(start, at));
      break;
    } else if (char === "," && depth === 1) {
      entries.push(source.slice(start, at));
      start = at + 1;
    }
  }

  return entries
    .map((entry) => entry.replace(/^\s*#.*$/gm, "").trim())
    .filter(Boolean);
}

/** Core's string constants, like `ATTR_ENTITY_ID: Final = "entity_id"`. */
function pythonConstants(...sources: string[]): Map<string, string> {
  const constants = new Map<string, string>();
  for (const source of sources) {
    for (const [, name, value] of source.matchAll(
      /^([A-Z][A-Z0-9_]*)(?:: Final(?:\[str\])?)? = "([^"]*)"$/gm,
    )) {
      constants.set(name, value);
    }
  }
  return constants;
}

/**
 * Reads Python mappings of one module. A spread of a name is followed to
 * that name's dict in the same scope; `spreads` names the ones that live
 * elsewhere, like an attribute set from a constructor argument.
 */
class PythonMappings {
  private readonly constants: Map<string, string>;
  private readonly spreads: Record<string, PythonMapping>;

  constructor(
    constants: Map<string, string>,
    spreads: Record<string, PythonMapping> = {},
  ) {
    this.constants = constants;
    this.spreads = spreads;
  }

  /** The dict literal opening at `open` in `scope`. */
  at(scope: string, open: number): PythonMapping {
    const mapping: PythonMapping = {
      keys: new Set(),
      fromTriggerData: false,
      unreadable: [],
    };

    for (const entry of pythonDictEntries(scope, open)) {
      const spread = /^\*\*(.+)$/s.exec(entry)?.[1].trim();
      if (spread !== undefined) {
        const known = this.spreads[spread];
        if (known) {
          this.merge(mapping, known);
        } else if (/\btrigger_data\b/.test(spread)) {
          mapping.fromTriggerData = true;
        } else if (/^\w+$/.test(spread)) {
          this.merge(mapping, this.named(scope, spread));
        } else {
          mapping.unreadable.push(`a spread of ${spread}`);
        }
        continue;
      }

      const key = /^(?:"(\w+)"|'(\w+)'|([A-Z][A-Z0-9_]*))\s*:/.exec(entry);
      const name = key?.[1] ?? key?.[2] ?? this.constants.get(key?.[3] ?? "");
      if (name === undefined) {
        mapping.unreadable.push(`the key of ${entry.split(":")[0]}`);
        continue;
      }
      mapping.keys.add(name);
    }

    return mapping;
  }

  /** The dict after `anchor`, which ends on its opening brace. */
  after(scope: string, anchor: RegExp): PythonMapping {
    const found = anchor.exec(scope);
    if (!found) {
      return {
        keys: new Set(),
        fromTriggerData: false,
        unreadable: [`no ${anchor.source}`],
      };
    }
    return this.at(scope, found.index + found[0].length - 1);
  }

  /**
   * The dict a name holds: its one `name = {...}`, and the keys assigned
   * after, like `data["payload_json"] = ...`.
   */
  named(scope: string, name: string): PythonMapping {
    const made = [
      ...scope.matchAll(new RegExp(`\\b${name}(?:: [^=\\n]+)? = \\{`, "g")),
    ];
    if (made.length !== 1) {
      return {
        keys: new Set(),
        fromTriggerData: false,
        unreadable: [`${name}, made ${made.length} times instead of once`],
      };
    }

    const mapping = this.at(scope, made[0].index + made[0][0].length - 1);
    for (const [, key] of scope.matchAll(
      new RegExp(`\\b${name}\\["(\\w+)"\\] =`, "g"),
    )) {
      mapping.keys.add(key);
    }
    return mapping;
  }

  /**
   * Every mapping handed to the action as `trigger`: `{"trigger": {...}}`
   * or `{"trigger": name}`. Only the ones that spread `trigger_data` are
   * what the action sees. Core builds `trigger` for templates of the
   * trigger's own options too (`for:`, `value_template:`), without it.
   */
  emitted(scope: string): PythonMapping[] {
    const mappings: PythonMapping[] = [];
    for (const found of scope.matchAll(/"trigger": (?:(\{)|(\w+))/g)) {
      const mapping =
        found[1] === undefined
          ? this.named(scope, found[2])
          : this.at(scope, found.index + found[0].length - 1);
      if (mapping.fromTriggerData || mapping.unreadable.length) {
        mappings.push(mapping);
      }
    }
    return mappings;
  }

  private merge(into: PythonMapping, from: PythonMapping) {
    for (const key of from.keys) {
      into.keys.add(key);
    }
    into.fromTriggerData ||= from.fromTriggerData;
    into.unreadable.push(...from.unreadable);
  }
}

/** The body of a Python class: up to the next class at the top level. */
function pythonClass(source: string, name: string): string | undefined {
  const start = source.indexOf(`\nclass ${name}(`);
  if (start === -1) {
    return undefined;
  }
  const end = source.indexOf("\nclass ", start + 1);
  return source.slice(start, end === -1 ? undefined : end);
}

/**
 * What a trigger of the new kind hands its action runner, read from the
 * class `trigger: <type>` runs (the `"_"` of its `TRIGGERS`). Core adds
 * the common fields, `platform` and `description` to it.
 */
const NEW_KIND_PAYLOADS: Record<
  string,
  (
    source: string,
    trigger: string,
    constants: Map<string, string>,
  ) => PythonMapping
> = {
  sun: (_source, trigger, constants) =>
    new PythonMappings(constants).after(
      trigger,
      /def _action_payload\(self\)[^:]*:\s*(?:"""[\s\S]*?"""\s*)?return \{/,
    ),
  zone: (_source, trigger, constants) =>
    new PythonMappings(constants).after(trigger, /run_action\(\s*\{/),
  // The listener spreads what it was given; the trigger gives it its own
  // `trigger_data`.
  calendar: (source, trigger, constants) => {
    const handed =
      /CalendarEventListener\(\s*self\._hass,\s*run_action,\s*trigger_data,/.test(
        trigger,
      ) && /self\._trigger_payload = trigger_payload\b/.test(source)
        ? new PythonMappings(constants).named(trigger, "trigger_data")
        : {
            keys: new Set<string>(),
            fromTriggerData: false,
            unreadable: ["what the trigger hands CalendarEventListener"],
          };
    return new PythonMappings(constants, {
      "self._trigger_payload": handed,
    }).after(source, /\bpayload = \{/);
  },
};

/** `PLAIN_YAML_NODES` of action-help.ts. */
function spookPlainYamlNodes(): Set<string> {
  const source = readFileSync(SPOOK_ACTION_HELP, "utf8");
  const list =
    /^export const PLAIN_YAML_NODES = new Set\(\[([\s\S]*?)^\]\);/m.exec(
      source,
    )?.[1];
  expect(list, "no PLAIN_YAML_NODES in action-help.ts");
  return new Set([...list.matchAll(/"([^"]+)"/g)].map(([, name]) => name));
}

// What Home Assistant lets the user pick in their profile, over the default
// theme. Spook leaves those to the page, unless the picked theme sets them.
const USER_COLORS = new Set([
  "primary-color",
  "rgb-primary-color",
  "accent-color",
  "rgb-accent-color",
  "text-primary-color",
]);

/** The `"name": "value"` pairs of one of Spook's tables, by its name. */
function spookTable(name: string): Map<string, string> {
  const source = readFileSync(SPOOK_THEME, "utf8");
  const block = new RegExp(
    `^const ${name}: EditorStyles = \\{\\n([\\s\\S]*?)^\\};`,
    "m",
  ).exec(source)?.[1];
  expect(block, `no ${name} in theme.ts`);
  return new Map(
    [...block.matchAll(/^ {2}"([\w-]+)": "([^"]+)",/gm)].map(
      ([, key, value]) => [key, value],
    ),
  );
}

/** The variables Spook starts from: `EDITOR_VARIABLES` of theme.ts. */
function spookEditorVariables(): string[] {
  const source = readFileSync(SPOOK_THEME, "utf8");
  const list = /^const EDITOR_VARIABLES = \[([\s\S]*?)^\];/m.exec(source)?.[1];
  expect(list, "no EDITOR_VARIABLES in theme.ts");
  return [...list.matchAll(/"([\w-]+)"/g)].map(([, name]) => name);
}

/**
 * The names of the variables, and of what their values lean on in any of
 * the maps, as deep as it goes. In any: an alias of light can meet a token
 * that dark points elsewhere, and Spook needs both values of it.
 */
function reachable(maps: Map<string, string>[], start: string[]): Set<string> {
  const found = new Set<string>();
  const waiting = [...start];
  while (waiting.length) {
    const name = waiting.pop()!;
    const values = maps
      .map((variables) => variables.get(name))
      .filter((value) => value !== undefined);
    if (found.has(name) || !values.length) {
      continue;
    }

    found.add(name);
    for (const value of values) {
      for (const [, referenced] of value.matchAll(/var\(\s*--([\w-]+)/g)) {
        waiting.push(referenced);
      }
    }
  }
  return found;
}

/** The entries of the map for those names. */
function only(
  variables: Map<string, string>,
  names: Set<string>,
): Map<string, string> {
  return new Map([...variables].filter(([name]) => names.has(name)));
}

/** What differs between two tables, one line each. */
function differences(
  table: string,
  spook: Map<string, string>,
  homeAssistant: Map<string, string | undefined>,
): string[] {
  const names = new Set([...spook.keys(), ...homeAssistant.keys()]);
  return [...names]
    .filter(
      (name) =>
        spook.get(name)?.toLowerCase() !==
        homeAssistant.get(name)?.toLowerCase(),
    )
    .map(
      (name) =>
        `${table} --${name}: Spook has ${spook.get(name)}, Home Assistant ${homeAssistant.get(name)}`,
    );
}

/** The custom properties of a `css` block the frontend exports, by name. */
async function cssVariables(
  path: string,
  name: string,
): Promise<Map<string, string>> {
  const source = await frontendFile(path);
  const start = source.indexOf(`export const ${name} = css\``);
  expect(start !== -1, `${path} has no ${name}`);
  const block = source.slice(start, source.indexOf("`;", start));
  return new Map(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [
      key,
      value.trim(),
    ]),
  );
}

/** The fallback a `var(--name, fallback)` of the editor's styles gives. */
function editorFallback(source: string, name: string): string | undefined {
  const fallback = new RegExp(
    `var\\(--${name},\\s*(var\\(--[\\w-]+(?:,[^)]*)?\\)|[^)]+)\\)`,
  ).exec(source)?.[1];
  // Only the variable of a nested fallback: its own fallback is for a page
  // that lacks it, and Spook sets it.
  return fallback?.replace(/^var\((--[\w-]+),[^)]*\)$/, "var($1)");
}

function expect(condition: unknown, failure: string): asserts condition {
  if (!condition) {
    throw new Error(failure);
  }
}

/**
 * The body of a class member, by its name. Home Assistant's source is
 * formatted by Prettier: a member starts on two spaces and ends on a line
 * with a closing brace on two spaces.
 */
function member(source: string, name: string): string | undefined {
  const start = new RegExp(
    `^ {2}(?:(?:public|private|protected|override|async|static) )*${name}\\(`,
    "m",
  ).exec(source);
  if (!start) {
    return undefined;
  }
  const end = source.indexOf("\n  }\n", start.index);
  return end === -1 ? undefined : source.slice(start.index, end);
}

/** What a module re-exports from a package: `export { a, b } from "x"`. */
function reExports(source: string, from: string): string[] {
  const names: string[] = [];
  const pattern = /export\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g;
  for (const [, list, module] of source.matchAll(pattern)) {
    if (module === from) {
      names.push(...list.split(",").map((name) => name.trim()));
    }
  }
  return names;
}

/**
 * The CodeMirror packages at the versions the frontend pins, installed into
 * a temporary directory and loaded the way a bundler would: one copy of
 * each, ES modules all of them. Two copies of `@codemirror/state` refuse
 * each other, exactly like in the browser.
 */
async function loadCodeMirror(): Promise<LoadedCodeMirror> {
  const manifest = JSON.parse(await frontendFile("package.json"));
  const pinned = CODEMIRROR_PACKAGES.map((name) => {
    const version = manifest.dependencies?.[name];
    expect(version, `package.json pins no ${name}`);
    return { name, version };
  });

  const directory = mkdtempSync(join(tmpdir(), "spook-code-editor-"));
  try {
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        directory,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        "--silent",
        ...pinned.map(({ name, version }) => `${name}@${version}`),
      ],
      { stdio: "inherit" },
    );

    // A version range would install something else than the frontend ships.
    for (const { name, version } of pinned) {
      const installed = JSON.parse(
        readFileSync(
          join(directory, "node_modules", name, "package.json"),
          "utf8",
        ),
      ).version;
      expect(
        installed === version,
        `${name}: pinned ${version}, installed ${installed}`,
      );
      console.log(`${name} ${installed}`);
    }

    const entry = join(directory, "entry.mjs");
    writeFileSync(
      entry,
      CODEMIRROR_PACKAGES.map(
        (name, index) => `export * as package${index} from "${name}";`,
      ).join("\n"),
    );
    const loaded = await import(pathToFileURL(entry).href);
    return {
      packages: Object.fromEntries(
        CODEMIRROR_PACKAGES.map((name, index) => [
          name,
          loaded[`package${index}`],
        ]),
      ),
      lintTypes: readFileSync(
        join(directory, "node_modules/@codemirror/lint/dist/index.d.ts"),
        "utf8",
      ),
      viewSource: readFileSync(
        join(directory, "node_modules/@codemirror/view/dist/index.js"),
        "utf8",
      ),
      lintSource: readFileSync(
        join(directory, "node_modules/@codemirror/lint/dist/index.js"),
        "utf8",
      ),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let codemirror: Promise<LoadedCodeMirror> | undefined;
const loadOnce = () => (codemirror ??= loadCodeMirror());
const pkg = async (name: string) => (await loadOnce()).packages[name];

// Spook's own module for decorations, run against the CodeMirror the
// frontend pins. It imports nothing, so Node.js runs it as it is.
const spookDecorations = () =>
  import(
    new URL("../dashboard/src/code-editor/decorations.ts", import.meta.url).href
  );

/**
 * An editor view without a browser: the class and the state of one, and a
 * dispatch that applies to that state. Enough for what Spook reads off a
 * view to find its classes and keep its decorations.
 */
function fakeView(EditorView: any, EditorState: any, doc = "") {
  const view = Object.create(EditorView.prototype);
  Object.defineProperty(view, "state", {
    value: EditorState.create({ doc }),
    writable: true,
  });
  view.dispatch = (...specs: any[]) => {
    view.state = view.state.update(...specs).state;
  };
  return view;
}

const CHECKS: Check[] = [
  // Home Assistant's code editor: src/components/ha-code-editor.ts.
  {
    what: "`ha-code-editor` is a custom element with an `update` method",
    why: "Spook waits for the tag and wraps `update` of its class: that is the hook.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        source.includes('@customElement("ha-code-editor")'),
        'no @customElement("ha-code-editor")',
      );
      expect(member(source, "update"), "no update() on the class");
    },
  },
  {
    what: "`codemirror` is the editor's public `EditorView`",
    why: "Spook reads the view from it, and everything of CodeMirror it needs from the view.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /^ {2}public codemirror\??: EditorView;/m.test(source),
        "no `public codemirror?: EditorView`",
      );
    },
  },
  {
    what: "`_loadedCodeMirror` holds `src/resources/codemirror`",
    why: "`setDiagnostics` is only reachable through this private field.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /\bthis\._loadedCodeMirror \?\?= await import\("\.\.\/resources\/codemirror"\)/.test(
          source,
        ),
        "`_loadedCodeMirror` is no longer the import of ../resources/codemirror",
      );
    },
  },
  {
    what: "`mode` and `readOnly` are properties of the editor",
    why: "Spook hints only in an editor in `yaml` or `jinja2` mode that can be edited.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(/^ {2}@property\(\) public mode\b/m.test(source), "no `mode`");
      expect(
        /^ {2}@property\([^)]*\) public readOnly\b/m.test(source),
        "no `readOnly`",
      );
    },
  },
  {
    what: "`toolbarItems` and `hasToolbar` are properties, and the page's items go on the toolbar",
    why: "Spook's Format and Problems buttons are items of `toolbarItems`. Read once, on each update, and the buttons would not show.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /^ {2}public toolbarItems\?: \(HaIconButtonToolbarItem \| string\)\[\];/m.test(
          source,
        ),
        "no `toolbarItems?: (HaIconButtonToolbarItem | string)[]`",
      );
      expect(
        /^ {2}public hasToolbar = true;/m.test(source),
        "no `hasToolbar`, on by default",
      );
      const buttons = member(source, "_updateToolbarButtons");
      expect(
        buttons?.includes("...(this.toolbarItems ?? [])"),
        "`_updateToolbarButtons` no longer puts `toolbarItems` on the toolbar",
      );
      expect(
        /changedProps\.has\("toolbarItems"\)/.test(source),
        "a change of `toolbarItems` no longer redraws the toolbar",
      );
    },
  },
  {
    what: "`setYamlError` sets its diagnostic with `setDiagnostics`",
    why: "Spook keeps what others set with `setDiagnostics` next to its own. Another way, and Spook would wipe the YAML error.",
    async check() {
      const body = member(await frontendFile(EDITOR), "setYamlError");
      expect(body, "no setYamlError()");
      expect(
        /\bthis\._loadedCodeMirror\.setDiagnostics\(/.test(body),
        "setYamlError() no longer calls setDiagnostics()",
      );
    },
  },
  {
    what: "The editor binds `lintKeymap` of its own CodeMirror",
    why: "The Problems button opens the lint panel with the command of that keymap. Without it bound, the editor has no lint panel to open.",
    async check() {
      expect(
        /\.\.\.this\._loadedCodeMirror\.lintKeymap\b/.test(
          await frontendFile(EDITOR),
        ),
        "the keymap of the editor no longer has `lintKeymap`",
      );
    },
  },
  {
    what: "The editor has no CodeMirror `linter`",
    why: "A linter replaces every diagnostic on each run, Spook's too. Spook would need another way in.",
    async check() {
      for (const path of [EDITOR, RESOURCES]) {
        expect(
          !/\blinter\(/.test(await frontendFile(path)),
          `${path} uses linter()`,
        );
      }
    },
  },
  {
    what: "`autocompletion` gets core's completion sources as `override`",
    why: "Spook's completions are to go into that array, next to core's.",
    async check() {
      expect(
        /autocompletion\(\{\s*override: /.test(await frontendFile(EDITOR)),
        "no autocompletion({ override: ... })",
      );
    },
  },

  {
    what: "The editor keeps CodeMirror's `history` of its own CodeMirror",
    why: "Spook's Replace buttons put their text in with one change, so that one undo takes it back. Without the history, a replacement cannot be undone.",
    async check() {
      const source = await frontendFile(EDITOR);
      expect(
        /\bthis\._loadedCodeMirror\.history\(\)/.test(source),
        "the editor no longer has `history()`",
      );
      expect(
        /\.\.\.this\._loadedCodeMirror\.historyKeymap\b/.test(source),
        "the keymap of the editor no longer has `historyKeymap`",
      );
    },
  },

  {
    what: "A pick of the colour picker, followed by a select, is an undo step of its own",
    why: "Spook writes a pick with one change, then sets the selection again: typing right after it joins the pick in one undo step otherwise, and one undo takes both. The editor's CodeMirror hands no `isolateHistory` over to Spook.",
    async check() {
      const { EditorState, Transaction } = await pkg("@codemirror/state");
      const { history, undo } = await pkg("@codemirror/commands");
      const time = Date.now();

      const undoneTo = (selectAfterPick: boolean, typeAfter: boolean) => {
        let state = EditorState.create({
          doc: "color: amber",
          extensions: [history()],
        });
        // All of it at once: well within the time typing joins a step.
        const apply = (spec: object) => {
          state = state.update({
            ...spec,
            annotations: Transaction.time.of(time),
          }).state;
        };
        apply({
          changes: { from: 7, to: 12, insert: "teal" },
          userEvent: "input.complete",
        });
        if (selectAfterPick) {
          apply({ selection: state.selection, userEvent: "select" });
        }
        if (typeAfter) {
          apply({
            changes: { from: 11, insert: "x" },
            selection: { anchor: 12 },
            userEvent: "input.type",
          });
        }
        undo({
          state,
          dispatch: (transaction: any) => {
            state = transaction.state;
          },
        });
        return state.doc.toString();
      };

      expect(
        undoneTo(true, true) === "color: teal",
        "an undo of typing right after a pick takes the pick along",
      );
      expect(
        undoneTo(true, false) === "color: amber",
        "one undo no longer takes a pick back",
      );
      // Without the select, the typing joins the pick: what the select is for.
      expect(
        undoneTo(false, true) === "color: amber",
        "typing right after a pick no longer joins it: the select after a pick may go",
      );
    },
  },

  {
    what: "The editor shows the `info` of a completion when it is a function",
    why: "Spook's completions explain an action or a field in the info of the completion, made when it is shown.",
    async check() {
      // An arrow function in a field, not a method: up to its `};`.
      const source = await frontendFile(EDITOR);
      const start = source.indexOf("  private _getCompletionInfo = (");
      expect(start !== -1, "no _getCompletionInfo");
      const body = source.slice(start, source.indexOf("\n  };\n", start));
      expect(
        /typeof completion\.info === "function"/.test(body) &&
          /completion\.info\(completion\)/.test(body),
        "_getCompletionInfo no longer calls a function `info`",
      );
    },
  },

  // What the editor loads: src/resources/codemirror.ts.
  {
    what: "`setDiagnostics` is exported, from `@codemirror/lint`",
    why: "Spook sends its diagnostics with it, and tells Home Assistant's apart by its effect.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/lint",
      );
      expect(
        names.includes("setDiagnostics"),
        "setDiagnostics is not exported",
      );
    },
  },
  {
    what: "`lintGutter` is exported, from `@codemirror/lint`",
    why: "Home Assistant exports no `gutter()` and no `GutterMarker`: Spook finds both through the column of the lint, for the marks of live conditions. See `findGutterKit` in `decorations.ts`.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/lint",
      );
      expect(names.includes("lintGutter"), "lintGutter is not exported");
    },
  },
  {
    what: "`lintKeymap` is exported, from `@codemirror/lint`",
    why: "`openLintPanel` is not exported: the Problems button takes it from that keymap.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/lint",
      );
      expect(names.includes("lintKeymap"), "lintKeymap is not exported");
    },
  },
  {
    what: "`autocompletion` is exported, from `@codemirror/autocomplete`",
    why: "Spook's completions ride on the editor's own autocompletion.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/autocomplete",
      );
      expect(
        names.includes("autocompletion"),
        "autocompletion is not exported",
      );
    },
  },
  {
    what: "`hoverTooltip` is exported, from `@codemirror/view`",
    why: "Spook's hover on actions and fields is a `hoverTooltip` of its own.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/view",
      );
      expect(names.includes("hoverTooltip"), "hoverTooltip is not exported");
    },
  },
  {
    what: "`highlightActiveLine` is exported, from `@codemirror/view`",
    why: "Spook takes `ViewPlugin`, for decorations of only the lines on screen, from the plugin it hands out: see `decorations.ts`.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/view",
      );
      expect(
        names.includes("highlightActiveLine"),
        "highlightActiveLine is not exported",
      );
    },
  },
  {
    what: "`syntaxTree` is exported, from `@codemirror/language`",
    why: "Spook asks the syntax tree whether a place is plain YAML before it offers anything there.",
    async check() {
      const names = reExports(
        await frontendFile(RESOURCES),
        "@codemirror/language",
      );
      expect(names.includes("syntaxTree"), "syntaxTree is not exported");
    },
  },
  {
    what: "The `yaml` mode is `jinja({ base: yaml() })`",
    why: "Spook reads the syntax tree of that mix, by the names of its nodes. Another language, and those names mean nothing.",
    async check() {
      const source = await frontendFile(RESOURCES);
      expect(
        /const _yamlWithJinja = jinja\(\{ base: yaml\(\) \}\);/.test(source),
        "no `jinja({ base: yaml() })`",
      );
      expect(
        /^ {2}yaml: _yamlWithJinja,$/m.test(source),
        "the yaml mode is no longer `_yamlWithJinja`",
      );
    },
  },
  {
    what: "The editor modes are still called `yaml` and `jinja2`",
    why: "Spook reads the mode by those names.",
    async check() {
      const langs = /export const langs = \{([^}]*)\}/.exec(
        await frontendFile(RESOURCES),
      )?.[1];
      expect(langs, "no `langs`");
      expect(/\byaml\b:/.test(langs), "no yaml mode");
      expect(/\bjinja2\b:/.test(langs), "no jinja2 mode");
    },
  },

  // The rest of the frontend.
  {
    what: "`home-assistant` is a custom element with a public `hass`",
    why: "Spook takes `hass` from it, for the domains and its strings.",
    async check() {
      const layout = await frontendFile("src/layouts/home-assistant.ts");
      expect(
        layout.includes('@customElement("home-assistant")'),
        'no @customElement("home-assistant")',
      );

      // The property comes from the base class, through the mixins of
      // `HassElement`.
      expect(
        /\bextends\b[^{]*\bHassElement\b/.test(layout),
        "`home-assistant` no longer extends HassElement",
      );
      expect(
        /\bextends\s+ext\(HassBaseEl\b/.test(
          await frontendFile("src/state/hass-element.ts"),
        ),
        "HassElement no longer builds on HassBaseEl",
      );
      expect(
        /^ {2}@property\(\{ attribute: false \}\) public hass\?: HomeAssistant;/m.test(
          await frontendFile("src/state/hass-base-mixin.ts"),
        ),
        "HassBaseEl has no `public hass?: HomeAssistant`",
      );
    },
  },
  {
    what: "The frontend renders templates with `render_template`, and can ask it `strict` and `report_errors`",
    why: "Spook's hover over `{{ ... }}` renders it with that command, strict, and reads its errors. A frontend that stopped using it is a sign core changed it.",
    async check() {
      const source = await frontendFile("src/data/ws-templates.ts");
      expect(
        /type: "render_template"/.test(source),
        "subscribeRenderTemplate no longer sends `render_template`",
      );
      expect(/\bstrict\?: boolean;/.test(source), "no `strict` parameter");
      expect(
        /\breport_errors\?: boolean;/.test(source),
        "no `report_errors` parameter",
      );
      expect(
        /\berror: string;\s*level: "ERROR" \| "WARNING";/.test(source),
        "an error of a render no longer comes as `error` and `level`",
      );
    },
  },

  {
    what: "The code editor does nothing on a select itself, and adds a cursor on Mod",
    why: "Spook takes a Ctrl select (Cmd on macOS) on an entity ID or a script to open it. Once Home Assistant does something with that select itself, the two fight over it.",
    async check() {
      for (const path of [EDITOR, RESOURCES]) {
        expect(
          !/\bdomEventHandlers\b|\bclickAddsSelectionRange\b|"mousedown"/.test(
            await frontendFile(path),
          ),
          `${path} handles a select itself now`,
        );
      }
      expect(
        /EditorState\.allowMultipleSelections\.of\(true\)/.test(
          await frontendFile(EDITOR),
        ),
        "the editor no longer allows more cursors",
      );
    },
  },
  {
    what: "The hover of the code editor shows an entity's name and state only in a template",
    why: "Spook's hover on an entity ID says only where X-ray finds it, never the name and state again. Once Home Assistant says where an entity is used, or hovers YAML values too, Spook's card is to change.",
    async check() {
      const source = await frontendFile(JINJA_COMPLETIONS);
      expect(
        /if \(node\.name !== "StringLiteral"\) return null;/.test(source),
        "the hover of an entity ID is no longer only on a string of a template",
      );
      expect(
        !/xray|used_by|usage/i.test(source),
        "the hover says something about where things are used now",
      );
    },
  },
  {
    what: "`home-assistant` opens the more-info dialog on `hass-more-info`, fired from anywhere",
    why: "Spook opens an entity's more-info dialog by firing that event from the code editor, bubbling and composed, the way the frontend's `fireEvent` does.",
    async check() {
      const mixin = await frontendFile("src/state/more-info-mixin.ts");
      expect(
        /this\.addEventListener\("hass-more-info", \(ev\) =>\s*this\._handleMoreInfo\(ev\)\s*\);/.test(
          mixin,
        ),
        "`home-assistant` no longer listens to hass-more-info",
      );
      expect(
        /entityId: ev\.detail\.entityId,/.test(mixin),
        "the dialog no longer reads `entityId` of the event",
      );
      const fire = await frontendFile("src/common/dom/fire_event.ts");
      expect(
        /bubbles: options\.bubbles === undefined \? true/.test(fire) &&
          /composed: options\.composed === undefined \? true/.test(fire),
        "fireEvent no longer bubbles and composes by default",
      );
    },
  },
  {
    what: "A select on a link of the same origin goes through the frontend's `navigate`",
    why: "Spook goes to a script's editor, and X-ray links to its page, by a select on a link. Home Assistant catches it on the window and hands it to `navigate`, which asks first when a page has unsaved changes.",
    async check() {
      expect(
        /window\.addEventListener\("click", \(ev\) => \{\s*const href = isNavigationClick\(ev\);\s*if \(href\) \{\s*navigate\(href\);/.test(
          await frontendFile("src/layouts/home-assistant.ts"),
        ),
        "`home-assistant` no longer hands a select on a link to navigate",
      );
      expect(
        /\.composedPath\(\)\s*\.find\(\(n\) => \(n as HTMLElement\)\.tagName === "A"\)/.test(
          await frontendFile("src/common/dom/is-navigation-click.ts"),
        ),
        "isNavigationClick no longer finds the link through shadow roots",
      );
      expect(
        /ensureUnsavedChangesConfirmed\(\)/.test(
          await frontendFile("src/common/navigate.ts"),
        ),
        "navigate no longer asks about unsaved changes: a link is no better than pushState then",
      );
    },
  },
  {
    what: "A script's editor is `/config/script/edit/<unique_id>`, and the registry hands out `unique_id`",
    why: "Spook opens a script's editor at that address. For the script an action names, the key is in the action; for an entity ID, Spook asks `config/entity_registry/get`, like the frontend does.",
    async check() {
      expect(
        /navigate\(`\/config\/script\/edit\/\$\{entry\.unique_id\}`\)/.test(
          await frontendFile("src/panels/config/script/ha-script-picker.ts"),
        ),
        "the script picker no longer opens /config/script/edit/<unique_id>",
      );
      const registry = await frontendFile("src/data/entity/entity_registry.ts");
      expect(
        /type: "config\/entity_registry\/get",/.test(registry),
        "the frontend no longer asks config/entity_registry/get",
      );
      expect(
        /^ {2}unique_id: string;/m.test(registry),
        "an entry of the entity registry has no unique_id",
      );
    },
  },

  // The colours of the editor: src/resources/theme/.
  {
    what: "The editor still reads every colour Spook sets for its theme and mode",
    why: "Spook colours the editor alone by setting those custom properties on it. One the editor no longer reads, and that colour stays the page's.",
    async check() {
      const sources = (
        await Promise.all([EDITOR, RESOURCES, STYLES].map(frontendFile))
      ).join("\n");
      for (const name of spookEditorVariables()) {
        expect(
          sources.includes(`var(--${name}`),
          `the editor no longer reads --${name}`,
        );
      }
    },
  },
  {
    what: "Spook's tables of the default theme for the editor match Home Assistant's, light, dark and fallbacks",
    why: "With another mode or theme picked for the editor, Spook sets Home Assistant's default colours itself, aliases and all. A colour or alias Home Assistant changed would make the editor look off, or ignore a theme.",
    async check() {
      // What the stylesheet gives every page, and what `darkColorVariables`
      // of `color/index.ts` lays over it for dark, in that order.
      const light = new Map([
        ...(await cssVariables(CORE_COLORS, "coreColorStyles")),
        ...(await cssVariables(SEMANTIC_COLORS, "semanticColorStyles")),
        ...(await cssVariables(COLORS, "colorStyles")),
      ]);
      const darkRules = new Map([
        ...(await cssVariables(COLORS, "darkColorStyles")),
        ...(await cssVariables(SEMANTIC_COLORS, "darkSemanticColorStyles")),
      ]);
      const start = spookEditorVariables().filter(
        (name) => !USER_COLORS.has(name),
      );

      // Both tables hold every name the editor reaches in either mode, with
      // its value of that mode: none sparse enough for a light value to
      // survive in dark.
      const names = reachable([light, darkRules], start);
      const expectedLight = only(light, names);
      const expectedDark = only(darkRules, names);
      const resources = await frontendFile(RESOURCES);
      const expectedFallbacks = new Map(
        start
          .filter((name) => !light.has(name))
          .map((name) => [name, editorFallback(resources, name)]),
      );

      const wrong = [
        ...differences("light", spookTable("DEFAULT_LIGHT"), expectedLight),
        ...differences("dark", spookTable("DEFAULT_DARK"), expectedDark),
        ...differences(
          "fallback",
          spookTable("EDITOR_FALLBACKS"),
          expectedFallbacks,
        ),
      ];
      expect(!wrong.length, wrong.join("\n   "));
    },
  },

  // CodeMirror, at the versions the frontend pins, running.
  {
    what: "`EditorView.scrollIntoView` makes a `StateEffect`, `EditorView.updateListener` is there",
    why: "Spook gets `StateEffect.appendConfig` that way, Home Assistant does not export it, and listens to every update.",
    async check() {
      const { EditorView } = await pkg("@codemirror/view");
      const { StateEffect } = await pkg("@codemirror/state");
      expect(
        EditorView.scrollIntoView(0).constructor === StateEffect,
        "scrollIntoView() is no StateEffect",
      );
      expect(
        typeof StateEffect.appendConfig?.of === "function",
        "no StateEffect.appendConfig",
      );
      expect(
        typeof EditorView.updateListener?.of === "function",
        "no EditorView.updateListener",
      );
    },
  },
  {
    what: "A Mod select adds a cursor, and a handler of `EditorView.domEventHandlers` that takes it runs first",
    why: "Spook opens what an entity ID or a script names on Ctrl select (Cmd on macOS), by a `mousedown` handler of its own. It takes the select only there: CodeMirror then adds no cursor. Everywhere else CodeMirror adds one, on the same keys Spook reads.",
    async check() {
      const { EditorView } = await pkg("@codemirror/view");
      expect(
        typeof EditorView.domEventHandlers === "function",
        "no EditorView.domEventHandlers",
      );

      const source = (await loadOnce()).viewSource;
      expect(
        /facet\[0\]\(event\) : browser\.mac \? event\.metaKey : event\.ctrlKey;/.test(
          source,
        ),
        "a select no longer adds a cursor on Cmd on macOS and Ctrl elsewhere",
      );
      expect(
        /mac: ios \|\| \/\*@__PURE__\*\/\/Mac\/\.test\(nav\.platform\)/.test(
          source,
        ),
        "CodeMirror no longer tells macOS by `/Mac/` in the platform, and iOS",
      );

      // The handlers of extensions first, the editor's own after them,
      // and one that returns true ends it.
      const compute =
        /function computeHandlers\(plugins\) \{([\s\S]*?)\n\}/.exec(
          source,
        )?.[1];
      expect(compute, "no computeHandlers");
      const extensionsAt = compute.indexOf("spec.plugin.domEventHandlers");
      const ownAt = compute.indexOf("for (let type in handlers)");
      expect(
        extensionsAt >= 0 && ownAt >= 0 && extensionsAt < ownAt,
        "the editor's own handlers no longer come after those of extensions",
      );
      expect(
        /if \(handler\(this\.view, event\)\) \{\s*event\.preventDefault\(\);\s*break;/.test(
          source,
        ),
        "a handler that returns true no longer ends the handling",
      );
    },
  },
  {
    what: "The first effect of `setDiagnostics` carries the list as it was given, and its `type`",
    why: "Spook picks Home Assistant's diagnostics out of that effect, to keep them. It tells that effect apart by its `type`, a field of CodeMirror's own: without it, Spook stays out.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { setDiagnostics, setDiagnosticsEffect } =
        await pkg("@codemirror/lint");
      const list = [{ from: 0, to: 1, severity: "error", message: "x" }];
      const [first] = setDiagnostics(
        EditorState.create({ doc: "x" }),
        list,
      ).effects;
      expect(
        first?.is(setDiagnosticsEffect),
        "the first effect is another one",
      );
      expect(first.value === list, "the effect holds another list");
      expect(
        first.type === setDiagnosticsEffect && first.is(first.type),
        "the effect no longer has its type in `.type`",
      );
    },
  },
  {
    what: "On a state without lint, `setDiagnostics` appends the lint extension, its state field first",
    why: "Spook reads the diagnostics already in an editor from that field: `forEachDiagnostic` is not exported.",
    async check() {
      const { EditorState, StateEffect, StateField } =
        await pkg("@codemirror/state");
      const { setDiagnostics } = await pkg("@codemirror/lint");
      const appended = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value;
      expect(appended, "no appendConfig effect");
      expect(
        appended[0] instanceof StateField,
        "the first part is no StateField",
      );
    },
  },
  {
    what: "The lint field holds decorations with `spec.diagnostics`, the same objects",
    why: "Spook puts a diagnostic cut in pieces back together by its object, and its range from the pieces.",
    async check() {
      const { EditorState, StateEffect } = await pkg("@codemirror/state");
      const { setDiagnostics } = await pkg("@codemirror/lint");

      // Two that overlap, so the first is cut in pieces.
      const wide = { from: 0, to: 10, severity: "error", message: "wide" };
      const narrow = { from: 3, to: 5, severity: "info", message: "narrow" };
      let state = EditorState.create({ doc: "0123456789" });
      state = state.update(setDiagnostics(state, [wide, narrow])).state;

      const field = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value?.[0];
      const held = field && state.field(field, false)?.diagnostics;
      expect(typeof held?.between === "function", "no `diagnostics` range set");

      // The way `diagnosticsInEditor` in enrich.ts reads them.
      const found = new Map<object, { from: number; to: number }>();
      held.between(
        0,
        state.doc.length,
        (from: number, to: number, decoration: any) => {
          for (const diagnostic of decoration.spec?.diagnostics ?? []) {
            const seen = found.get(diagnostic);
            found.set(diagnostic, {
              from: Math.min(from, seen?.from ?? from),
              to: Math.max(to, seen?.to ?? to),
            });
          }
        },
      );
      for (const diagnostic of [wide, narrow]) {
        const range = found.get(diagnostic);
        expect(range, `"${diagnostic.message}" is not in spec.diagnostics`);
        expect(
          range.from === diagnostic.from && range.to === diagnostic.to,
          `"${diagnostic.message}" reads back as ${range.from} to ${range.to}`,
        );
      }
    },
  },
  {
    what: "Spook finds `Decoration`, `WidgetType`, `StateField` and `ViewPlugin` of the editor's CodeMirror",
    why: "Home Assistant exports none of them. Spook finds them through `setDiagnostics` on a blank state, where a diagnostic without length is a `Decoration.widget` of a `WidgetType` in the lint field, and through the plugin `highlightActiveLine` hands out. Without them, Spook draws nothing on the lines: see `decorations.ts`.",
    async check() {
      const { EditorState, StateEffect, StateField } =
        await pkg("@codemirror/state");
      const {
        Decoration,
        EditorView,
        ViewPlugin,
        WidgetType,
        highlightActiveLine,
      } = await pkg("@codemirror/view");
      const { setDiagnostics } = await pkg("@codemirror/lint");
      const { findDecorationKit } = await spookDecorations();

      const kit = findDecorationKit(fakeView(EditorView, EditorState), {
        setDiagnostics,
        highlightActiveLine,
      });
      expect(kit, "Spook finds no kit");
      const wrong = Object.entries({
        Decoration,
        WidgetType,
        StateField,
        StateEffect,
        EditorView,
        ViewPlugin,
      })
        .filter(([name, found]) => kit[name] !== found)
        .map(([name]) => `${name} is another class`);
      expect(!wrong.length, wrong.join("\n   "));
    },
  },
  {
    what: "A layer of Spook's decorations is drawn by the editor, moves with an edit, and is replaced",
    why: "Spook's marks on the lines live in a state field of its own, provided to `EditorView.decorations`: CodeMirror moves them along with every edit, and Spook replaces them with an effect when what it knows changes.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { EditorView, highlightActiveLine } = await pkg("@codemirror/view");
      const { setDiagnostics } = await pkg("@codemirror/lint");
      const { inlay, installDecorationLayer } = await spookDecorations();

      const view = fakeView(EditorView, EditorState, "light.kitchen");
      const layer = installDecorationLayer(
        view,
        { setDiagnostics, highlightActiveLine },
        { ".spook-x": { color: "red" } },
      );
      expect(layer, "no layer");

      const { Decoration } = layer.kit;
      const drawn = () => {
        const found: string[] = [];
        for (const source of view.state.facet(EditorView.decorations)) {
          const set = typeof source === "function" ? source(view) : source;
          set.between(
            0,
            view.state.doc.length,
            (from: number, to: number, value: any) => {
              found.push(`${value.spec.class ?? "widget"} ${from}-${to}`);
            },
          );
        }
        return found.sort().join(", ");
      };

      layer.set([
        Decoration.widget({
          widget: inlay(layer.kit, "Kitchen", "spook-inlay"),
          side: 1,
        }).range(13),
        Decoration.mark({ class: "spook-mark" }).range(0, 13),
        Decoration.line({ class: "spook-line" }).range(0),
      ]);
      expect(
        drawn() === "spook-line 0-0, spook-mark 0-13, widget 13-13",
        `drawn: ${drawn()}`,
      );

      view.dispatch({ changes: { from: 0, insert: "- " } });
      expect(
        drawn() === "spook-line 0-0, spook-mark 2-15, widget 15-15",
        `after an edit: ${drawn()}`,
      );

      layer.clear();
      expect(drawn() === "", `after clear: ${drawn()}`);
    },
  },
  {
    what: "Spook finds `GutterMarker`, `RangeSet` and the facet of the gutter's columns through `lintGutter()`",
    why: "The column of the lint is made by `gutter()`: a value of `activeGutters` with every default `gutter()` fills in, which holds a `GutterMarker` for a diagnostic. Spook's own column for the marks of live conditions is made of those. Without them, no condition is live: see `decorations.ts`.",
    async check() {
      const { EditorState, RangeSet } = await pkg("@codemirror/state");
      const { EditorView, GutterMarker, gutter, highlightActiveLine } =
        await pkg("@codemirror/view");
      const { lintGutter, setDiagnostics } = await pkg("@codemirror/lint");
      const { findGutterKit } = await spookDecorations();

      const kit = findGutterKit(fakeView(EditorView, EditorState), {
        setDiagnostics,
        highlightActiveLine,
        lintGutter,
      });
      expect(kit, "Spook finds no gutter kit");

      // What `gutter()` makes, to hold Spook's findings against.
      const made = gutter({}).flat(Infinity);
      const provider = made.find((item: any) => item?.facet && item?.value);
      const found: string[] = [];
      if (kit.GutterMarker !== GutterMarker) {
        found.push("GutterMarker is another class");
      }
      if (kit.RangeSet !== RangeSet) {
        found.push("RangeSet is another class");
      }
      if (kit.activeGutters !== provider?.facet) {
        found.push("the facet is not the one gutter() provides");
      }
      const keys = (value: object) => Object.keys(value).sort().join();
      if (keys(kit.defaults) !== keys(provider?.value ?? {})) {
        found.push(
          `the lint column has ${keys(kit.defaults)}, gutter() fills in ${keys(provider?.value ?? {})}`,
        );
      }
      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "Spook's marks sit in a column of no width after the lint column, move with an edit, and give way to a lint marker on their line",
    why: "The check or cross of a live condition shows where the lint column draws its markers: the gutter keeps Home Assistant's width. On a line with a lint marker, the lint wins. Without the lint column (a read-only editor), there is no room, and no condition is live: see `installLintColumnMarks` in `decorations.ts`.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { EditorView, highlightActiveLine, lineNumbers } =
        await pkg("@codemirror/view");
      const { foldGutter } = await pkg("@codemirror/language");
      const { lintGutter, setDiagnostics } = await pkg("@codemirror/lint");
      const { installLintColumnMarks } = await spookDecorations();
      const appendConfig =
        EditorView.scrollIntoView(0).constructor.appendConfig;
      const found: string[] = [];

      const view = fakeView(EditorView, EditorState, "a\nb\nc");
      view.dispatch({
        effects: appendConfig.of([lineNumbers(), foldGutter(), lintGutter()]),
      });
      const marks = installLintColumnMarks(
        view,
        { setDiagnostics, highlightActiveLine, lintGutter },
        "cm-gutter-spook-x",
      );
      expect(marks, "no column");

      const columns = view.state.facet(marks.kit.activeGutters);
      const classes = columns.map((config: any) => config.class).join(", ");
      // Right after the lint column: the mark reaches into the one before.
      expect(
        columns[columns.length - 1]?.class === "cm-gutter-spook-x" &&
          columns[columns.length - 2]?.class === "cm-gutter-lint",
        `the columns are ${classes}`,
      );
      const ours = columns[columns.length - 1];
      if (ours.initialSpacer || ours.updateSpacer) {
        found.push("the column has a spacer: it would take width");
      }
      if (!marks.hasRoom()) {
        found.push("no room with the lint column there");
      }

      const shownAt = () => {
        const at: number[] = [];
        ours.markers(view).between(0, view.state.doc.length, (from: number) => {
          at.push(from);
        });
        return at.join() || "nowhere";
      };
      const Marker = class extends marks.kit.GutterMarker {};
      marks.set([new Marker().range(2), new Marker().range(4)]);
      view.dispatch({ changes: { from: 0, insert: "z\n" } });
      if (shownAt() !== "4,6") {
        found.push(`after an edit, the marks are at ${shownAt()}`);
      }

      // A lint marker on the line of one: that one goes, while it is there.
      view.dispatch(
        setDiagnostics(view.state, [
          { from: 4, to: 5, severity: "error", message: "x" },
        ]),
      );
      if (shownAt() !== "6") {
        found.push(
          `with a lint marker on line 3, the marks are at ${shownAt()}`,
        );
      }
      view.dispatch(setDiagnostics(view.state, []));
      if (shownAt() !== "4,6") {
        found.push(`with the lint marker gone, the marks are at ${shownAt()}`);
      }

      // Without the lint column: no room, nothing shows.
      const bare = fakeView(EditorView, EditorState, "a\nb");
      const none = installLintColumnMarks(
        bare,
        { setDiagnostics, highlightActiveLine, lintGutter },
        "cm-gutter-spook-x",
      );
      expect(none, "no column on a view without the lint column");
      none.set([new Marker().range(2)]);
      const bareOurs = bare.state.facet(none.kit.activeGutters).at(-1);
      if (none.hasRoom()) {
        found.push("room without the lint column");
      }
      if (bareOurs.markers(bare).size) {
        found.push("marks show without the lint column");
      }
      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "The lint column is 1.4em wide with markers of 1em, the last column of the editor, and the YAML editor always has it unless read-only",
    why: "Spook draws the mark of a live condition over the lint column's space, where a lint marker goes: 0.2em from its right edge, 1em wide. The column is there in every editable YAML editor, also without markers: the gutter keeps its width.",
    async check() {
      const lint = (await loadOnce()).lintSource;
      expect(
        /"\.cm-gutter-lint": \{\s*width: "1\.4em",\s*"& \.cm-gutterElement": \{\s*padding: "\.2em"/.test(
          lint,
        ),
        "the lint column is no longer 1.4em wide with a padding of .2em",
      );
      expect(
        /"\.cm-lint-marker": \{\s*width: "1em",\s*height: "1em"/.test(lint),
        "a lint marker is no longer 1em",
      );

      const editor = await frontendFile(EDITOR);
      // The columns in the order the editor makes them: the lint last, so
      // right before Spook's, which comes after all of the editor's own.
      const create =
        /private _createCodeMirror\(\) \{([\s\S]*?)\n {2}\}\n/.exec(
          editor,
        )?.[1] ?? "";
      const made = [
        ...create.matchAll(/\.(lineNumbers|foldGutter|lintGutter|gutter)\(/g),
      ].map((match) => match[1]);
      expect(
        made.join() === "lineNumbers,foldGutter,lintGutter",
        `the editor makes its columns as ${made.join(", ") || "nothing"}`,
      );
      expect(
        /yamlLintCompartment\.of\(\s*this\.lint && !this\.readOnly \? \[this\._loadedCodeMirror\.lintGutter\(\)\] : \[\]/.test(
          editor,
        ),
        "the editor no longer has the lint column whenever `lint` and not read-only",
      );
      const yamlEditor = await frontendFile(YAML_EDITOR);
      expect(
        /<ha-code-editor[^>]*?\s+lint\s/.test(yamlEditor),
        "`ha-yaml-editor` no longer sets `lint` on its code editor",
      );
    },
  },
  {
    what: "`ha-icon` draws the name in its `icon` property into an `ha-svg-icon`, whose `path` is empty for a name it does not have",
    why: "Spook previews an icon with Home Assistant's own `ha-icon`, and shows it only once the `path` of its `ha-svg-icon` is there. Without that, an unknown name would show as an empty square, or never show at all: see `previews.ts`.",
    async check() {
      const icon = await frontendFile(HA_ICON);
      expect(
        /@customElement\("ha-icon"\)/.test(icon),
        'no @customElement("ha-icon")',
      );
      expect(
        /^ {2}@property\(\) public icon\?: string;/m.test(icon),
        "no `icon`",
      );
      expect(
        /<ha-svg-icon\s+\.path=\$\{this\._path\}/.test(icon),
        "`ha-icon` no longer hands `_path` to an `ha-svg-icon`",
      );

      const svgIcon = await frontendFile(HA_SVG_ICON);
      expect(
        /^ {2}@property\(\) public path\?: string;/m.test(svgIcon),
        "`ha-svg-icon` has no `path`",
      );
    },
  },
  {
    what: "`ha-icon` draws Material Design Icons for the prefixes Spook knows, and every set of `window.customIcons` and `window.customIconsets`",
    why: "Spook previews an icon only of a set `ha-icon` draws. Any other prefix goes to a legacy `iron-icon`, which draws nothing.",
    async check() {
      const iconsets = await frontendFile(ICONSETS);
      const theirs = stringList(iconsets, "MDI_PREFIXES").join(" ");
      const ours = spookPreviewsList("MDI_PREFIXES").join(" ");
      expect(theirs === ours, `MDI_PREFIXES is ${theirs}, Spook has ${ours}`);

      const customIcons = await frontendFile(CUSTOM_ICONS);
      expect(
        /customIconsWindow\.customIcons/.test(customIcons) &&
          /customIconsets\[prop\]/.test(customIcons),
        "custom icons no longer come from `window.customIcons` and the icon sets",
      );
      const customIconsets = await frontendFile(CUSTOM_ICONSETS);
      expect(
        /customIconsetsWindow\.customIconsets/.test(customIconsets),
        "the icon sets no longer come from `window.customIconsets`",
      );
    },
  },
  {
    what: "A dashboard draws a colour of the theme as `var(--<name>-color)`, and any other as it is written",
    why: "Spook previews the `color` of a card the way the card draws it, from the same list of theme colours.",
    async check() {
      const source = await frontendFile(COMPUTE_COLOR);
      const theirs = [
        ...stringList(source.replace(/new Set\(\[/g, "["), "THEME_COLORS"),
        ...stringList(
          source.replace(/new Set\(\[/g, "["),
          "YAML_ONLY_THEMES_COLORS",
        ),
      ];
      const ours = spookPreviewsList("THEME_COLORS");
      const differ = listDifference(theirs, ours);
      expect(!differ, differ);
      expect(
        /return `--\$\{color\}-color`;/.test(source) &&
          /return `var\(\$\{cssVarName\}\)`;/.test(source),
        "`computeCssColor` no longer makes `var(--<name>-color)`",
      );
    },
  },
  {
    what: "Core's lights know the colour names Spook previews for `color_name`, without spaces, in any case",
    why: "Spook previews the `color_name` of a light only for a name core takes, from a copy of its list.",
    async check() {
      const source = await coreFile(CORE_COLOR_UTIL);
      const block = /^COLORS = \{([\s\S]*?)^\}/m.exec(source)?.[1];
      expect(block, "no COLORS in util/color.py");
      const theirs = [...block.matchAll(/^ {4}"(\w+)": RGBColor/gm)].map(
        ([, name]) => name,
      );
      const differ = listDifference(theirs, spookLightColorNames());
      expect(!differ, differ);
      expect(
        /COLORS\.get\(color_name\.replace\(" ", ""\)\.lower\(\)\)/.test(source),
        "`color_name_to_rgb` no longer drops spaces and case",
      );
      expect(
        /"navyblue": RGBColor\(0, 0, 128\)/.test(source) &&
          /"homeassistant": RGBColor\(24, 188, 242\)/.test(source),
        "core's own `navyblue` or `homeassistant` changed colour",
      );
    },
  },
  // The colour picker behind a swatch: color-picker.ts.
  {
    what: "`ha-selector` loads the picker of a `ui_color` and a `color_rgb` selector, and draws it with `hass`, `selector`, `value` and `required`",
    why: "Spook cannot load Home Assistant's chunks. Before Home Assistant loaded a colour picker, Spook's popover holds an `ha-selector` of these two, which loads it.",
    async check() {
      const source = await frontendFile(HA_SELECTOR);
      expect(
        source.includes('@customElement("ha-selector")'),
        'no @customElement("ha-selector")',
      );
      expect(
        source.includes('ui_color: () => import("./ha-selector-ui-color"),') &&
          source.includes(
            'color_rgb: () => import("./ha-selector-color-rgb"),',
          ),
        "`ha-selector` no longer loads `ui_color` or `color_rgb`",
      );
      expect(
        /LOAD_ELEMENTS\[this\._type\]\?\.\(\);/.test(source) &&
          /dynamicElement\(`ha-selector-\$\{this\._type\}`/.test(source),
        "`ha-selector` no longer loads and draws the element of its selector type",
      );
      for (const declaration of [
        /public set hass\(hass: HomeAssistant \| undefined\) \{/,
        /public selector!: Selector;/,
        /@property\(\) public value\?: any;/,
        /@property\(\{ type: Boolean \}\) public required = true;/,
      ]) {
        expect(
          declaration.test(source),
          `\`ha-selector\` lost ${declaration.source}`,
        );
      }
    },
  },
  {
    what: "`ha-selector-ui_color` is `ha-color-picker`, and sends its pick on as `value-changed`",
    why: "The theme list of Spook's popover, before Home Assistant loaded `ha-color-picker` itself.",
    async check() {
      const source = await frontendFile(SELECTOR_UI_COLOR);
      expect(
        source.includes('@customElement("ha-selector-ui_color")') &&
          source.includes('import "../ha-color-picker";') &&
          /<ha-color-picker[\s\S]*?\.value=\$\{this\.value\}/.test(source),
        "`ha-selector-ui_color` no longer draws `ha-color-picker` with its value",
      );
      expect(
        /fireEvent\(this, "value-changed", \{ value: ev\.detail\.value \}\);/.test(
          source,
        ),
        "`ha-selector-ui_color` no longer sends the pick on",
      );
    },
  },
  {
    what: "`ha-color-picker` takes `value`, lists the colours of the theme, and sends `value-changed` with the name picked",
    why: "Spook's popover shows it for a colour of the theme, and writes the name picked back, when it is one of the theme.",
    async check() {
      const source = await frontendFile(COLOR_PICKER);
      expect(
        source.includes('@customElement("ha-color-picker")'),
        'no @customElement("ha-color-picker")',
      );
      expect(
        /@property\(\) public value\?: string;/.test(source),
        "`ha-color-picker` has no `value` of text",
      );
      expect(
        /@property\(\{ type: Boolean \}\) public required = false;/.test(
          source,
        ) && /\.required=\$\{this\.required\}/.test(source),
        "`ha-color-picker` no longer takes `required`, which hides the button that clears it",
      );
      expect(
        /import \{[^}]*\bTHEME_COLORS\b[^}]*\} from "\.\.\/common\/color\/compute-color";/.test(
          source,
        ) && /Array\.from\(THEME_COLORS\)/.test(source),
        "`ha-color-picker` no longer lists the theme colours a dashboard draws",
      );
      expect(
        /fireEvent\(this, "value-changed", \{ value: this\.value \}\);/.test(
          source,
        ),
        "`ha-color-picker` no longer sends its value",
      );
    },
  },
  {
    what: "`ha-selector-color_rgb` takes and sends red, green and blue",
    why: "The colour picker of Spook's popover for a `#hex` or an `rgb_color`. Spook hands it the colour written, and writes back what it sends.",
    async check() {
      const source = await frontendFile(SELECTOR_COLOR_RGB);
      expect(
        source.includes('@customElement("ha-selector-color_rgb")'),
        'no @customElement("ha-selector-color_rgb")',
      );
      expect(
        /\.value=\$\{this\.value \? rgb2hex\(this\.value as any\) : ""\}/.test(
          source,
        ),
        "`ha-selector-color_rgb` no longer takes red, green and blue",
      );
      expect(
        /fireEvent\(this, "value-changed", \{\s*value: hex2rgb\(value\),\s*\}\);/.test(
          source,
        ),
        "`ha-selector-color_rgb` no longer sends red, green and blue",
      );
    },
  },
  {
    what: "`fireEvent` sends an event that bubbles out of shadow roots, with its `detail`",
    why: "Spook hears a pick on the picker element itself, and stops it at its popover: `ha-yaml-editor` around the editor would take a `value-changed` for new text.",
    async check() {
      const source = await frontendFile(FIRE_EVENT);
      expect(
        /bubbles: options\.bubbles === undefined \? true : options\.bubbles,/.test(
          source,
        ) &&
          /composed: options\.composed === undefined \? true : options\.composed,/.test(
            source,
          ) &&
          /\(event as any\)\.detail = detail;/.test(source),
        "`fireEvent` no longer bubbles out of shadow roots with its detail",
      );
    },
  },
  {
    what: "The editor's view lives in its render root, finds a widget's place by `posAtDOM` and a place on screen by `coordsAtPos`, leaves an event on a widget that ignores it alone, keeps a widget's element through `updateDOM`, and measures on request",
    why: "Spook's popover goes next to the view, inside the page, so Home Assistant's pickers find its translations. A swatch that is a button says it ignores events, and opens the picker at the place of its colour, found again from the swatch. A swatch drawn anew keeps its element, and its focus. The popover goes along with its colour once the editor measured an edit.",
    async check() {
      const editor = await frontendFile(EDITOR);
      expect(
        /parent: this\.renderRoot,/.test(editor),
        "the view is no longer drawn into the editor's render root",
      );

      const { EditorView } = await pkg("@codemirror/view");
      expect(
        typeof EditorView.prototype.posAtDOM === "function" &&
          typeof EditorView.prototype.coordsAtPos === "function",
        "no posAtDOM or coordsAtPos on EditorView",
      );
      const { ChangeSet } = await pkg("@codemirror/state");
      const before = ChangeSet.of([{ from: 0, insert: "ab" }], 5);
      expect(
        before.mapPos(3, 1) === 5 && before.mapPos(3, -1) === 5,
        "ChangeSet.mapPos no longer moves a place along with an insert",
      );
      // Typed right at the colour: its start stays, its end stays, so a
      // colour that grew is not taken for the one picked.
      const at = ChangeSet.of([{ from: 3, insert: "ab" }], 5);
      expect(
        at.mapPos(3, -1) === 3 && at.mapPos(3, 1) === 5,
        "ChangeSet.mapPos no longer keeps a place before or after an insert at it by its association",
      );

      const source = (await loadOnce()).viewSource;
      expect(
        /tile\.isWidget\(\) && !tile\.isHidden && tile\.widget\.ignoreEvent\(event\)\)\)\s*return false;/.test(
          source,
        ),
        "an event on a widget that ignores it is no longer left alone",
      );
      expect(
        /tile\.widget\.constructor == widget\.constructor && widget\.updateDOM\(tile\.dom, this\.view, tile\.widget\)/.test(
          source,
        ),
        "a widget of the same class no longer updates the element of the one before with `updateDOM`",
      );
      expect(
        typeof EditorView.prototype.requestMeasure === "function",
        "no requestMeasure on EditorView",
      );
    },
  },
  {
    what: "`lintKeymap` binds `openLintPanel` to Mod-Shift-m, and it opens the panel",
    why: "The Problems button finds the command by that key, and runs it on the editor's view.",
    async check() {
      const { EditorState, StateEffect } = await pkg("@codemirror/state");
      const { lintKeymap, openLintPanel, setDiagnostics } =
        await pkg("@codemirror/lint");

      // The way `lintPanelOpener` in problems-button.ts finds it.
      const run = lintKeymap.find(
        (binding: any) => binding?.key === "Mod-Shift-m",
      )?.run;
      expect(run === openLintPanel, "Mod-Shift-m runs another command");

      // Opening one draws it, which takes a browser. What it dispatches is
      // not: a state with the panel in its lint field.
      let state = EditorState.create({ doc: "x" });
      state = state.update(
        setDiagnostics(state, [
          { from: 0, to: 1, severity: "error", message: "x" },
        ]),
      ).state;
      const view = {
        state,
        dispatch(transaction: any) {
          this.state = this.state.update(transaction).state;
        },
        plugin: () => null,
      };
      run(view);
      const field = setDiagnostics(EditorState.create(), []).effects.find(
        (effect: any) => effect.is(StateEffect.appendConfig),
      )?.value?.[0];
      expect(
        view.state.field(field, false)?.panel,
        "the lint panel did not open",
      );
    },
  },
  {
    what: "A diagnostic has a `source` and `actions` with `apply(view, from, to)`",
    why: "Spook marks its own by the source, and its Replace button is an action.",
    async check() {
      // Drawn in a browser only, so read from the types of the package.
      const types = (await loadOnce()).lintTypes;
      expect(/^\s+source\?: string;/m.test(types), "no `source`");
      expect(
        /^\s+actions\?: readonly Action\[\];/m.test(types),
        "no `actions`",
      );
      expect(
        /apply: \(view: EditorView, from: number, to: number\) => void;/.test(
          types,
        ),
        "no `apply(view, from, to)`",
      );
    },
  },
  {
    what: "A completion source pushed into `override` after the editor exists is asked",
    why: "Spook's completions are to be pushed into core's array: `override` has to stay that array, not a copy.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { autocompletion, completionStatus } = await pkg(
        "@codemirror/autocomplete",
      );
      const core: unknown[] = [];
      const state = EditorState.create({
        extensions: autocompletion({ override: core }),
      });
      const type = () =>
        state.update({
          changes: { from: 0, insert: "a" },
          userEvent: "input.type",
        }).state;

      expect(
        completionStatus(type()) === null,
        "a completion without any source",
      );
      core.push(() => null);
      expect(
        completionStatus(type()) === "pending",
        "the pushed source is not asked",
      );
    },
  },
  {
    what: "The `override` array can be read off a state, through the facet `autocompletion()` provides",
    why: "Spook pushes its completion source into the array Home Assistant handed `autocompletion`. The config facet is not exported: Spook finds it among the extensions of `autocompletion()`.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { autocompletion } = await pkg("@codemirror/autocomplete");
      const core: unknown[] = [];
      const state = EditorState.create({
        extensions: autocompletion({ override: core, maxRenderedOptions: 10 }),
      });

      // The way `completionSources` in action-help.ts finds it.
      const config = [autocompletion({})]
        .flat(Infinity)
        .filter((extension: any) => extension?.facet)
        .map((extension: any) => state.facet(extension.facet))
        .find((value: any) => value && "activateOnTyping" in value);
      expect(config, "no config facet with `activateOnTyping`");
      expect(config.override === core, "the config holds a copy of `override`");
    },
  },
  {
    what: "Plain YAML in the syntax tree of `jinja({ base: yaml() })` has only the nodes Spook takes, and a string or a template has others",
    why: "Spook offers actions and fields only where every node around the cursor is one of `PLAIN_YAML_NODES` in action-help.ts. A renamed node, and Spook offers nothing; a string read as plain, and Spook offers where it should not.",
    async check() {
      const { EditorState } = await pkg("@codemirror/state");
      const { ensureSyntaxTree } = await pkg("@codemirror/language");
      const { jinja } = await pkg("@codemirror/lang-jinja");
      const { yaml } = await pkg("@codemirror/lang-yaml");
      const plain = spookPlainYamlNodes();

      const doc = [
        "actions:",
        "  - action: light.turn_on",
        "    data:",
        "      transition: 2",
        "      flash: long",
        "      message: 'text'",
        "      title: \"{{ states('sun.sun') }}\"",
        "    # a comment",
        "  - action: light.turn_on",
        "    data:",
        "      transition: 30",
        "      bri",
      ].join("\n");
      const state = EditorState.create({
        doc,
        extensions: jinja({ base: yaml() }),
      });
      const tree = ensureSyntaxTree(state, doc.length, 5000);
      expect(tree, "no syntax tree");
      // Spook refuses a place past `length`: the tree of a text still parsed.
      expect(
        tree.length === doc.length,
        "the tree has no `length` of its text",
      );

      const names = (position: number, side: -1 | 1) => {
        const found: string[] = [];
        for (
          let node = tree.resolveInner(position, side);
          node;
          node = node.parent
        ) {
          found.push(node.name);
        }
        return found;
      };

      // Typing an action, a field, and a value; hovering them.
      for (const [text, side] of [
        ["light.turn_on", -1],
        ["light.turn_on", 1],
        ["transition", 1],
        ["long", -1],
        // A key half typed, at the end.
        ["bri", -1],
      ] as const) {
        const position = doc.indexOf(text) + (side === -1 ? text.length : 1);
        const outside = names(position, side).filter(
          (name) => !plain.has(name),
        );
        expect(!outside.length, `${text}: not plain by ${outside.join(", ")}`);
      }

      for (const text of ["text", "states", "a comment"]) {
        const all = names(doc.indexOf(text) + 1, -1);
        expect(
          all.some((name) => !plain.has(name)),
          `${text} reads as plain YAML: ${all.join(" < ")}`,
        );
      }
    },
  },

  // The values of states in a template: src/common/entity/get_states.ts.
  {
    what: "Spook's states of a domain, and the attributes listing options, match Home Assistant's `get_states.ts`",
    why: "Spook offers the values a state or an attribute can have from copies of the tables Home Assistant's state picker uses. A state Home Assistant added is missing in Spook; one it dropped, and Spook offers a value no entity has.",
    async check() {
      const source = await frontendFile(GET_STATES);
      const spook = readFileSync(SPOOK_STATE_VALUES, "utf8");
      const found: string[] = [];

      // Spook leaves out a domain without states, like `radio_frequency`.
      const states: Record<string, string[]> = Object.fromEntries(
        Object.entries(
          objectLiteral(source, "FIXED_DOMAIN_STATES") as Record<
            string,
            string[]
          >,
        ).filter(([, list]) => list.length),
      );
      const ours = objectLiteral(spook, "DOMAIN_STATES");
      for (const domain of new Set([
        ...Object.keys(states),
        ...Object.keys(ours),
      ])) {
        const theirs = [...(states[domain] ?? [])].sort().join(", ");
        const mine = [...(ours[domain] ?? [])].sort().join(", ");
        if (theirs !== mine) {
          found.push(`${domain}: Spook has ${mine}, Home Assistant ${theirs}`);
        }
      }

      // In any order: each domain, and each of its attributes, as one line.
      const lines = (table: Record<string, Record<string, string>>) =>
        Object.entries(table)
          .flatMap(([domain, attributes]) =>
            Object.entries(attributes).map(
              ([attribute, list]) => `${domain}.${attribute}: ${list}`,
            ),
          )
          .sort()
          .join("\n");
      const options = lines(objectLiteral(source, "DOMAIN_OPTIONS_ATTRIBUTES"));
      if (options !== lines(objectLiteral(spook, "OPTIONS_ATTRIBUTES"))) {
        found.push(`options attributes: Home Assistant has\n${options}`);
      }

      // Spook takes the attributes that change while an entity runs only.
      const attributes = objectLiteral(source, "FIXED_DOMAIN_ATTRIBUTE_STATES");
      for (const [domain, lists] of Object.entries(
        objectLiteral(spook, "DOMAIN_ATTRIBUTE_STATES") as Record<
          string,
          Record<string, string[]>
        >,
      )) {
        for (const [attribute, list] of Object.entries(lists)) {
          const theirs = attributes[domain]?.[attribute];
          if (JSON.stringify(theirs) !== JSON.stringify(list)) {
            found.push(
              `${domain}.${attribute}: Spook has ${list.join(", ")}, Home Assistant ${theirs?.join(", ")}`,
            );
          }
        }
      }

      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "Home Assistant does not complete the value of a state in a template itself",
    why: "Spook offers the values in `is_state('x', '‸')` next to Home Assistant's completions. Once Home Assistant offers them too, every value shows twice: Spook's are to go.",
    async check() {
      const source = await frontendFile(JINJA_COMPLETIONS);
      const placeholders = objectLiteral(source, "PLACEHOLDER_TYPES");
      expect(
        !Object.keys(placeholders).some((name) => /value|state/.test(name)),
        `PLACEHOLDER_TYPES types a value: ${Object.keys(placeholders).join(", ")}`,
      );
    },
  },
  {
    what: "Home Assistant's code editor completes none of `trigger`, `this`, `repeat` and `wait`",
    why: "Spook offers those names, and their fields, in a template of an automation or a script. Once Home Assistant offers them too, every one shows twice: Spook's are to go.",
    async check() {
      const completions = await frontendFile(JINJA_COMPLETIONS);
      const editor = await frontendFile(EDITOR);
      expect(
        !/label: "(?:trigger|this|repeat|wait)"/.test(completions),
        "jinja_ha_completions.ts completes one of them now",
      );
      expect(
        !/\b(?:trigger|repeat|wait)\./.test(editor),
        "ha-code-editor.ts completes a field of one of them now",
      );
    },
  },
  {
    what: "The YAML mode of the automation and script editors holds the whole config",
    why: "Spook reads the triggers, steps and variables of the draft from the text of the editor. In the YAML mode that is the whole automation or script, as it is being edited.",
    async check() {
      const automation = await frontendFile(AUTOMATION_EDITOR);
      expect(
        /<ha-yaml-editor\s+\.defaultValue=\$\{this\._preprocessYaml\(\)\}/.test(
          automation,
        ) &&
          /_preprocessYaml\(\) \{(?:(?!\n {2}\}\n)[\s\S])*\{ \.\.\.this\.config \};/.test(
            automation,
          ),
        "the automation editor's YAML mode no longer holds its config",
      );

      const script = await frontendFile(SCRIPT_EDITOR);
      expect(
        /<ha-yaml-editor\s+\.defaultValue=\$\{this\._preprocessYaml\(\)\}/.test(
          script,
        ) && /_preprocessYaml\(\) \{\s*return this\.config;/.test(script),
        "the script editor's YAML mode no longer holds its config",
      );
    },
  },
  {
    what: "The visual automation and script editors hold the draft, around the side panel",
    why: "In a template field of the visual editor, Spook reads the draft from the `config` of the editor around it, and which step it is from the side panel and the rows. One of them gone, and the variables are no longer offered there.",
    async check() {
      const found: string[] = [];
      const holds = async (path: string, pattern: RegExp, failure: string) => {
        if (!pattern.test(await frontendFile(path))) {
          found.push(failure);
        }
      };

      for (const [kind, path, list] of [
        ["automation", MANUAL_AUTOMATION_EDITOR, "actions"],
        ["script", MANUAL_SCRIPT_EDITOR, "sequence"],
      ]) {
        await holds(
          path,
          new RegExp(
            `@customElement\\("manual-${kind}-editor"\\)\\s*export class \\w+ extends ManualEditorMixin<`,
          ),
          `no manual-${kind}-editor on the shared mixin`,
        );
        await holds(
          path,
          new RegExp(`path-key="${list}"`),
          `manual-${kind}-editor gives its ${list} no path`,
        );
        await holds(
          kind === "automation" ? AUTOMATION_EDITOR : SCRIPT_EDITOR,
          new RegExp(
            `<manual-${kind}-editor[^]*?\\.config=\\$\\{this\\.config\\}[^]*?</manual-${kind}-editor>`,
          ),
          `manual-${kind}-editor no longer gets the draft as its config`,
        );
      }

      await holds(
        MANUAL_EDITOR_MIXIN,
        /public config!: TConfig;/,
        "the mixin has no config",
      );
      await holds(
        MANUAL_EDITOR_MIXIN,
        /rowRegistry = new AutomationRowRegistry\(\)/,
        "the mixin has no rowRegistry",
      );
      await holds(
        MANUAL_EDITOR_MIXIN,
        /<ha-automation-sidebar\s[^>]*\.config=\$\{this\.sidebarConfig\}/,
        "the mixin hands ha-automation-sidebar no config",
      );
      await holds(
        AUTOMATION_PATH,
        /public selectedPath\(\): ConfigPath \| undefined/,
        "the rows no longer say which one is open",
      );
      await holds(
        CONFIG_PATH,
        /export type ConfigPath = \(string \| number\)\[\]/,
        "a path of the draft is no longer a list of keys and indexes",
      );

      // What the panel holds of the step it edits, per kind of step.
      await holds(
        ACTION_ROW,
        /type: "action",[^]*?\n {6}config: \{\s*action: sidebarAction,\s*\},/,
        "the panel of an action holds it somewhere else",
      );
      await holds(
        CONDITION_ROW,
        /type: "condition",[^]*?\n {6}config: sidebarCondition,/,
        "the panel of a condition holds it somewhere else",
      );
      await holds(
        TRIGGER_ROW,
        /type: "trigger",[^]*?\n {6}config: trigger,/,
        "the panel of a trigger holds it somewhere else",
      );

      // While typing, the same object goes into the draft and the panel.
      for (const [kind, held] of [
        ["action", "config: \\{\\s*action: ev\\.detail\\.value,"],
        ["condition", "config: ev\\.detail\\.value,"],
        ["trigger", "config: ev\\.detail\\.value,"],
      ]) {
        await holds(
          `${SIDE_PANELS}/ha-automation-sidebar-${kind}.ts`,
          new RegExp(
            `_valueChangedSidebar\\([^]*?save\\?\\.\\(ev\\.detail\\.value\\)[^]*?${held}`,
          ),
          `the panel of a ${kind} no longer keeps the object it saves`,
        );
      }

      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "The elements around an editor in the side panel say what it holds",
    why: "Spook tells the YAML of a whole step from a field of one by the first element around the editor, and the template of a wait from its timeout by the name of the field.",
    async check() {
      const found: string[] = [];
      for (const kind of ["action", "condition", "trigger"]) {
        const source = await frontendFile(
          `src/panels/config/automation/${kind}/ha-automation-${kind}-editor.ts`,
        );
        if (
          !source.includes(`@customElement("ha-automation-${kind}-editor")`) ||
          !/<ha-yaml-editor\s/.test(source)
        ) {
          found.push(`ha-automation-${kind}-editor holds no YAML of its step`);
        }
        const panel = await frontendFile(
          `${SIDE_PANELS}/ha-automation-sidebar-${kind}.ts`,
        );
        if (!panel.includes(`<ha-automation-${kind}-editor`)) {
          found.push(`the panel of a ${kind} has another editor`);
        }
      }

      const option = await frontendFile(
        `${SIDE_PANELS}/ha-automation-sidebar-option.ts`,
      );
      if (
        !/<ha-yaml-editor\s/.test(option) ||
        !option.includes("<ha-automation-sidebar-card")
      ) {
        found.push("the panel of an option holds no YAML of it, in its card");
      }

      const wait = await frontendFile(WAIT_TEMPLATE);
      if (
        !wait.includes(
          '@customElement("ha-automation-action-wait_template")',
        ) ||
        !wait.includes('name: "wait_template"')
      ) {
        found.push("the template of a wait is in another field");
      }

      for (const kind of ["action", "condition", "trigger"]) {
        const selector = await frontendFile(
          `src/components/ha-selector/ha-selector-${kind}.ts`,
        );
        if (!selector.includes(`@customElement("ha-selector-${kind}")`)) {
          found.push(`no ha-selector-${kind}`);
        }
      }

      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "Core still sets every field of `trigger` Spook offers, per trigger type",
    why: "Spook offers the fields of `trigger` from a copy of what core's triggers set. A field core dropped is a completion that says something that is not there.",
    async check() {
      const spook = readFileSync(SPOOK_TRIGGER_FIELDS, "utf8");
      const tables = objectLiteral(spook, "TRIGGER_FIELDS") as Record<
        string,
        string[]
      >;
      const found: string[] = [];

      const helper = await coreFile(CORE_TRIGGER_HELPER);
      for (const key of stringList(spook, "COMMON_TRIGGER_FIELDS")) {
        if (
          key !== "platform" &&
          !new RegExp(`^ {4}${key}: `, "m").test(helper)
        ) {
          found.push(`TriggerData has no ${key}`);
        }
      }
      if (
        !/\*\*trigger_info\["trigger_data"\],\s*CONF_PLATFORM: trigger_key,\s*"description": description,/.test(
          helper,
        )
      ) {
        found.push(
          "a trigger of the new kind no longer gets platform and description",
        );
      }

      const coreConstants = await coreFile(CORE_CONSTANTS);
      for (const [type, fields] of Object.entries(tables)) {
        const path = CORE_TRIGGERS[type];
        if (!path) {
          found.push(`${type}: the canary does not know where core sets it`);
          continue;
        }

        const source = await coreFile(path);
        const constants = pythonConstants(coreConstants, source);
        const newKind = NEW_KIND_TRIGGERS.has(type);
        let mappings: PythonMapping[];
        let wanted: string[];

        if (newKind) {
          const legacy = /"_": (\w+),/.exec(source)?.[1];
          const trigger = legacy && pythonClass(source, legacy);
          if (!trigger) {
            found.push(`${type}: \`trigger: ${type}\` runs something else now`);
            continue;
          }
          mappings = [NEW_KIND_PAYLOADS[type](source, trigger, constants)];
          wanted = fields.filter((field) => field !== "description");
        } else {
          mappings = new PythonMappings(constants).emitted(source);
          wanted = ["platform", ...fields];
          if (!mappings.length) {
            found.push(`${type}: hands no \`trigger\` with trigger_data`);
          }
        }

        // Every mapping the action can get: a field one of them lacks is
        // one Spook offers where it is not there.
        for (const mapping of mappings) {
          for (const what of mapping.unreadable) {
            found.push(`${type}: cannot read ${what} in ${path}`);
          }
          for (const field of wanted) {
            if (!mapping.keys.has(field)) {
              found.push(`${type}: hands a \`trigger\` without ${field}`);
            }
          }
        }
      }

      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "Core's runs set `this`, `repeat`, `wait` and the variables the way Spook reads them",
    why: "Spook offers the fields of `this`, `repeat` and `wait`, and the variables of the steps before, from how core's scripts set them. Another field, or another scope, and Spook offers what is not there.",
    async check() {
      const spook = readFileSync(SPOOK_TRIGGER_FIELDS, "utf8");
      const script = await coreFile(CORE_SCRIPT);
      const found: string[] = [];
      const holds = (source: string, pattern: RegExp, failure: string) => {
        if (!pattern.test(source)) {
          found.push(failure);
        }
      };

      // `repeat`: index and first always, last with a count, item with a list.
      holds(
        script,
        /repeat_vars = \{"first": iteration == 1, "index": iteration\}\s*if count:\s*repeat_vars\["last"\]/,
        "repeat no longer sets first and index, and last with a count",
      );
      holds(script, /repeat_vars\["item"\] = item/, "repeat sets no item");
      holds(
        script,
        /self\._variables\.define_local\("repeat", repeat_vars\)/,
        "repeat is no longer a variable of the repeat's own scope",
      );
      const repeat = objectLiteral(spook, "REPEAT_FIELDS");
      if (
        repeat.count.join() !== "index,first,last" ||
        repeat.while.join() !== "index,first"
      ) {
        found.push("Spook's REPEAT_FIELDS do not say what is checked here");
      }

      // `wait`: what each kind sets, kept apart in each branch of a parallel.
      holds(
        script,
        /assign_parallel_protected\(\s*"wait", \{"remaining": timeout, "completed": False\}\s*\)/,
        "a wait template no longer sets remaining and completed",
      );
      holds(
        script,
        /assign_parallel_protected\(\s*"wait",\s*\{\s*"remaining": timeout,\s*"completed": False,\s*"trigger": None,\s*\}/,
        "a wait for a trigger no longer sets remaining, completed and trigger",
      );

      // A variables step and a response: in the scope that has the name, or
      // at the top. Never only in the sequence they are in.
      holds(
        script,
        /self\._variables\.update\(\s*self\._action\[CONF_VARIABLES\]\.async_simple_render/,
        "a variables step no longer assigns its variables",
      );
      holds(
        script,
        /self\._variables\[response_variable\] = response_data/,
        "a response no longer becomes a variable",
      );
      holds(
        await coreFile(CORE_SCRIPT_VARIABLES),
        /If the variable is not\s*defined at all, it is created in the top-level scope\./,
        "a variable is no longer created at the top",
      );

      // `this`: the state of the automation or script, as a dictionary.
      holds(
        await coreFile(CORE_AUTOMATION),
        /this = state\.as_dict\(\)\s*variables: dict\[str, Any\] = \{"this": this, \*\*\(run_variables or \{\}\)\}/,
        "an automation's this is no longer its state as a dictionary",
      );
      holds(
        await coreFile(CORE_SCRIPT_ENTITY),
        /this = state\.as_dict\(\)\s*script_vars = \{"this": this, \*\*\(variables or \{\}\)\}/,
        "a script's this is no longer its state as a dictionary",
      );

      // The fields of a state, as an object and as a dictionary.
      const core = await coreFile(CORE);
      const asDict =
        /def _as_dict\(self\) -> dict\[str, Any\]:\s*"""Return a dict representation of the State\.[\s\S]*?return \{([\s\S]*?)\n {8}\}/.exec(
          core,
        )?.[1];
      const dictKeys = [...(asDict ?? "").matchAll(/"(\w+)":/g)]
        .map(([, key]) => key)
        .sort()
        .join();
      const objects = objectLiteral(spook, "OBJECT_FIELDS");
      if (dictKeys !== [...objects.state_dict].sort().join()) {
        found.push(`State._as_dict has ${dictKeys || "nothing Spook reads"}`);
      }
      const state = /^class State:\n([\s\S]*?)^class /m.exec(core)?.[1] ?? "";
      for (const field of objects.state) {
        if (
          !new RegExp(`^ {4}${field}: |def ${field}\\(self\\)`, "m").test(state)
        ) {
          found.push(`State has no ${field}`);
        }
      }

      // The fields of a context: an object on a state (`trigger.to_state`),
      // a dictionary on `this`.
      const context =
        /^class Context:\n([\s\S]*?)^class /m.exec(core)?.[1] ?? "";
      const slots = new Set(
        [
          ...(/__slots__ = \(([^)]*)\)/.exec(context)?.[1] ?? "").matchAll(
            /"(\w+)"/g,
          ),
        ].map(([, slot]) => slot),
      );
      const contextDict =
        /def _as_dict\(self\)[^:]*:[\s\S]*?return \{([\s\S]*?)\n {8}\}/.exec(
          context,
        )?.[1];
      const contextKeys = [...(contextDict ?? "").matchAll(/"(\w+)":/g)]
        .map(([, key]) => key)
        .sort()
        .join();
      if (contextKeys !== [...objects.context].sort().join()) {
        found.push(
          `Context._as_dict has ${contextKeys || "nothing Spook reads"}`,
        );
      }
      for (const field of objects.context) {
        if (!slots.has(field)) {
          found.push(`Context has no ${field}`);
        }
      }

      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "The automation editor's trigger rows validate each trigger, then subscribe to it with `subscribe_trigger`, whatever its type",
    why: "Spook's live triggers do what the rows do, no more: the same commands, for the same triggers. A trigger the rows skip, Spook has to skip too: subscribing to one can register what the running automation holds, like a webhook.",
    async check() {
      const data = await frontendFile(AUTOMATION_DATA);
      expect(
        /type: "subscribe_trigger",\s*trigger,\s*variables,/.test(data),
        "subscribeTrigger no longer sends the trigger as `trigger`",
      );

      const row = await frontendFile(TRIGGER_ROW);
      const subscribing =
        /_doSubscribeTrigger = debounce\(async \(\) => \{([\s\S]*?)\n {2}\}, \d+\);/.exec(
          row,
        )?.[1];
      expect(subscribing, "no _doSubscribeTrigger in the trigger row");
      expect(
        /validateConfig\([\w.]+, \{\s*triggers: trigger,\s*\}\)/.test(
          subscribing,
        ) &&
          /if \(!validateResult\.triggers\.valid \|\| this\.trigger !== trigger\) \{\s*return;/.test(
            subscribing,
          ) &&
          /subscribeTrigger\(\s*[\w.]+,/.test(subscribing),
        "the row no longer validates the trigger before it subscribes",
      );
      expect(
        !/\btrigger\.(?:trigger|platform)\b|\.trigger\.trigger\b/.test(
          subscribing,
        ),
        "the row looks at the type of the trigger before it subscribes now",
      );
      expect(
        /protected override updated\(changedProps[^)]*\): void \{\s*super\.updated\(changedProps\);\s*if \(changedProps\.has\("trigger"\)\) \{\s*this\._subscribeTrigger\(\);/.test(
          row,
        ),
        "the row no longer subscribes to every trigger it shows",
      );
    },
  },
  {
    what: "The automation editor's condition rows subscribe with `subscribe_condition`, but not to `condition: trigger`, and a template alone is a template condition",
    why: "Spook's live conditions send what the rows send, for the conditions they show a live result for, and show only a plain true or false, an error first.",
    async check() {
      const data = await frontendFile(AUTOMATION_DATA);
      expect(
        /type: "subscribe_condition",\s*condition,\s*\}/.test(data),
        "subscribeCondition no longer sends only the condition",
      );

      const row = await frontendFile(CONDITION_ROW);
      expect(
        /this\.optionsInSidebar && this\.condition\.condition !== "trigger"\s*\? html`<ha-automation-condition-live-test/.test(
          row,
        ),
        "the condition row no longer skips exactly `condition: trigger`",
      );

      const list = await frontendFile(CONDITION_LIST);
      expect(
        /if \(typeof condition === "string"\) \{[\s\S]{0,200}?\{\s*condition: "template",\s*value_template: condition,\s*\}/.test(
          list,
        ),
        "a condition written as a template alone is no template condition anymore",
      );

      const liveTest = await frontendFile(CONDITION_LIVE_TEST);
      expect(
        /if \(result\.error\) \{\s*this\._handleLiveTestError\(result\.error\);\s*\} else \{\s*this\._liveTestResult = \{\s*state: result\.result \? "pass" : "fail",/.test(
          liveTest,
        ),
        "the live test no longer reads an error first, then `result`",
      );
    },
  },
  {
    what: "The live test of a condition is a green check or an orange cross",
    why: "Spook's mark after a condition is Home Assistant's own: the same icons, `mdiCheckCircle` and `mdiCloseCircle`, in the same colours.",
    async check() {
      const liveTest = await frontendFile(ROW_LIVE_TEST);
      const found: string[] = [];
      if (!/case "pass":\s*return mdiCheckCircle;/.test(liveTest)) {
        found.push("a pass is no mdiCheckCircle");
      }
      if (!/case "fail":\s*return mdiCloseCircle;/.test(liveTest)) {
        found.push("a fail is no mdiCloseCircle");
      }
      for (const [state, color] of [
        ["pass", "--ha-color-green-60"],
        ["fail", "--ha-color-orange-60"],
      ]) {
        const rule = new RegExp(
          `:host\\(\\[state="${state}"\\]\\) #indicator \\{\\s*color: var\\(${color}\\);`,
        );
        if (!rule.test(liveTest)) {
          found.push(`a ${state} is no longer ${color}`);
        }
      }

      const spook = readFileSync(SPOOK_LIVE_TRIGGERS, "utf8");
      for (const color of ["--ha-color-green-60", "--ha-color-orange-60"]) {
        if (!spook.includes(`var(${color}`)) {
          found.push(`Spook does not draw ${color}`);
        }
      }
      const colors = await frontendFile(COLORS);
      if (!/--rgb-primary-color: /.test(colors)) {
        found.push("no --rgb-primary-color for the flash of a trigger");
      }
      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "The YAML mode of the automation editor sets its `config` from every text that parses, and holds `yamlErrors` for one that does not",
    why: "Spook subscribes to the triggers and conditions as Home Assistant parsed them: the `config` of `ha-automation-editor`, around the `ha-yaml-editor` the code editor is in. Nothing while `yamlErrors` is set.",
    async check() {
      const automation = await frontendFile(AUTOMATION_EDITOR);
      expect(
        /private _yamlChanged\(ev: CustomEvent\) \{\s*ev\.stopPropagation\(\);\s*if \(!ev\.detail\.isValid\) \{\s*this\.yamlErrors = ev\.detail\.errorMsg;\s*return;\s*\}\s*this\.yamlErrors = undefined;\s*this\.config = \{\s*id: this\.config\?\.id,\s*\.\.\.normalizeAutomationConfig\(ev\.detail\.value(?: \?\? \{\})?\),/.test(
          automation,
        ),
        "_yamlChanged no longer sets config and yamlErrors that way",
      );
      expect(
        /<ha-yaml-editor\s+\.defaultValue=/.test(automation),
        "the YAML editor is no longer in the automation editor's own template",
      );

      const mixin = await frontendFile(EDITOR_MIXIN);
      expect(
        /@state\(\) protected yamlErrors\?: string;/.test(mixin) &&
          /@state\(\) protected config\?: TConfig;/.test(mixin),
        "the editor no longer keeps config and yamlErrors",
      );

      // `trigger:` and `condition:` of old become the lists Spook reads,
      // unless the new key is there too.
      const data = await frontendFile(AUTOMATION_DATA);
      expect(
        /if \("trigger" in config\) \{\s*if \(!\("triggers" in config\)\) \{\s*config\.triggers = config\.trigger;/.test(
          data,
        ) &&
          /if \("condition" in config\) \{\s*if \(!\("conditions" in config\)\) \{\s*config\.conditions = config\.condition;/.test(
            data,
          ),
        "the old keys no longer become `triggers` and `conditions`",
      );
    },
  },
  {
    what: "Core takes `subscribe_trigger` from administrators only, and answers `subscribe_condition` and `validate_config` the way Spook reads them",
    why: "Spook subscribes for administrators only, like the editor, reads `result` or `error` of a condition, and `triggers.valid` of a validation.",
    async check() {
      const commands = await coreFile(CORE_WEBSOCKET);
      const found: string[] = [];
      if (
        !/probatio\.Required\("type"\): "subscribe_trigger",\s*probatio\.Required\("trigger"\): cv\.TRIGGER_SCHEMA,[\s\S]{0,120}?\)\n@decorators\.require_admin/.test(
          commands,
        )
      ) {
        found.push("subscribe_trigger is not for administrators only");
      }
      if (
        !/probatio\.Required\("type"\): "subscribe_condition",\s*probatio\.Required\("condition"\): probatio\.Any\(dict, str\),/.test(
          commands,
        ) ||
        !/config = cv\.CONDITION_SCHEMA\(msg\["condition"\]\)/.test(commands)
      ) {
        found.push("subscribe_condition takes no `condition`");
      }
      if (
        !/new_event_data = \{"result": condition\.async_check\(\)\}/.test(
          commands,
        ) ||
        !/new_event_data = \{"error": str\(err\)\}/.test(commands)
      ) {
        found.push("subscribe_condition sends no `result` or `error`");
      }
      if (
        !/probatio\.Optional\("triggers"\): cv\.match_all,/.test(commands) ||
        !/result\[key\] = \{"valid": True,/.test(commands)
      ) {
        found.push("validate_config says no `triggers.valid`");
      }
      expect(!found.length, found.join("\n   "));
    },
  },
  {
    what: "`ha-code-editor` destroys its view when it leaves the page",
    why: "Spook stops every live subscription when the view goes: a plugin of its own hears `destroy`.",
    async check() {
      const editor = await frontendFile(EDITOR);
      expect(
        /public disconnectedCallback\(\) \{[\s\S]*?this\.codemirror!\.destroy\(\);/.test(
          editor,
        ),
        "disconnectedCallback no longer destroys the view",
      );
    },
  },
  {
    what: "The editor of a conditional card brings Home Assistant's code editor along",
    why: "The preview on Spook's Settings page loads `ha-code-editor` that way when no page did yet: `loadCardHelpers`, a conditional card, its `getConfigElement`, whose editor imports the YAML editor, which imports the code editor.",
    async check() {
      const helpers = await frontendFile(
        "src/panels/lovelace/custom-card-helpers.ts",
      );
      expect(
        /export \{ createCardElement \}/.test(helpers),
        "the card helpers no longer hand out createCardElement",
      );
      const card = await frontendFile(
        "src/panels/lovelace/cards/hui-conditional-card.ts",
      );
      expect(
        /getConfigElement\(\)[\s\S]*?import\("\.\.\/editor\/config-elements\/hui-conditional-card-editor"\)/.test(
          card,
        ),
        "the conditional card no longer loads its editor in getConfigElement",
      );
      const cardEditor = await frontendFile(
        "src/panels/lovelace/editor/config-elements/hui-conditional-card-editor.ts",
      );
      expect(
        cardEditor.includes('import "../hui-element-editor";'),
        "the conditional card's editor no longer imports hui-element-editor",
      );
      const elementEditor = await frontendFile(
        "src/panels/lovelace/editor/hui-element-editor.ts",
      );
      expect(
        elementEditor.includes('import "../../../components/ha-yaml-editor";'),
        "hui-element-editor no longer imports ha-yaml-editor",
      );
      const yamlEditor = await frontendFile("src/components/ha-yaml-editor.ts");
      expect(
        yamlEditor.includes('import "./ha-code-editor";'),
        "ha-yaml-editor no longer imports ha-code-editor",
      );
    },
  },
  {
    what: "`EditorView.theme` writes `@keyframes` and `@media` rules as they are",
    why: "The flash of a trigger is an animation of Spook's theme, and holds still without motion: a name of a keyframes rule that got scoped would animate nothing.",
    async check() {
      const { EditorView } = await pkg("@codemirror/view");
      const theme = EditorView.theme({
        "@keyframes spook-x": {
          from: { backgroundColor: "red" },
          to: { backgroundColor: "transparent" },
        },
        "@media (prefers-reduced-motion: reduce)": {
          ".spook-a, .spook-b": { animation: "none" },
        },
      });

      // The rules of the style module the theme holds.
      const rules: string[] = [];
      const seen = new Set<unknown>();
      const walk = (value: any) => {
        if (!value || typeof value !== "object" || seen.has(value)) {
          return;
        }
        seen.add(value);
        if (Array.isArray(value.rules)) {
          rules.push(...value.rules);
          return;
        }
        Object.values(value).forEach(walk);
      };
      walk(theme);
      const css = rules.join("\n");
      expect(
        /^@keyframes spook-x \{from \{background-color: red;\} to \{background-color: transparent;\}\}$/m.test(
          css,
        ),
        `the keyframes come out as ${css || "nothing"}`,
      );
      expect(
        /^@media \(prefers-reduced-motion: reduce\) \{\S+ \.spook-a, \S+ \.spook-b \{animation: none;\}\}$/m.test(
          css,
        ),
        `the media rule comes out as ${css || "nothing"}`,
      );
    },
  },
  {
    what: "The page of an automation, a script and a scene has a menu with Edit in YAML, and holds its key",
    why: "Open in VS Code goes below that line, and opens the item with that key. Without it, the menu has no such line.",
    async check() {
      for (const [path, value, key] of [
        [AUTOMATION_EDITOR, "toggle_yaml_mode", "automationId"],
        [SCRIPT_EDITOR, "toggle_yaml_mode", "scriptId"],
        [SCENE_EDITOR, "toggle-yaml", "sceneId"],
      ]) {
        const page = await frontendFile(path);
        expect(
          page.includes(`<ha-dropdown-item value="${value}">`),
          `${path} has no line with the value ${value}`,
        );
        expect(
          new RegExp(`public ${key}\\b`).test(page),
          `${path} no longer has ${key}`,
        );
      }
    },
  },
  {
    what: "The lists of automations, scripts and scenes have one menu for all rows, whose button carries the item",
    why: "Open in VS Code reads there which row the menu is about, and goes before the first divider.",
    async check() {
      for (const [path, kind] of [
        [AUTOMATION_LIST, "automation"],
        [SCRIPT_LIST, "script"],
        [SCENE_LIST, "scene"],
      ]) {
        const page = await frontendFile(path);
        const menu =
          /<ha-dropdown\s+id="overflow-menu"[\s\S]*?<\/ha-dropdown>/.exec(
            page,
          )?.[0];
        expect(menu, `${path} has no #overflow-menu`);
        expect(
          menu.includes("<wa-divider"),
          `the menu of ${path} has no divider`,
        );
        expect(
          /_overflowMenu\.anchorElement = ev\.(currentT|t)arget/.test(page) &&
            page.includes(`.${kind}=\${${kind}}`),
          `the button of a row in ${path} no longer carries its ${kind}`,
        );
      }
    },
  },
  {
    what: "The menu of a dashboard that is edited has the raw configuration editor",
    why: "Open in VS Code goes below that line, for the dashboard in `lovelace`.",
    async check() {
      const page = await frontendFile(DASHBOARD_PAGE);
      expect(
        page.includes('key: "ui.panel.lovelace.editor.menu.raw_editor"') &&
          /value=\$\{\w+\.key\}/.test(page),
        "its lines no longer have their key for a value",
      );
      expect(
        /public lovelace\b/.test(page),
        "`hui-root` no longer has `lovelace`",
      );
    },
  },
  {
    what: "The template tool is `tools-template`, with a code editor in Jinja",
    why: "Open in VS Code on its toolbar takes the template along. Without that name, there is no button.",
    async check() {
      const page = await frontendFile(TEMPLATE_TOOL);
      expect(
        page.includes('@customElement("tools-template")') &&
          /<ha-code-editor\s+mode="jinja2"/.test(page),
        "the template tool is another element, or its editor in another mode",
      );
    },
  },
  {
    what: "The routes of Home Assistant load the rows of its Repairs page",
    why: "Fix in Spook's panel opens a repair on top of it, with `ha-config-repairs`. When no page loaded that yet, the panel gets there through `partial-panel-resolver`, which the panel is in, and then through `ha-panel-config`: by the `load` of their `routerOptions`.",
    async check() {
      const resolver = await frontendFile(
        "src/layouts/partial-panel-resolver.ts",
      );
      expect(
        /@customElement\("partial-panel-resolver"\)\s*class \w+ extends HassRouterPage/.test(
          resolver,
        ),
        "partial-panel-resolver is no router anymore",
      );
      expect(
        /config: \{\s*load: \(\) => import\("\.\.\/panels\/config\/ha-panel-config"\)/.test(
          resolver,
        ) && /routes\[panel\.url_path\] = /.test(resolver),
        "partial-panel-resolver has no route that loads ha-panel-config",
      );
      const router = await frontendFile("src/layouts/hass-router-page.ts");
      expect(
        /protected createRenderRoot\(\) \{\s*return this;/.test(router) &&
          /this\.appendChild\(panelEl\);/.test(router),
        "a router no longer has its page as a plain child, for `closest`",
      );
      const settings = await frontendFile(
        "src/panels/config/ha-panel-config.ts",
      );
      expect(
        /protected routerOptions: RouterOptions = \{/.test(settings) &&
          /\n {6}repairs: \{\s*tag: "[^"]+",\s*load: \(\) => import\("\.\/repairs\/ha-config-repairs-dashboard"\)/.test(
            settings,
          ),
        "ha-panel-config has no repairs route that loads the Repairs page",
      );
      const page = await frontendFile(
        `${REPAIRS}/ha-config-repairs-dashboard.ts`,
      );
      expect(
        page.includes('import "./ha-config-repairs";'),
        "the Repairs page no longer imports ha-config-repairs",
      );
    },
  },
  {
    what: "`ha-config-repairs` opens the dialog of the repair whose row is pressed",
    why: "Spook's panel hands it one repair, finds the row that holds it as `issue`, and presses that: Home Assistant then picks the dialog. The element sits in the custom panel, so what it does not get from `hass` it has to find above that: on the root element. Without it, Fix goes to the Repairs page.",
    async check() {
      const rows = await frontendFile(`${REPAIRS}/ha-config-repairs.ts`);
      expect(
        rows.includes('@customElement("ha-config-repairs")') &&
          /public narrow\b/.test(rows) &&
          /public repairsIssues\?: RepairsIssue\[\]/.test(rows),
        "ha-config-repairs no longer takes `narrow` and `repairsIssues`",
      );

      // Up to 2026.12 it took `hass`, which the panel hands it. Since 2027.1
      // it reads Lit contexts, which the root element provides: every one of
      // them has to come from there, or a row draws without it.
      const contexts = Array.from(
        rows.matchAll(/@consume\(\{\s*context: (\w+)/g),
        (match) => match[1]!,
      );
      // Shortcuts like `@consumeLocalize()` read the contexts of their file.
      if (/@consume\w+\(/.test(rows)) {
        const shortcuts = await frontendFile(
          "src/common/decorators/consume-context-entry.ts",
        );
        const imported = /import \{([^}]*)\} from "\.\.\/\.\.\/data\/context";/
          .exec(shortcuts)?.[1]
          ?.match(/\w+Context\b/g);
        expect(
          imported !== undefined,
          "the shortcuts of `@consume` no longer say which contexts they read",
        );
        contexts.push(...imported!);
      }
      expect(
        /public hass!/.test(rows) || contexts.length > 0,
        "ha-config-repairs takes no `hass` and reads no context: where does it get Home Assistant from?",
      );

      if (contexts.length > 0) {
        const root = await frontendFile("src/state/hass-element.ts");
        expect(
          /\n {2}contextMixin,/.test(root),
          "the root element no longer provides the contexts",
        );
        const provided = await frontendFile("src/state/context-mixin.ts");
        const missing = contexts.filter(
          (context) => !new RegExp(`context: ${context}\\b`).test(provided),
        );
        expect(
          missing.length === 0,
          `the root element does not provide ${[...new Set(missing)].join(", ")}`,
        );
      }
      expect(
        /\.issue=\$\{issue\}[\s\S]*?@click=\$\{this\._openShowMoreDialog\}/.test(
          rows,
        ),
        "a row no longer holds its `issue`, or no longer opens it when pressed",
      );
    },
  },
  {
    what: "A dialog opens on a `show-dialog` event, with its `dialogImport`",
    why: "Spook's panel holds that event of `ha-config-repairs` until the dialog is loaded, and sends it on as it was. A dialog that cannot load then ends on the Repairs page, not in nothing.",
    async check() {
      const manager = await frontendFile("src/dialogs/make-dialog-manager.ts");
      expect(
        /addEventListener\(\s*"show-dialog"/.test(manager) &&
          /dialogImport,[\s\S]*?\} = e\.detail;/.test(manager),
        "the dialog manager no longer reads `dialogImport` from `show-dialog`",
      );
      for (const path of [
        `${REPAIRS}/show-repair-issue-dialog.ts`,
        "src/dialogs/config-flow/show-dialog-data-entry-flow.ts",
      ]) {
        const show = await frontendFile(path);
        expect(
          /fireEvent\(element, "show-dialog", \{[\s\S]*?dialogImport:/.test(
            show,
          ),
          `${path} no longer fires \`show-dialog\` with a \`dialogImport\``,
        );
      }
      const hass = await frontendFile("src/types.ts");
      expect(
        hass.includes("loadFragmentTranslation(fragment: string)"),
        "`hass` no longer has loadFragmentTranslation, for the words of Settings",
      );
    },
  },
];

let failed = 0;
console.log(
  `Spook in the code editor, the menus and its panel, against home-assistant/frontend@${REF}\n`,
);
for (const { what, why, check } of CHECKS) {
  try {
    await check();
    console.log(`✅ ${what}`);
  } catch (error) {
    failed += 1;
    console.log(
      `❌ ${what}\n   ${(error as Error).message}\n   Why it matters: ${why}`,
    );
  }
}

if (failed) {
  console.log(
    `\n${failed} of ${CHECKS.length} failed. Where they fail, Spook stays out of the code editor and the menus, and Fix in its panel goes to the Repairs page.`,
  );
  process.exit(1);
}
console.log(`\nAll ${CHECKS.length} hold.`);
