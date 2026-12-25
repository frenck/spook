import {
  isMap,
  isScalar,
  parseDocument,
  visit,
  type Scalar,
  type YAMLMap,
} from "yaml";
import { actionName, actionSteps } from "../../completion/action-position.ts";
import { inputKey } from "../../configuration/blueprints/usage.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { scalarAt } from "../../templates/template-position.ts";
import {
  possibleNames,
  templateNames,
} from "../../templates/template-names.ts";
import {
  variableDeclarations,
  variablesIn,
} from "../../variables/variable-scope.ts";

type Span = { start: number; end: number };
type Edit = Span & { text: string };

// A script input is for whoever runs the script. A variable is only for the
// automation or script itself.
export type Section = "fields" | "variables";

export type FixedValue = {
  root: YAMLMap;
  key: string;
  value: string | number | boolean;
  // The value as it is written, quotes included.
  raw: string;
  // Every place with the same value for the same setting.
  places: Span[];
  // Names that already mean something here.
  taken: Set<string>;
};

// Home Assistant gives these to every template.
const builtin = new Set([
  ...["states", "trigger", "this", "context", "wait", "repeat", "loop", "now"],
  ...["true", "false", "none", "and", "or", "not", "is", "in", "if", "else"],
  ...["True", "False", "None", "namespace", "range", "dict", "caller"],
  ...["varargs", "kwargs", "self", "pi", "e", "tau", "inf", "nan"],
]);

function parsed(text: string, kind: DocumentKind | undefined) {
  if (kind !== "automation" && kind !== "script") return;
  const { contents: root, errors } = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (errors.length || !isMap(root) || root.flow) return;
  if (root.has("use_blueprint") || root.has("sequence") !== (kind === "script"))
    return;
  return root;
}

type Setting = { key: string; node: Scalar };

function* settings(value: unknown): Generator<Setting> {
  if (!isMap(value) || value.tag || value.anchor) return;
  for (const { key, value: node } of value.items) {
    if (isMap(node)) yield* settings(node);
    if (isScalar(key) && isScalar(node)) yield { key: String(key.value), node };
  }
}

// The values of a step that can just as well be a template.
function* stepSettings(step: YAMLMap): Generator<Setting> {
  if (actionName(step)) {
    yield* settings(step.get("data", true));
    yield* settings(step.get("target", true));
  }
  const delay = step.get("delay", true);
  if (isScalar(delay)) yield { key: "delay", node: delay };
  const repeat = step.get("repeat", true);
  const count = isMap(repeat) && repeat.get("count", true);
  if (isScalar(count)) yield { key: "count", node: count };
}

function fixed(text: string, { node }: Setting) {
  const { value } = node;
  if (node.tag || node.anchor || !node.range) return false;
  if (text.slice(node.range[0], node.range[1]).includes("\n")) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  // Without these it fits in a template with either kind of quotes.
  return typeof value === "string" && !!value && !/['"\\{}\p{Cc}]/u.test(value);
}

// The fixed value at the cursor, for a name to take its place.
export function fixedValue(
  text: string,
  kind: DocumentKind | undefined,
  cursor: number,
): FixedValue | undefined {
  const root = parsed(text, kind);
  if (!root) return;

  const all = [...actionSteps(root)]
    .flatMap((step) => [...stepSettings(step)])
    .filter((setting) => fixed(text, setting));
  const own = all.find(
    ({ node: { range } }) => range![0] <= cursor && cursor <= range![1],
  );
  if (!own) return;
  const { key, node } = own;

  const places = all
    .filter((other) => other.key === key && other.node.value === node.value)
    .map(({ node: { range } }) => ({ start: range![0], end: range![1] }));
  const taken = new Set(builtin);
  for (const { name } of variableDeclarations(root, kind!)) taken.add(name);
  // A template can do without a name, like with a default. It would get this
  // value once something has that name.
  visit(root, {
    Scalar(_, { value, range }) {
      if (typeof value !== "string" || !range || !value.includes("{")) return;
      const names = possibleNames(text.slice(range[0], range[1]), value);
      for (const name of names) taken.add(name);
    },
  });
  return {
    root,
    key,
    value: node.value as FixedValue["value"],
    raw: text.slice(node.range![0], node.range![1]),
    places,
    taken,
  };
}

// A name that says what the value is, and that is still free.
export function suggestedName({ key, value, taken }: FixedValue) {
  const domain = key === "entity_id" && String(value).split(".")[0];
  const base = domain || key.replace(/_id$/, "");
  const start = /^[a-z_]\w*$/i.test(base) ? base : "value";
  let name = start;
  for (let i = 2; taken.has(name); i++) name = start + "_" + i;
  return name;
}

export function validName(name: string) {
  return /^[a-z_][a-z0-9_]*$/.test(name);
}

const targets = ["area_id", "device_id", "floor_id", "label_id"];

// What to pick the value with when someone runs the script.
function selector({ key, value }: FixedValue): string[] {
  if (typeof value === "boolean") return ["boolean:"];
  if (typeof value === "number") return ["number:", "  mode: box"];
  if (targets.includes(key)) return [key.slice(0, -3) + ":"];
  if (key === "entity_id" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value))
    return ["entity:", "  domain: " + value.split(".")[0]];
  if (/^\d+:\d\d:\d\d$/.test(value)) return ["duration:"];
  return ["text:"];
}

function fieldLines(name: string, picks: string[], fallback?: string) {
  const label = name.replaceAll("_", " ").trim() || name;
  return [
    inputKey(name) + ":",
    "  name: " + plainText(label[0].toUpperCase() + label.slice(1)),
    ...(fallback === undefined ? [] : ["  default: " + fallback]),
    "  selector:",
    ...picks.map((line) => "    " + line),
  ];
}

