import {
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";

function documentRoot(text: string) {
  const doc = parseDocument(text, {
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
  });
  if (!doc.errors.length && (isMap(doc.contents) || isSeq(doc.contents)))
    return doc.contents;
}

// Compare ordered structure and tags without resolving secrets or aliases.
function structure(root: YAMLMap | YAMLSeq) {
  const parts: unknown[] = [];
  visit(root, (_, node) => {
    if (isMap(node) || isSeq(node))
      parts.push(isMap(node) ? "map" : "seq", node.tag, node.items.length);
    else if (isScalar(node)) parts.push(node.type, node.tag, node.source);
  });
  return JSON.stringify(parts);
}

// The caller checks the exact platform and domain. A list can be a file
// itself, a root section, or a section inside an inline or included package.
function platformPath(keys: unknown[]) {
  return (
    keys.length <= 2 ||
    (keys.length === 3 && keys[0] === "packages") ||
    (keys.length === 4 && keys[0] === "homeassistant" && keys[1] === "packages")
  );
}

// A block collection can include comments preceding the next sibling.
// Find the final value rather than consuming those comments.
function valueEnd(value: unknown): number | undefined {
  while ((isMap(value) || isSeq(value)) && !value.flow) {
    const last = value.items.at(-1);
    value = isPair(last) ? last.value : last;
  }
  return isNode(value) ? value.range?.[1] : undefined;
}

export function removal(text: string, start: number, end: number) {
  const root = documentRoot(text);
  if (!root) return;
  let edit: { start: number; end: number; text: string } | undefined;
  let removed: unknown;
  let unsafe = false;
  visit(root, (index, node, parents) => {
    if (
      isAlias(node) ||
      (isNode(node) && node.anchor) ||
      (index === "key" && (!isScalar(node) || node.tag || node.value === "<<"))
    ) {
      unsafe = true;
      return visit.BREAK;
    }
    if (
      !isPair(node) ||
      !isScalar(node.key) ||
      node.key.range?.[0] !== start ||
      node.key.range[1] !== end ||
      text[end] !== ":"
    )
      return;
    const owner = parents.at(-1);
    if (
      !isMap(owner) ||
      parents.some(
        (parent) =>
          (isMap(parent) || isSeq(parent)) && (parent.flow || parent.tag),
      )
    )
      return;

    const platform = node.key.value === "platform";
    const list = parents.at(-2);
    const item = platform ? owner : node.value;
    let stop = valueEnd(item);
    if (stop === undefined) return;
    let line = text.lastIndexOf("\n", start - 1) + 1;
    let indent = text.slice(line, start);
    let empty = owner.items.length === 1 ? "{}" : "";
    if (platform) {
      if (
        !isSeq(list) ||
        !owner.range ||
        !isScalar(node.value) ||
        node.value.tag ||
        typeof node.value.value !== "string" ||
        !/^[a-z0-9_]+$/.test(node.value.value) ||
        parents.filter(isSeq).length !== 1
      )
        return;
      const keys = parents.flatMap((parent) =>
        isPair(parent) && isScalar(parent.key) ? [parent.key.value] : [],
      );
      if (!platformPath(keys)) return;
      line = text.lastIndexOf("\n", owner.range[0] - 1) + 1;
      if (line && /^ *$/.test(text.slice(line, owner.range[0])))
        line = text.lastIndexOf("\n", line - 2) + 1;
      const dash = /^( *)- *(?:\r?\n *)?$/.exec(
        text.slice(line, owner.range[0]),
      );
      if (!dash) return;
      indent = dash[1];
      empty = list.items.length === 1 ? "[]" : "";
      // An indentless sequence is legal. Its flow replacement needs indentation.
      const parent = parents.at(-3);
      if (isPair(parent) && isScalar(parent.key) && parent.key.range) {
        const pos = parent.key.range[0];
        if (pos - text.lastIndexOf("\n", pos - 1) - 1 === indent.length)
          indent += "  ";
      }
    } else if (parents.some(isSeq) || !/^ *$/.test(indent)) return;

    if (text[stop - 1] !== "\n") {
      const newline = text.indexOf("\n", stop);
      if (
        !/^[ \t]*(?:#.*)?\r?$/.test(
          text.slice(stop, newline < 0 ? text.length : newline),
        )
      )
        return;
      stop = newline < 0 ? text.length : newline + 1;
    }
    const eol = text.slice(0, stop).match(/\r?\n$/)?.[0] ?? "";
    removed = platform ? owner : node;
    edit = { start: line, end: stop, text: empty ? indent + empty + eol : "" };
  });
  if (!edit || unsafe) return;
  const result = documentRoot(
    text.slice(0, edit.start) + edit.text + text.slice(edit.end),
  );
  if (!result) return;
  visit(root, (_, node) => {
    if (node === removed) return visit.REMOVE;
  });
  if (structure(root) === structure(result)) return edit;
}
