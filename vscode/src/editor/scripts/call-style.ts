import { t } from "../../i18n.ts";
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { actionSteps } from "../completion/action-position.ts";
import { directScript } from "./identities.ts";
import { scriptTarget } from "./target.ts";

type Scripts = {
  action(entity: string): string | undefined;
  entity(action: string): string | undefined;
};
type Change = { start: number; end: number; text: string };
const allowed = new Set([
  "action",
  "service",
  "target",
  "data",
  "alias",
  "note",
  "enabled",
  "continue_on_error",
]);
const targets = [
  "entity_id",
  "area_id",
  "device_id",
  "label_id",
  "floor_id",
  "exclude",
];

function literal(text: string, value: unknown) {
  if (
    !isScalar(value) ||
    !value.range ||
    typeof value.value !== "string" ||
    !/^script\.[a-z0-9_]+$/.test(value.value)
  )
    return;
  const [start, end] = value.range;
  const raw = text.slice(start, end);
  if (
    raw !== value.value &&
    raw !== "'" + value.value + "'" &&
    raw !== '"' + value.value + '"'
  )
    return;
  return { id: value.value, start, end, raw };
}

function key(map: YAMLMap, name: string) {
  for (const { key } of map.items)
    if (isScalar(key) && key.value === name) return key.range?.[0];
}

// Leave comments on removed keys as standalone comments.
function removeLine(text: string, pos: number): Change | undefined {
  const start = text.lastIndexOf("\n", pos - 1) + 1;
  const end = text.indexOf("\n", pos) + 1 || text.length;
  const indent = text.slice(start, pos);
  if (!/^ *$/.test(indent)) return;
  const line = text.slice(pos, end);
  const comment = line.indexOf("#");
  return { start, end, text: comment < 0 ? "" : indent + line.slice(comment) };
}

// When the last value is empty, YAML counts the indentation of the next line as
// part of the mapping. That line belongs to the step.
function mappingEnd(text: string, start: number, end: number) {
  return start + text.slice(start, end).replace(/\n +$/, "\n").length;
}

