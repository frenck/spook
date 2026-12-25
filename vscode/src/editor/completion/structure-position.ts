import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

import {
  automationSlots,
  type Section,
} from "../automations/automation-rows.ts";
import type { DocumentKind } from "../drafts/draft.ts";

export type StructurePosition = {
  start: number;
  end: number;
  section: Section | "mode";
  existing: string[];
  indent: number;
  hasValue: boolean;
  comment?: true;
  selector?: string;
};

function siblings(row: YAMLMap, offset: number) {
  return row.items.flatMap(({ key }) =>
    isScalar(key) && key.range?.[0] !== offset && typeof key.value === "string"
      ? [key.value]
      : [],
  );
}

export function structurePosition(
  text: string,
  offset: number,
  kind: DocumentKind,
): StructurePosition | undefined {
  if (kind === "dashboard" || offset < 0 || offset > text.length) return;
  const lineStart = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
  const newline = text.indexOf("\n", offset);
  const line = text
    .slice(lineStart, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  const column = offset - lineStart;
  const prefix = /^ *mode:[ \t]+/.exec(line)?.[0];
  const mode =
    prefix &&
    /^(["']?)(\w*)\1[ \t]*(?:(?<=[ \t])#.*)?$/.exec(line.slice(prefix.length));
  if (prefix && mode && column >= prefix.length + mode[1].length) {
    const start = lineStart + prefix.length + mode[1].length;
    const end = start + mode[2].length;
    if (offset > end) return;
    const source = text.slice(0, start) + "value" + text.slice(end);
    const root = parseDocument(source, { stringKeys: true }).contents;
    if (!isMap(root) || root.has("use_blueprint")) return;
    const value = root.get("mode", true);
    if (!isScalar(value) || value.range?.[0] !== start - mode[1].length) return;
    return {
      start,
      end,
      section: "mode",
      existing: [],
      indent: line.indexOf("mode"),
      hasValue: true,
    };
  }

  const match = /^( *(?:- +)*)(\w*)(:(?=\s|$)|[ \t]*(?:#.*)?$)/.exec(line);
  if (!match) return;
  const indent = match[1].length;
  const start = lineStart + indent;
  const end = start + match[2].length;
  if (offset < start || offset > end) return;
  const hasValue = match[3] === ":";
  // Give an incomplete key a node, then check its exact source offset.
  // A line inside a comment or block scalar can never be that mapping key.
  const source =
    text.slice(0, start) + (hasValue ? "key" : "key: ") + text.slice(end);
  const root = parseDocument(source, { stringKeys: true }).contents;
  if (!isMap(root) || root.has("use_blueprint")) return;
  for (const [section, row, selector] of automationSlots(root, kind)) {
    if (!row.items.some(({ key }) => isScalar(key) && key.range?.[0] === start))
      continue;
    const result: StructurePosition = {
      start,
      end,
      section,
      indent,
      hasValue,
      existing: siblings(row, start),
    };
    if (selector) result.selector = selector;
    if (match[3].includes("#")) result.comment = true;
    return result;
  }
}
