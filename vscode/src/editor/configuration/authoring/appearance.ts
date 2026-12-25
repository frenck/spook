import {
  isAlias,
  isMap,
  isScalar,
  type Node,
  type Pair,
  type YAMLMap,
} from "yaml";

import { t } from "../../../i18n.ts";
import { lineStart } from "../../yaml/lines.ts";
import { primitiveText } from "../../yaml/plain.ts";
import type { Analysis, Section } from "./types.ts";

type Entry = { key: string; description: string };

// Frontend themes, as `frontend/helpers.py` validates them: every variable
// takes one value, and `modes` holds `light`, `dark` or both.
const MODES: Entry = {
  key: "modes",
  description: t(
    "Variables for the light and dark mode of this theme. They override the variables of the theme itself.",
  ),
};
const MODE_KEYS: Entry[] = [
  {
    key: "light",
    description: t("Variables used when the frontend is in light mode."),
  },
  {
    key: "dark",
    description: t("Variables used when the frontend is in dark mode."),
  },
];

// A theme takes any CSS variable of the frontend. These are the ones most
// themes set; Home Assistant adds the leading `--` itself.
const VARIABLES: Entry[] = [
  [
    "primary-color",
    t("Main color of the interface, like the header and buttons."),
  ],
  [
    "accent-color",
    t("Color for highlights, like sliders and toggles that are on."),
  ],
  [
    "primary-background-color",
    t("Background of the dashboard behind the cards."),
  ],
  [
    "secondary-background-color",
    t(
      "Background of secondary surfaces, like dialogs and the more info header.",
    ),
  ],
  ["card-background-color", t("Background of cards.")],
  ["primary-text-color", t("Color of the main text.")],
  [
    "secondary-text-color",
    t("Color of secondary text, like descriptions and timestamps."),
  ],
  [
    "text-primary-color",
    t("Text on top of the primary color, like the header title."),
  ],
  ["disabled-text-color", t("Color of disabled text.")],
  ["divider-color", t("Color of dividing lines.")],
  ["error-color", t("Color for errors.")],
  ["warning-color", t("Color for warnings.")],
  ["success-color", t("Color for success.")],
  ["info-color", t("Color for information.")],
  ["state-icon-color", t("Color of entity icons in their default state.")],
  ["state-icon-active-color", t("Color of entity icons when they are active.")],
  ["app-header-background-color", t("Background of the dashboard header.")],
  ["app-header-text-color", t("Text color of the dashboard header.")],
  ["sidebar-background-color", t("Background of the sidebar.")],
  ["sidebar-text-color", t("Text color of the sidebar.")],
  ["sidebar-icon-color", t("Icon color of the sidebar.")],
  [
    "sidebar-selected-icon-color",
    t("Icon color of the selected sidebar item."),
  ],
  [
    "ha-card-background",
    t("Background of cards, overriding the card background color."),
  ],
  ["ha-card-border-radius", t("Corner radius of cards, like 12px.")],
  ["ha-card-border-width", t("Border width of cards, like 1px.")],
  ["ha-card-border-color", t("Border color of cards.")],
  ["ha-card-box-shadow", t("Shadow of cards, or none.")],
].map(([key, description]) => ({ key, description }));

// Entity customization, as `core_config.py` validates it: friendly_name and
// assumed_state are checked, any other attribute is passed on as is.
const ATTRIBUTES: Entry[] = [
  {
    key: "friendly_name",
    description: t("Name shown for the entity in the frontend."),
  },
  { key: "icon", description: t("Icon for the entity, like mdi:lamp.") },
  {
    key: "entity_picture",
    description: t("URL of a picture shown instead of the icon."),
  },
  {
    key: "assumed_state",
    description: t(
      "Show separate on and off buttons, because the state can't be read back. true or false.",
    ),
  },
  {
    key: "device_class",
    description: t(
      "Device class, changing how the frontend shows the state and its icon.",
    ),
  },
  { key: "unit_of_measurement", description: t("Unit shown with the state.") },
];

const BOOLEANS = new Set([
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  "enable",
  "disable",
  "1",
  "0",
]);
const ENTITY_ID = /^(?!.+__)(?!_)[\da-z_]+(?<!_)\.(?!_)[\da-z_]+(?<!_)$/;
const DOMAIN = /^(?!.+__)(?!_)[\da-z_]+(?<!_)$/;

const CUSTOMIZE = new Set(["customize", "customize_domain", "customize_glob"]);

