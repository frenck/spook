import { isAlias, isMap, isScalar, isSeq, visit, type YAMLMap } from "yaml";

import { rows } from "../automations/automation-rows.ts";
import { integrationMaps } from "./package-scope.ts";
import {
  cachedAnalysis,
  type ConfigurationDocument,
  configurationYaml,
  type Section,
} from "./sections.ts";

const scopes = new Set([
  "root",
  "package",
  "packages",
  "homeassistant",
  "template",
]);
const legacy = ["trigger", "condition", "action"];
const keys = new Set([
  "variables",
  "trigger_variables",
  ...legacy,
  ...legacy.map((key) => key + "s"),
]);

function unambiguous(block: YAMLMap) {
  if (
    !block.range ||
    block.flow ||
    block.has("use_blueprint") ||
    legacy.some((key) => block.has(key) && block.has(key + "s"))
  )
    return false;
  let safe = true;
  visit(block, {
    Node(_, node) {
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      ) {
        safe = false;
        return visit.BREAK;
      }
    },
  });
  return safe;
}

export const templateBlocks = cachedAnalysis((doc, area): YAMLMap[] => {
  if (!area || !scopes.has(area)) return [];
  const { contents, errors } = configurationYaml(doc);
  // Like ordinary automation sections, allow an incomplete field while typing.
  if (
    errors.some(
      (error) =>
        error.code !== "MISSING_CHAR" ||
        !/^[a-zA-Z0-9_]+$/.test(doc.getText().slice(...error.pos)),
    )
  )
    return [];
  const blocks: YAMLMap[] = [];
  function collect(value: unknown) {
    if (isSeq(value) && (value.anchor || value.tag || value.flow)) return;
    for (const map of rows(value)) if (unambiguous(map)) blocks.push(map);
  }
  if (area === "template") collect(contents);
  else {
    if (!isMap(contents) || contents.anchor) return [];
    for (const map of integrationMaps(contents, area)) {
      if (map.anchor || map.has("<<")) continue;
      for (const { key, value } of map.items) {
        if (
          isScalar(key) &&
          !key.tag &&
          typeof key.value === "string" &&
          key.value.split(" ")[0] === "template"
        )
          collect(value);
      }
    }
  }
  return blocks;
});

// Include available blank lines without swallowing the next sibling's indent.
function throughWhitespace(text: string, last: number) {
  const blank = /[ \t\r\n]*/y;
  blank.lastIndex = last;
  blank.exec(text);
  let end = blank.lastIndex;
  if (end < text.length) {
    const newline = text.lastIndexOf("\n", end - 1);
    // A scalar may end just before its own inline comment.
    if (newline < last - 1) return last;
    end = newline;
  }
  if (text[end - 1] === "\r") end--;
  return end;
}

type Slot = { start: number; end: number; column: number };
const slots = new WeakMap<Section, Slot[]>();

export const templateFlows = cachedAnalysis((doc, area): Section[] => {
  const blocks = templateBlocks(doc, area);
  if (!blocks.length) return [];
  const text = doc.getText();
  const result: Section[] = [];
  for (const map of blocks) {
    const [first, last] = map.range!;
    const start = first ? text.lastIndexOf("\n", first - 1) + 1 : 0;
    if (!/^ *(?:- +)?$/.test(text.slice(start, first))) continue;
    const end = throughWhitespace(text, last);
    const ranges: Slot[] = [];
    // Blank out entity definitions and the sequence marker without changing
    // UTF-16 offsets or line endings. Only block-level flow keys are visible.
    const mask = (from: number, to: number) =>
      text.slice(from, to).replace(/[^\r\n]/g, " ");
    let from = start;
    let projected = "";
    for (const { key, value } of map.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        typeof key.value !== "string" ||
        !keys.has(key.value) ||
        (!isScalar(value) && !isMap(value) && !isSeq(value)) ||
        !value.range
      )
        continue;
      const [left, right] = key.range;
      const colon = /^ *:/.exec(text.slice(right, value.range[0]));
      if (!colon) continue;
      const stop = Math.min(end, throughWhitespace(text, value.range[1]));
      ranges.push({
        start: right + colon[0].length,
        end: stop,
        column: first - start,
      });
      projected += mask(from, left) + text.slice(left, stop);
      from = stop;
    }
    if (!ranges.length) continue;
    const section: Section = {
      kind: "automation",
      start,
      end,
      text: projected + mask(from, end),
    };
    slots.set(section, ranges);
    result.push(section);
  }
  return result;
});

export function templateFlowAt(
  doc: ConfigurationDocument,
  area: string | undefined,
  offset: number,
): Section | undefined {
  const section = templateFlows(doc, area).find(
    (s) => s.start <= offset && offset <= s.end,
  );
  if (!section) return;
  const slot = slots
    .get(section)
    ?.find((s) => s.start <= offset && offset <= s.end);
  if (!slot) return;
  const line = section.text.lastIndexOf("\n", offset - section.start - 1) + 1;
  if (offset - section.start - line > slot.column) return section;
}
