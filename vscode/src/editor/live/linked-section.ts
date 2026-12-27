import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  type Scalar,
  visit,
  type YAMLMap,
} from "yaml";

import {
  type ConfigurationDocument,
  configurationYaml,
  type Section,
  sectionMapping,
} from "../configuration/sections.ts";

const slots = ["trigger", "condition", "action"];

function flow(root: YAMLMap, kind: Section["kind"]) {
  if (root.has("blueprint") || root.has("use_blueprint")) return false;
  const has = (key: string) => root.has(key) || root.has(key + "s");
  function steps(key: string) {
    const node = root.get(root.has(key) ? key : key + "s", true);
    return (
      isMap(node) || (isSeq(node) && node.items.every((item) => isMap(item)))
    );
  }
  if (kind === "script")
    return root.has("sequence") && steps("sequence") && !slots.some(has);
  return (
    !root.has("sequence") &&
    steps("trigger") &&
    steps("action") &&
    !slots.some((key) => root.has(key) && root.has(key + "s"))
  );
}

// Home Assistant loads linked files with YAML 1.1. Managed drafts instead
// travel as JSON after the editor has resolved their YAML 1.2 scalars.
function ambiguous(node: Scalar) {
  if (node.type !== "PLAIN" || !node.source) return false;
  if (typeof node.value === "number")
    return !/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(node.source);
  if (typeof node.value !== "string") return false;
  return (
    /^(?:yes|no|on|off)$/i.test(node.source) ||
    /^[+-]?[1-9][\d_]*:[0-5]?\d(?:[:.]|$)/.test(node.source) ||
    /^\d{4}-\d\d?-\d\d?(?:[Tt ]|$)/.test(node.source) ||
    /^[+-]?(?:0b[01_]+|0x[\da-fA-F_]+|\d[\d_.]*_[\d_.]*)$/.test(node.source)
  );
}

export function linkedSection(
  doc: ConfigurationDocument,
  sections: Section[],
  offset: number,
):
  | { text: string; start: number; line: number; skipLines?: Set<number> }
  | undefined {
  const matches = sections.filter(
    ({ start, end }) => start <= offset && offset <= end,
  );
  if (matches.length !== 1) return;
  const section = matches[0];
  const root = sectionMapping(section);
  if (!root || !flow(root, section.kind)) return;
  const yaml = configurationYaml(doc);
  if (yaml.errors.length || yaml.directives?.yaml.version === "1.1") return;

  // Require the very same node in the current document. Synthetic template
  // flows and sections retained from an earlier edit cannot qualify.
  let safe = false;
  const { start, text } = section;
  const skipLines = new Set<number>();
  let line = 0;
  let cursor = 0;
  visit(yaml, {
    Node(key, node, path) {
      if (!node.range || node.range[1] <= start || node.range[0] >= section.end)
        return visit.SKIP;
      if (node === root) {
        if (
          path.some(
            (parent) =>
              isPair(parent) &&
              (!isScalar(parent.key) || parent.key.tag || parent.key.anchor),
          )
        )
          return visit.BREAK;
        safe = true;
      }
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      ) {
        safe = false;
        return visit.BREAK;
      }
      if (key !== "key" && isScalar(node) && ambiguous(node)) {
        const offset = node.range[0] - start;
        while (cursor < offset) if (text[cursor++] === "\n") line++;
        skipLines.add(line);
      }
    },
  });
  if (!safe) return;
  return {
    text,
    start,
    line: doc.getText().slice(0, start).split("\n").length - 1,
    ...(skipLines.size ? { skipLines } : {}),
  };
}