// A label of letters, digits and spaces only needs quotes when YAML would
// read it as something else.
function plainText(label: string) {
  return /^(?:yes|no|true|false|on|off|null|\d.*)$/i.test(label)
    ? JSON.stringify(label)
    : label;
}

function column(text: string, offset: number) {
  return offset - text.lastIndexOf("\n", offset - 1) - 1;
}

// Add lines to a section at the top level, and make that section when there
// is none.
function added(
  text: string,
  root: YAMLMap,
  section: Section,
  lines: string[],
): Edit | undefined {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const written = (indent: number) =>
    lines.map((line) => " ".repeat(indent) + line).join(newline);

  const pair = root.items.find(
    ({ key }) => isScalar(key) && key.value === section,
  );
  if (!pair) {
    const before = root.items.find(
      ({ key }) =>
        isScalar(key) &&
        ["sequence", "actions", "action"].includes(String(key.value)),
    );
    if (!isScalar(before?.key) || !before.key.range) return;
    const [start] = before.key.range;
    const indent = column(text, start);
    const lead = " ".repeat(indent);
    return {
      start,
      end: start,
      text: section + ":" + newline + written(indent + 2) + newline + lead,
    };
  }

  const { key, value } = pair;
  if (!isScalar(key) || !key.range) return;
  const indent = column(text, key.range[0]) + 2;
  if (isMap(value) && value.range && !value.tag && !value.anchor) {
    const [start, end] = value.range;
    if (!value.flow) {
      const last = start + text.slice(start, end).trimEnd().length;
      const at = lineEnd(text, last);
      const lead = column(text, start);
      return { start: at, end: at, text: newline + written(lead) };
    }
    if (value.items.length) return;
    const colon = text.lastIndexOf(":", start);
    const rest = text.slice(end, lineEnd(text, end));
    if (rest.trim()) return;
    return { start: colon + 1, end, text: newline + written(indent) };
  }
  if (value && !(isScalar(value) && value.value === null && !value.tag)) return;
  const at = lineEnd(text, key.range[1]);
  if (!/^\s*:\s*(?:#.*)?$/.test(text.slice(key.range[1], at))) return;
  return { start: at, end: at, text: newline + written(indent) };
}

function lineEnd(text: string, offset: number) {
  const newline = text.indexOf("\n", offset);
  const end = newline < 0 ? text.length : newline;
  return text[end - 1] === "\r" ? end - 1 : end;
}

function checked(text: string, edits: Edit[], section: Section, name: string) {
  edits.sort((a, b) => b.start - a.start);
  let result = text;
  for (const { start, end, text: value } of edits)
    result = result.slice(0, start) + value + result.slice(end);
  const { contents, errors } = parseDocument(result, {
    prettyErrors: false,
    logLevel: "error",
  });
  if (!errors.length && isMap(contents) && contents.hasIn([section, name]))
    return edits;
}

// Give the value a name, and use that name in every place that has it.
export function namedValue(
  text: string,
  found: FixedValue,
  section: Section,
  name: string,
): Edit[] | undefined {
  const { value, raw, places, root } = found;
  // Home Assistant shows the default of an input, but does not fill it in when
  // something else runs the script.
  const literal = typeof value === "string" ? "'" + value + "'" : value;
  const fallback = section === "fields" ? " | default(" + literal + ")" : "";
  const written = typeof value === "boolean" ? String(value) : raw;
  const lines =
    section === "fields"
      ? fieldLines(name, selector(found), written)
      : [inputKey(name) + ": " + written];
  const declaration = added(text, root, section, lines);
  if (!declaration) return;
  const reference = '"{{ ' + name + fallback + ' }}"';
  return checked(
    text,
    [declaration, ...places.map((place) => ({ ...place, text: reference }))],
    section,
    name,
  );
}

// A name in a template of a script that nothing provides yet.
export function missingInput(
  text: string,
  kind: DocumentKind | undefined,
  cursor: number,
): { name: string; edits: Edit[] } | undefined {
  if (kind !== "script") return;
  let start = cursor;
  let end = cursor;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  while (end < text.length && /\w/.test(text[end])) end++;
  const name = text.slice(start, end);
  if (!validName(name) || builtin.has(name)) return;
  // The light bulb asks this at every move of the cursor.
  const before = text.slice(0, start);
  const opened = Math.max(before.lastIndexOf("{{"), before.lastIndexOf("{%"));
  const closed = Math.max(before.lastIndexOf("}}"), before.lastIndexOf("%}"));
  if (opened <= closed) return;

  const root = parsed(text, kind);
  if (!root || !scalarAt(text, cursor)) return;
  const node = scalarNode(root, start);
  if (!node?.range) return;
  const [base] = node.range;
  const used = templateNames(text.slice(base, node.range[1])).some(
    (reference) => base + reference.start === start,
  );
  if (!used) return;
  if (variablesIn(root, base, kind).some((item) => item.name === name)) return;
  if (variableDeclarations(root, kind).some((item) => item.name === name))
    return;

  const edit = added(text, root, "fields", fieldLines(name, ["text:"]));
  const edits = edit && checked(text, [edit], "fields", name);
  if (edits) return { name, edits };
}

function scalarNode(root: YAMLMap, offset: number) {
  let found: Scalar | undefined;
  visit(root, {
    Scalar(key, node) {
      if (key === "key" || !node.range) return;
      if (offset < node.range[0] || offset >= node.range[1]) return;
      found = node;
      return visit.BREAK;
    },
  });
  return found;
}