export function appearance(section: Section): Analysis {
  const analysis: Analysis = {
    symbols: [],
    issues: [],
    fields: [],
    suggestions: () => [],
  };
  const { domain, node, named, text } = section;
  if (domain !== "themes" && !CUSTOMIZE.has(domain)) return analysis;

  const themes = domain === "themes";
  const report = (target: unknown, message: string) => {
    const [start, end] = span(target) ?? [0, 0];
    analysis.issues.push({ start, end, message });
  };
  const explain = (key: unknown, entry: Entry | undefined) => {
    const range = span(key);
    if (entry && range) {
      analysis.fields.push({
        start: range[0],
        end: range[1],
        label: entry.key,
        description: entry.description,
      });
    }
  };

  // An include_dir_named file holds one entry, named after the file.
  const entries: { name: string; key: unknown; value: unknown }[] = [];
  if (named !== undefined) {
    entries.push({ name: named, key: node, value: node });
  } else if (isMap(node)) {
    for (const pair of node.items)
      entries.push({
        name: keyText(pair.key),
        key: pair.key,
        value: pair.value,
      });
  } else if (scalar(node) != null) {
    report(
      node,
      themes
        ? t("Themes take a mapping of theme names to their variables.")
        : t(
            "{0} takes a mapping of what to customize to its attributes.",
            domain,
          ),
    );
  }

  for (const entry of entries) {
    const range = span(entry.value) ?? span(entry.key) ?? [0, text.length];
    const symbol = {
      label: entry.name,
      start: span(entry.key)?.[0] ?? range[0],
      end: range[1],
    };

    if (themes) {
      analysis.symbols.push({ ...symbol, detail: t("theme") });
      theme(entry.value, entry.key, report, explain);
      continue;
    }

    if (named === undefined) checkTarget(domain, entry.name, entry.key, report);
    const friendly = isMap(entry.value)
      ? scalar(entry.value.get("friendly_name", true))
      : undefined;
    analysis.symbols.push({
      ...symbol,
      detail:
        friendly == null || typeof friendly === "object"
          ? undefined
          : String(friendly),
    });
    customization(entry.value, entry.key, report, explain);
  }

  analysis.suggestions = (offset) => suggest(section, offset);
  return analysis;
}

type Report = (target: unknown, message: string) => void;
type Explain = (key: unknown, entry: Entry | undefined) => void;

function theme(
  body: unknown,
  owner: unknown,
  report: Report,
  explain: Explain,
) {
  if (!isMap(body)) {
    report(
      filled(body) ?? owner,
      t("A theme takes a mapping of variables to their values."),
    );
    return;
  }

  for (const pair of body.items) {
    const name = keyText(pair.key);
    if (name !== "modes") {
      variable(pair, report, explain);
      continue;
    }

    explain(pair.key, MODES);
    if (!isMap(pair.value)) {
      report(
        filled(pair.value) ?? pair.key,
        t("modes takes light, dark or both, each with their variables."),
      );
      continue;
    }

    const modes = pair.value.items.map((item) => scalar(item.key));
    if (!modes.includes("light") && !modes.includes("dark"))
      report(pair.key, t("modes needs light, dark or both."));

    for (const mode of pair.value.items) {
      const entry = MODE_KEYS.find(
        (candidate) => candidate.key === scalar(mode.key),
      );
      if (!entry) {
        report(mode.key, t("Only light and dark go under modes."));
        continue;
      }

      explain(mode.key, entry);
      if (!isMap(mode.value)) {
        report(
          filled(mode.value) ?? mode.key,
          t("{0} takes a mapping of variables to their values.", entry.key),
        );
        continue;
      }
      for (const item of mode.value.items) variable(item, report, explain);
    }
  }
}

function variable(pair: Pair, report: Report, explain: Explain) {
  const name = keyText(pair.key);
  explain(
    pair.key,
    VARIABLES.find((entry) => entry.key === name),
  );

  if (name.startsWith("--"))
    report(
      pair.key,
      t(
        "Leave out the leading --: Home Assistant adds it, so this becomes --{0}.",
        name,
      ),
    );
  if (!isScalar(pair.value) || pair.value.value == null) {
    report(
      filled(pair.value) ?? pair.key,
      t("{0} takes a single value, like a color.", name),
    );
  }
}

function checkTarget(
  domain: string,
  name: string,
  key: unknown,
  report: Report,
) {
  if (domain === "customize" && !ENTITY_ID.test(name.toLowerCase())) {
    report(
      key,
      t(
        "{0} is not a valid entity ID. Use customize_domain for a whole domain, or customize_glob for a pattern.",
        name,
      ),
    );
  }
  if (domain === "customize_domain" && !DOMAIN.test(name)) {
    report(
      key,
      t(
        "{0} is not a domain. customize_domain matches whole domains, like light. Use customize for one entity.",
        name,
      ),
    );
  }
}

