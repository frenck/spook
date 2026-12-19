import {
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type YAMLMap,
} from "yaml";

export type SourceLines = {
  line: number;
  endLine: number;
  templateRange?: [number, number];
};

export type Observer = SourceLines & {
  kind: "trigger" | "condition" | "template";
  type: "subscribe_trigger" | "subscribe_condition" | "render_template";
  fields: Record<string, unknown>;
};

const limit = 24;
const entity = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const state = /^[^{}\r\n]{1,255}$/;

// Preview a direct state lookup or the hallway's numeric conditional. Never
// run arbitrary Jinja, loops or action configuration in the background.
const id = String.raw`(?:'[a-z0-9_]+\.[a-z0-9_]+'|"[a-z0-9_]+\.[a-z0-9_]+")`;
const value = String.raw`(?:'[^'{}\\\r\n]+'|"[^"{}\\\r\n]+")`;
const check = String.raw`is_state\(\s*${id}\s*,\s*${value}\s*\)`;
const number = String.raw`-?\d+(?:\.\d+)?`;
const simple = new RegExp(
  String.raw`^\s*\{\{\s*(?:states\(\s*${id}\s*\)|${check}|${number}\s+if\s+${check}\s+else\s+${number})\s*\}\}\s*$`,
);

function only(row: YAMLMap, keys: string[]) {
  return row.items.every(
    ({ key }) => isScalar(key) && keys.includes(String(key.value)),
  );
}

function config(row: YAMLMap, kind: "trigger" | "condition") {
  const ids = row.get("entity_id", true);
  const values = (isSeq(ids) ? ids.items : [ids]).map((v) =>
    isScalar(v) ? v.value : undefined,
  );
  if (
    !values.length ||
    values.length > 16 ||
    !values.every((v) => typeof v === "string" && entity.test(v))
  )
    return;
  const entity_id = isSeq(ids) ? values : values[0];
  const common = ["entity_id", "alias", "enabled"];
  if (kind === "trigger") {
    const key = row.has("trigger") ? "trigger" : "platform";
    if (
      row.get(key) !== "state" ||
      !only(row, [...common, key, "id", "from", "to"])
    )
      return;
    const trigger: Record<string, unknown> = { trigger: "state", entity_id };
    for (const field of ["from", "to"]) {
      if (!row.has(field)) continue;
      const match = row.get(field);
      if (typeof match !== "string" || !state.test(match)) return;
      trigger[field] = match;
    }
    return trigger;
  }
  const condition = row.get("condition");
  if (condition === "state" && only(row, [...common, "condition", "state"])) {
    const match = row.get("state");
    if (typeof match === "string" && state.test(match))
      return { condition, entity_id, state: match };
  }
  if (
    condition === "numeric_state" &&
    only(row, [...common, "condition", "above", "below"])
  ) {
    const result: Record<string, unknown> = { condition, entity_id };
    for (const field of ["above", "below"]) {
      if (!row.has(field)) continue;
      const threshold = row.get(field);
      if (typeof threshold !== "number" || !Number.isFinite(threshold)) return;
      result[field] = threshold;
    }
    if (row.has("above") || row.has("below")) return result;
  }
}

export function observers(text: string): Observer[] {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines, stringKeys: true });
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint")
  )
    return [];
  const result: Observer[] = [];
  const line = (offset: number) => lines.linePos(offset).line - 1;
  // YAML ranges are half-open and may include the final newline.
  const sourceLines = ([start, end]: number[]): SourceLines => ({
    line: line(start),
    endLine: line(end - 1),
  });
  const script = root.has("sequence");
  if (script && (root.has("actions") || root.has("action"))) return [];
  for (const kind of ["trigger", "condition", "action"] as const) {
    if (script && kind !== "action") continue;
    const plural = kind + "s";
    if (root.has(kind) && root.has(plural)) continue;
    const section = script
      ? root.get("sequence", true)
      : root.get(root.has(kind) ? kind : plural, true);
    for (const row of isSeq(section) ? section.items : [section]) {
      if (result.length >= limit) return result;
      if (
        !isMap(row) ||
        !row.range ||
        (row.has("enabled") && row.get("enabled") !== true)
      )
        continue;
      if (kind !== "action") {
        const observation = config(row, kind);
        if (observation)
          result.push({
            kind,
            type:
              kind === "trigger" ? "subscribe_trigger" : "subscribe_condition",
            ...sourceLines(row.range),
            fields: { [kind]: observation },
          });
        continue;
      }
      const action = row.get("action") ?? row.get("service");
      const data = row.get("data", true);
      if (typeof action !== "string" || !entity.test(action) || !isMap(data))
        continue;
      for (const { value } of data.items) {
        if (result.length >= limit) return result;
        if (
          !isScalar(value) ||
          !value.range ||
          typeof value.value !== "string" ||
          value.value.length > 512 ||
          !simple.test(value.value)
        )
          continue;
        result.push({
          kind: "template",
          type: "render_template",
          ...sourceLines(value.range),
          templateRange: [value.range[0], value.range[1]],
          fields: {
            template: value.value,
            strict: true,
            report_errors: true,
            timeout: 1,
          },
        });
      }
    }
  }
  return result;
}
