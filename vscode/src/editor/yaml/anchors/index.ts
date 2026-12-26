import { Composer, CST, isAlias, isMap, Parser, visit } from "yaml";

import { t } from "../../../i18n.ts";
import { cachedAnalysis } from "../../configuration/sections.ts";
import type { Span } from "../spans.ts";

export type Anchor = Span & {
  name: string;
  uses: Span[];
  valueEnd?: number;
  mapping?: boolean;
};

type Problem = Span & {
  code: "anchor.duplicate" | "anchor.invalid";
  message: string;
};

// Home Assistant loads YAML with PyYAML, whose anchor names are more
// restrictive than the names accepted by the editor's YAML parser.
const valid = /^[A-Za-z0-9_-]+$/;

function index(text: string) {
  const problems: Problem[] = [];
  // Keep ambiguous and unbound names reserved so a rename cannot capture them.
  const names = new Map<string, Anchor | undefined>();
  if (!text.includes("&")) return { names, problems };
  const tokens = [...new Parser().parse(text)];
  const composer = new Composer({
    schema: "failsafe",
    resolveKnownTags: false,
    prettyErrors: false,
  });
  const docs = [...composer.compose(tokens)];
  const root = tokens.find((token) => token.type === "document");
  if (!root || docs.length !== 1 || docs[0].errors.length)
    return { names, problems };

  // Anchors live in the properties before a node, outside its AST range.
  function declare({ type, source, offset }: CST.SourceToken) {
    if (type !== "anchor") return;
    const name = source.slice(1);
    const start = offset + 1;
    const end = offset + source.length;
    if (!valid.test(name)) {
      problems.push({
        start,
        end,
        code: "anchor.invalid",
        message: t(
          "Use letters A to Z or a to z, digits, underscores or hyphens in an anchor name.",
        ),
      });
    } else if (names.has(name)) {
      names.set(name, undefined);
      problems.push({
        start,
        end,
        code: "anchor.duplicate",
        message: t("Anchor “{0}” is already defined in this document.", name),
      });
    } else names.set(name, { name, start, end, uses: [] });
  }
  CST.visit(root, (item) => {
    item.start.forEach(declare);
    item.sep?.forEach(declare);
  });

  // Walk the syntax tree without resolving aliases or evaluating tagged data.
  visit(docs[0], {
    Node(_, node) {
      if (!node.range) return;
      if (isAlias(node)) {
        const name = node.source;
        const [offset, end] = node.range;
        const entry = names.get(name);
        if (!entry?.valueEnd || offset < entry.valueEnd)
          names.set(name, undefined);
        else entry.uses.push({ start: offset + 1, end });
      } else if (node.anchor) {
        const entry = names.get(node.anchor);
        if (entry) {
          entry.valueEnd = node.range[1];
          entry.mapping = isMap(node);
        }
      }
    },
  });
  return { names, problems };
}

// Only read these: the checks, the light bulb and the navigation share them.
export const documentAnchors = cachedAnalysis((doc) => {
  const { names, problems } = index(doc.getText());
  const anchors = [...names.values()]
    .filter((entry): entry is Anchor => entry?.valueEnd !== undefined)
    .sort((a, b) => a.start - b.start);
  return { anchors, problems };
});

export function renameAnchor(
  text: string,
  anchor: Anchor,
  name: string,
): Span[] | undefined {
  if (name === anchor.name || !valid.test(name)) return;
  const { names } = index(text);
  const current = names.get(anchor.name);
  if (
    !current?.valueEnd ||
    names.has(name) ||
    current.start !== anchor.start ||
    current.end !== anchor.end ||
    current.uses.length !== anchor.uses.length ||
    current.uses.some(
      ({ start, end }, i) =>
        anchor.uses[i].start !== start || anchor.uses[i].end !== end,
    )
  )
    return;
  const edits = [{ start: current.start, end: current.end }, ...current.uses];
  // Even a legal name can push an implicit YAML key past its length limit.
  // Verify that the edited document still has this exact binding.
  const chunks: string[] = [];
  let from = 0;
  for (const { start, end } of edits) {
    chunks.push(text.slice(from, start), name);
    from = end;
  }
  chunks.push(text.slice(from));
  const next = index(chunks.join("")).names.get(name);
  if (
    !next ||
    next.start !== current.start ||
    next.uses.length !== current.uses.length
  )
    return;
  const delta = name.length - anchor.name.length;
  if (
    next.uses.some(
      ({ start }, i) => start !== current.uses[i].start + (i + 1) * delta,
    )
  )
    return;
  return edits;
}
