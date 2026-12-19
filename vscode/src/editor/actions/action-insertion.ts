import { isMap, parseDocument, visit } from "yaml";
import { actionSteps } from "../completion/action-position.ts";
import type { CompletionSource } from "../completion/source.ts";
import type { Details } from "./action-model.ts";

// Verify the proposed row's position in the parsed sequence. A key named
// "actions" in arbitrary data or a template is not an insertion point.
export function actionSlot(
  { kind, text, start }: CompletionSource,
  offset: number,
) {
  if (kind !== "automation" && kind !== "script") return;
  const cursor = offset - start;
  if (cursor < 0 || cursor > text.length) return;
  const lineStart = cursor ? text.lastIndexOf("\n", cursor - 1) + 1 : 0;
  const next = text.indexOf("\n", cursor);
  const line = text
    .slice(lineStart, next < 0 ? undefined : next)
    .replace(/\r$/, "");
  const empty = /^( *)(?:- *(?:(?:action|service): *)?)?$/.exec(line);
  const list =
    /^( *(?:- +)?(?:actions?|sequence|then|else|default|parallel):) *\[ *\] *$/.exec(
      line,
    );
  if (!empty && !list) return;
  const from = lineStart + (list ?? empty)![1].length;
  const end = lineStart + line.length;
  const indent = " ".repeat(list ? line.search(/[a-z]/) + 2 : from - lineStart);
  const prefix = list ? "\n" + indent : "";
  const probe =
    text.slice(0, from) + prefix + "- action: spook.probe" + text.slice(end);
  const doc = parseDocument(probe, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  const root = doc.contents;
  if (
    doc.errors.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    root.has("sequence") !== (kind === "script")
  )
    return;
  const position = from + prefix.length + 2;
  let reused = false;
  visit(doc, {
    Node(_, node) {
      if (!node.range || node.range[0] > position || node.range[1] <= position)
        return visit.SKIP;
      if (node.anchor || node.tag) {
        reused = true;
        return visit.BREAK;
      }
    },
  });
  if (reused) return;
  for (const step of actionSteps(root)) {
    if (
      step.range?.[0] === position &&
      step.items.length === 1 &&
      step.get("action") === "spook.probe"
    )
      return { start: from + start, end: end + start, prefix, indent };
  }
}

// Keep the section's absolute columns, including the first list item's dash.
// No example values, translations or arbitrary schema strings enter snippets.
export function actionSnippet(
  details: Details,
  { prefix, indent }: NonNullable<ReturnType<typeof actionSlot>>,
) {
  let index = 0;
  const lines = ["- action: " + details.id];
  if (details.target)
    lines.push("  target:", "    " + details.target + ": $" + ++index);
  const required = details.fields.filter(
    (field) => field.required && field.id !== details.target,
  );
  if (required.length) {
    lines.push("  data:");
    for (const { id } of required) {
      const key = /^(?:true|false|null|yes|no|on|off|[0-9].*)$/.test(id)
        ? '"' + id + '"'
        : id;
      lines.push("    " + key + ": $" + ++index);
    }
  }
  if (details.response) lines.push("  response_variable: $" + ++index);
  return prefix + lines.join("\n" + indent);
}