function transform(
  text: string,
  step: YAMLMap,
  offset: number,
  scripts: Scripts,
) {
  if (
    step.flow ||
    step.has("action") === step.has("service") ||
    step.items.some(
      ({ key }) => !isScalar(key) || !allowed.has(String(key.value)),
    )
  )
    return;
  const name = step.has("action") ? "action" : "service";
  const call = literal(text, step.get(name, true));
  const pos = key(step, name);
  if (!call || pos === undefined) return;
  const line = text.lastIndexOf("\n", pos - 1) + 1;
  const end = text.indexOf("\n", pos);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const stop = end < 0 ? text.length : end - (text[end - 1] === "\r" ? 1 : 0);
  if (offset < line || offset > stop || call.end > stop) return;

  const launch = call.id === "script.turn_on";
  const changes: Change[] = [];
  let id = call.id;
  if (launch) {
    const target = step.get("target", true);
    const targetKey = key(step, "target");
    if (!isMap(target) || target.items.length !== 1 || targetKey === undefined)
      return;
    const entity = target.get("entity_id", true);
    const script = literal(text, isSeq(entity) ? entity.items[0] : entity);
    const header = removeLine(text, targetKey);
    if (!script || !header || scriptTarget(step) !== script.id) return;
    const action = scripts.action(script.id);
    if (!action || !directScript(action)) return;
    changes.push(header);
    if (!target.flow) {
      const row = removeLine(text, key(target, "entity_id")!);
      if (!row) return;
      if (isSeq(entity) && !entity.flow) {
        const dash = text.lastIndexOf("-", script.start);
        if (dash < row.end) return;
        const item = removeLine(text, dash);
        if (!item || script.end > item.end) return;
        changes.push(item);
      } else if (script.end > row.end) return;
      changes.push(row);
    } else if (!target.range || target.range[1] > header.end) return;
    id = action;
    changes.push({
      start: call.start,
      end: call.end,
      text:
        call.raw === call.id
          ? script.raw.replace(script.id, id)
          : call.raw.replace(call.id, id),
    });
  } else {
    if (step.has("target") || !directScript(id)) return;
    const entity = scripts.entity(id);
    if (!entity || !/^script\.[a-z0-9_]+$/.test(entity)) return;
    const indent = " ".repeat(pos - line);
    changes.push({
      start: call.start,
      end: stop,
      text:
        call.raw.replace(id, "script.turn_on") +
        text.slice(call.end, stop) +
        eol +
        indent +
        "target:" +
        eol +
        indent +
        "  entity_id: " +
        call.raw.replace(id, entity),
    });
  }

  const data = step.get("data", true);
  if (step.has("data")) {
    if (!isMap(data) || !data.range) return;
    const args = launch ? data.get("variables", true) : data;
    if (
      !isMap(args) ||
      !args.range ||
      targets.some((k) => args.has(k)) ||
      args.items.some(
        ({ key }) =>
          !isScalar(key) ||
          typeof key.value !== "string" ||
          key.value.includes("{"),
      )
    )
      return;
    if (launch) {
      const at = key(data, "variables");
      if (data.items.length !== 1 || at === undefined) return;
      if (data.flow) {
        const [start, end] = data.range;
        if (text.slice(start, end).includes("\n")) return;
        changes.push({
          start,
          end,
          text: text.slice(args.range[0], args.range[1]),
        });
      } else {
        const header = removeLine(text, at);
        if (!header) return;
        if (args.flow) {
          if (args.range[0] >= header.end) return;
          changes.push({ start: at, end: args.range[0], text: "" });
        } else {
          changes.push(header);
          const first = args.range[0];
          const start = text.lastIndexOf("\n", first - 1) + 1;
          const end = mappingEnd(text, first, args.range[1]);
          const width = first - start - (at - header.start);
          if (width <= 0) return;
          changes.push({
            start,
            end,
            text: text
              .slice(start, end)
              .replace(new RegExp("^ {" + width + "}", "gm"), ""),
          });
        }
      }
    } else {
      const start = data.range[0];
      const end = mappingEnd(text, start, data.range[1]);
      const raw = text.slice(start, end);
      if (data.flow && raw.includes("\n")) return;
      const indent = " ".repeat(start - text.lastIndexOf("\n", start - 1) - 1);
      changes.push({
        start,
        end,
        text: data.flow
          ? "{variables: " + raw + "}"
          : "variables:" +
            eol +
            indent +
            "  " +
            raw.replace(/\n(?=.)/g, "\n  "),
      });
    }
  }
  return {
    id,
    title: launch
      ? t("Call {0} and wait for it to finish", id)
      : t("Start {0} without waiting", id),
    changes,
  };
}

export function scriptCallFix(text: string, offset: number, scripts: Scripts) {
  const doc = parseDocument(text, { prettyErrors: false, logLevel: "error" });
  const root = doc.contents;
  if (
    doc.errors.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    (root.has("actions") && root.has("action"))
  )
    return;
  let unsafe = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isScalar(node) || isMap(node) || isSeq(node)) &&
        (node.tag || node.anchor || (isMap(node) && node.has("<<"))))
    ) {
      unsafe = true;
      return visit.BREAK;
    }
  });
  if (unsafe) return;
  for (const [index, step] of [...actionSteps(root)].entries()) {
    const fix = transform(text, step, offset, scripts);
    if (!fix) continue;
    let result = text;
    let following = text.length;
    for (const edit of [...fix.changes].sort((a, b) => b.start - a.start)) {
      if (edit.end > following) return;
      following = edit.start;
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    }
    const updated = parseDocument(result, {
      prettyErrors: false,
      logLevel: "error",
    });
    if (updated.errors.length || !isMap(updated.contents)) return;
    const next = [...actionSteps(updated.contents)][index];
    if (!next) return;
    // A block scalar can remain valid YAML while indentation changes its value.
    if (JSON.stringify(inputs(step)) !== JSON.stringify(inputs(next))) return;
    if (JSON.stringify(settings(step)) !== JSON.stringify(settings(next)))
      return;
    return fix;
  }
}

// Everything about the step that a different way of calling leaves alone.
function settings(step: YAMLMap) {
  const rewritten = new Set(["action", "service", "target", "data"]);
  return step.items.filter(
    ({ key }) => !isScalar(key) || !rewritten.has(String(key.value)),
  );
}

function inputs(step: YAMLMap) {
  const data = step.get("data", true);
  if (!isMap(data)) return;
  const action = step.get("action") ?? step.get("service");
  return action === "script.turn_on" ? data.get("variables") : data;
}