function customization(
  body: unknown,
  owner: unknown,
  report: Report,
  explain: Explain,
) {
  if (!isMap(body)) {
    report(
      filled(body) ?? owner,
      t("Customization takes a mapping of attributes to their values."),
    );
    return;
  }

  for (const pair of body.items) {
    const name = scalar(pair.key);
    explain(
      pair.key,
      ATTRIBUTES.find((entry) => entry.key === name),
    );

    const value = isScalar(pair.value) ? pair.value.value : undefined;
    if (
      name === "friendly_name" &&
      (value == null || typeof value === "object")
    ) {
      report(filled(pair.value) ?? pair.key, t("friendly_name takes a name."));
    }
    if (name === "assumed_state" && !isBoolean(value)) {
      report(
        filled(pair.value) ?? pair.key,
        t("assumed_state takes true or false."),
      );
    }
  }
}

function isBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return true;
  if (typeof value === "number") return value === 0 || value === 1;
  return typeof value === "string" && BOOLEANS.has(value.toLowerCase());
}

// Work out where the cursor is from the keys above it, so a key typed on a
// new line, not in the document yet, still gets suggestions.
function suggest(section: Section, offset: number): Entry[] {
  const { domain, node, named, text } = section;
  const root = isMap(node) ? node : undefined;
  const first = root?.items[0]?.key;
  const firstStart = span(first)?.[0];

  let rootStart = 0;
  let rootColumn = 0;
  if (firstStart !== undefined) {
    rootStart = lineStart(text, firstStart);
    rootColumn = firstStart - rootStart;
  } else if (named === undefined) {
    return [];
  }
  if (offset < rootStart) return [];

  const path = ancestors(text, offset, rootStart, rootColumn);
  if (!path) return [];
  if (named !== undefined) path.unshift(named);

  const present = new Set(
    keys(lookup(root, named === undefined ? path : path.slice(1))),
  );
  const fresh = (entries: Entry[]) =>
    entries.filter((entry) => !present.has(entry.key));

  if (domain === "themes") {
    if (path.length === 1) return fresh([MODES, ...VARIABLES]);
    if (path.length === 2 && path[1] === "modes") return fresh(MODE_KEYS);
    if (
      path.length === 3 &&
      path[1] === "modes" &&
      (path[2] === "light" || path[2] === "dark")
    )
      return fresh(VARIABLES);
    return [];
  }

  return path.length === 1 ? fresh(ATTRIBUTES) : [];
}

// The keys from the section root down to the cursor, or undefined when the
// cursor is outside the section.
function ancestors(
  text: string,
  offset: number,
  rootStart: number,
  rootColumn: number,
): string[] | undefined {
  const start = lineStart(text, offset);
  const before = text.slice(start, offset);
  let column =
    before.trim() === ""
      ? before.length
      : before.length - before.trimStart().length;
  if (column < rootColumn) return undefined;

  const path: string[] = [];
  let end = start - 1;
  while (column > rootColumn && end >= 0) {
    const begin = lineStart(text, end);
    const line = text.slice(begin, end);
    end = begin - 1;

    const content = line.trimStart();
    if (content === "" || content.startsWith("#")) continue;

    const indent = line.length - content.length;
    if (indent >= column) continue;
    if (indent < rootColumn || begin < rootStart) return undefined;

    const key = /^(["']?)(.+?)\1\s*:(\s|$)/.exec(content);
    if (!key) return undefined;
    path.unshift(key[2]);
    column = indent;
  }

  return column === rootColumn ? path : undefined;
}

function lookup(root: YAMLMap | undefined, path: string[]): unknown {
  let current: unknown = root;
  for (const key of path)
    current = isMap(current) ? current.get(key, true) : undefined;
  return current;
}

function keys(node: unknown): string[] {
  return isMap(node) ? node.items.map((pair) => String(scalar(pair.key))) : [];
}

// The parser keeps an empty value as a null scalar of no length.
function filled(node: unknown): unknown {
  const range = span(node);
  return isScalar(node) && node.value == null && range?.[0] === range?.[1]
    ? undefined
    : node;
}

// An alias as a key shows the way it is written.
function keyText(key: unknown) {
  return isAlias(key) ? `*${key.source}` : (primitiveText(scalar(key)) ?? "");
}

function scalar(node: unknown): unknown {
  return isScalar(node) ? node.value : node;
}

function span(node: unknown): [number, number] | undefined {
  const range = (node as Node | null | undefined)?.range;
  return range ? [range[0], range[1]] : undefined;
}
