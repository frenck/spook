import { isAlias, isMap, isPair, isScalar, parseDocument, visit } from "yaml";
import { isNote } from "../targets/template-references.ts";
import { markdownTemplates } from "../dashboards/markdown-templates.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { variablesIn } from "../variables/variable-scope.ts";
import { scalarOffsets } from "./calls/problems.ts";
import { scanCalls } from "./calls/scan.ts";

type Fix = { entity: string; state: string; suggestion: string };
type Finding = { start: number; end: number; stateFix?: Fix };

// Match a complete literal or list of literals. A filter or concatenation
// on either the state or the list changes what the comparison tests.
function matches(
  value: string,
  at: number,
  fix: Fix,
  scope: { name: string }[],
) {
  const call = scanCalls(value)
    .reverse()
    .find((item) => item.start < at);
  if (
    !call ||
    call.kind !== "function" ||
    scope.some((v) => v.name === call.name)
  )
    return false;
  const { name } = call;
  if (name !== "states" && name !== "is_state") return false;
  const [entity, state] = call.args;
  if (
    !entity ||
    entity.name ||
    call.args.length !== (name === "states" ? 1 : 2)
  )
    return false;
  const id = /^(['"])([a-z0-9_]+\.[a-z0-9_]+)\1$/.exec(
    value.slice(entity.start, entity.end),
  );
  if (id?.[2] !== fix.entity) return false;

  let from: number;
  if (name === "states") {
    if (
      !/(?:\{\{[-+]?|[(,]|\b(?:if|elif|and|or|not|else))\s*$/.test(
        value.slice(0, call.start),
      )
    )
      return false;
    const operator = /^\s*\)\s*(==|!=|(?:not\s+)?in\b)\s*/.exec(
      value.slice(entity.end),
    );
    if (!operator) return false;
    from = entity.end + operator[0].length;
    if (operator[1].endsWith("in") !== (value[from] === "[")) return false;
  } else {
    if (state.name) return false;
    from = state.start;
  }
  const list = value[from] === "[";
  if (list) from++;
  const literal = /\s*(['"])([\p{L}\p{N}_ -]+)\1\s*/uy;
  let found = false;
  for (;;) {
    literal.lastIndex = from;
    const item = literal.exec(value);
    if (!item || item[2] === fix.suggestion) return false;
    if (
      item[2] === fix.state &&
      item.index + item[0].indexOf(item[1]) + 1 === at
    )
      found = true;
    from = literal.lastIndex;
    if (!list) break;
    if (value[from] === "]") {
      from++;
      break;
    }
    if (value[from++] !== ",") return false;
  }
  if (!found) return false;
  if (name === "is_state") return /^\s*,?\s*\)/.test(value.slice(from));
  return /^\s*(?:[-+]?[}%]}|[),\]]|(?:and|or|if|else)\b)/.test(
    value.slice(from),
  );
}

export function validatedStateEdit(
  text: string,
  kind: DocumentKind,
  finding: Finding,
) {
  const { start, end, stateFix: fix } = finding;
  if (
    !fix ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > text.length ||
    text.slice(start, end) !== fix.state ||
    !fix.state ||
    fix.state === fix.suggestion ||
    !/^[\p{L}\p{N}_ -]{1,255}$/u.test(fix.suggestion) ||
    !fix.suggestion.trim()
  )
    return;
  const doc = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
  const markdown = kind === "dashboard" ? markdownTemplates(root) : undefined;
  const scope = variablesIn(root, start, kind);
  if (!markdown && !scope.length) return;
  let valid = false;
  visit(root, {
    Node(key, node, path) {
      if (
        isAlias(node) ||
        node.tag ||
        node.anchor ||
        (isMap(node) && node.has("<<"))
      ) {
        valid = false;
        return visit.BREAK;
      }
      if (
        !isScalar(node) ||
        key === "key" ||
        !node.range ||
        node.range[0] > start ||
        node.range[1] < end ||
        typeof node.value !== "string" ||
        (markdown && !markdown.has(node))
      )
        return;
      const parent = path.at(-1);
      if (
        isPair(parent) &&
        isScalar(parent.key) &&
        (["alias", "description"].includes(String(parent.key.value)) ||
          isNote(path))
      )
        return;
      const at = scalarOffsets(text, node, node.value)?.indexOf(start);
      if (at === undefined || at < 0) return;
      valid = matches(node.value, at, fix, scope);
    },
  });
  if (valid) return { start, end, text: fix.suggestion };
}
