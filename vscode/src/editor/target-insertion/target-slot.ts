import { isMap, parseDocument, visit } from "yaml";

import { automationSlots } from "../automations/automation-rows.ts";
import type { CompletionSource } from "../completion/source.ts";

// Verify the proposed row's position in the parsed sequence. A key named
// "actions" in arbitrary data or a template is not an insertion point.
export function targetSlot(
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
  // A parallel branch can start its action list on the same line.
  // Keep the branch dash outside the replaced range in "- - action:".
  const empty =
    /^( *(?:- +(?=-))?)(?:- *(?:(action|service|trigger|platform|condition): *)?)?$/.exec(
      line,
    );
  const list =
    /^( *(?:- +){0,2}(?:triggers?|conditions?|wait_for_trigger|if|while|until|and|or|not|actions?|sequence|then|else|default|parallel):) *\[ *\] *$/.exec(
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
  for (const [section, row] of automationSlots(root, kind)) {
    if (
      row.range?.[0] !== position ||
      row.items.length !== 1 ||
      row.get("action") !== "spook.probe"
    )
      continue;
    if (section !== "step" && section !== "trigger" && section !== "condition")
      return;
    const scope: "action" | "trigger" | "condition" =
      section === "step" ? "action" : section;
    const key = empty?.[2];
    if (
      key &&
      key !== scope &&
      !(scope === "trigger" && key === "platform") &&
      !(scope === "action" && key === "service")
    )
      return;
    return {
      start: from + start,
      end: end + start,
      prefix,
      indent,
      kind: scope,
    };
  }
}

export type TargetSlot = NonNullable<ReturnType<typeof targetSlot>>;
