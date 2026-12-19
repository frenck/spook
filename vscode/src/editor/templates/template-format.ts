import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  parseDocument,
  visit,
  type Scalar,
} from "yaml";

type Span = { start: number; end: number };
type Template = Span & { node: Scalar<string> };

const containers = new Set([
  "choose",
  "default",
  "sequence",
  "parallel",
  "repeat",
  "then",
  "else",
  "if",
  "while",
  "until",
  "conditions",
  "condition",
  "wait_for_trigger",
]);

function templateField(path: string[]) {
  const section = path[0];
  if (section === "variables" || section === "trigger_variables")
    return path.length === 2;
  if (
    ![
      "action",
      "actions",
      "sequence",
      "condition",
      "conditions",
      "trigger",
      "triggers",
    ].includes(section)
  )
    return false;
  const field = path.at(-1);
  const fields = path.slice(1, -1);
  if (
    ["data", "data_template", "target", "variables"].includes(
      fields.at(-1) ?? "",
    )
  )
    fields.pop();
  else if (field !== "value_template" && field !== "wait_template")
    return false;
  return fields.every((key) => containers.has(key));
}

// Only replace a block's one content line. Keep its header, indentation,
// chomping and final newline, leaving ambiguous multiline folds alone.
function encode(raw: string, value: string) {
  if (raw.startsWith('"')) return JSON.stringify(value);
  if (raw.startsWith("'") && !/[\r\n]/.test(value))
    return "'" + value.replaceAll("'", "''") + "'";
  const block = /^([>|][^\n]*\n +)[^\r\n]+((?:\r?\n)*)$/.exec(raw);
  if (block && !/[\r\n]/.test(value.trimEnd()))
    return block[1] + value.replace(/\n+$/, "") + block[2];
  return;
}

function read(text: string, selection?: Span) {
  const doc = parseDocument(text, { stringKeys: true });
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(doc.contents) ||
    doc.contents.has("views") ||
    doc.contents.has("strategy") ||
    doc.contents.has("use_blueprint")
  )
    return;
  const templates: Template[] = [];
  let safe = true;
  visit(doc, {
    Node(key, node, parents) {
      if (isAlias(node) || node.anchor || node.tag) {
        safe = false;
        return visit.BREAK;
      }
      if (
        key !== "value" ||
        !isScalar(node) ||
        typeof node.value !== "string" ||
        !node.range ||
        !/\{[{%]/.test(node.value)
      )
        return;
      const [start, end] = node.range;
      if (selection && (start < selection.start || end > selection.end)) return;
      const path = parents
        .filter(isPair)
        .map((pair) => (isScalar(pair.key) ? String(pair.key.value) : ""));
      if (
        templateField(path) &&
        encode(text.slice(start, end), node.value) !== undefined
      )
        templates.push({ start, end, node: node as Scalar<string> });
    },
  });
  if (safe) return { doc, templates };
}

export async function formatTemplates(
  text: string,
  format: (value: string) => Promise<string | undefined>,
  selection?: Span,
): Promise<string> {
  if (!/\{[{%]/.test(text)) return text;
  const source = read(text, selection);
  if (!source?.templates.length) return text;

  const values = new Map<string, Promise<string | undefined>>();
  for (const { node } of source.templates) {
    if (values.size >= 12) break;
    if (!values.has(node.value) && node.value.length <= 8192)
      values.set(
        node.value,
        format(node.value).catch(() => undefined),
      );
  }
  let output = "";
  let offset = 0;
  for (const { start, end, node } of source.templates) {
    const value = await values.get(node.value);
    if (!value || value === node.value) continue;
    const replacement = encode(text.slice(start, end), value);
    if (replacement === undefined) continue;
    output += text.slice(offset, start) + replacement;
    offset = end;
    node.value = value;
  }
  if (!offset) return text;
  output += text.slice(offset);
  // Only scalar spans changed. Verify the resulting YAML against the exact
  // decoded values approved by the connected formatter.
  const result = read(output);
  return result &&
    JSON.stringify(result.doc.toJS()) === JSON.stringify(source.doc.toJS())
    ? output
    : text;
}
