import { isPair, isScalar, LineCounter, parseDocument, visit } from "yaml";

export type SearchMatch = {
  line: number;
  start: number;
  end: number;
  preview: string;
};

export function match(
  line: number,
  source: string,
  start: number,
  length: number,
): SearchMatch {
  const end = start + length;
  const left = Math.max(0, start - 60);
  const right = end + 80;
  const preview =
    (left ? "…" : "") +
    source.slice(left, right).trim() +
    (right < source.length ? "…" : "");
  return { line, start, end, preview };
}

export function textMatches(
  text: string,
  query: string,
  limit: number,
): SearchMatch[] {
  if (!query || /[\r\n]/.test(query) || limit <= 0) return [];
  const literal = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
  const results: SearchMatch[] = [];
  for (const [line, source] of text.split(/\r?\n/).entries()) {
    for (const hit of source.matchAll(literal)) {
      results.push(match(line, source, hit.index, hit[0].length));
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function* entityTokens(source: string) {
  const token =
    /(?<![\w.-])(?:states\.)?([a-z_][a-z0-9_]*\.[a-z0-9_]+)(?![\w-])/g;
  for (const hit of source.matchAll(token)) {
    const id = hit[1];
    const after = hit.index + hit[0].length;
    if (
      hit[0] === id &&
      source[after] === "." &&
      /\w/.test(source[after + 1] ?? "")
    )
      continue;
    yield { id, offset: after - id.length };
  }
}

// Scan source ranges rather than decoded scalar values. YAML quotes, folded
// blocks and escape sequences must not move the selection in the editor.
function visitEntities(
  text: string,
  accept: (id: string, offset: number, lines: LineCounter) => boolean,
) {
  const lines = new LineCounter();
  const document = parseDocument(text, {
    lineCounter: lines,
    logLevel: "error",
  });
  visit(document, {
    Scalar(key, node, path) {
      if (!node.range || typeof node.value !== "string") return;
      let [start, end] = node.range;
      if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
        const newline = text.indexOf("\n", start);
        if (newline < 0 || newline >= end) return;
        start = newline + 1;
      }
      const parent = path.at(-1);
      const action =
        key === "value" &&
        isPair(parent) &&
        isScalar(parent.key) &&
        ["action", "service", "perform_action"].includes(
          String(parent.key.value),
        );
      const source = text.slice(start, end);
      for (const { id, offset } of entityTokens(source)) {
        if (action && node.value === id && !id.startsWith("script.")) continue;
        if (accept(id, start + offset, lines)) return visit.BREAK;
      }
      return;
    },
  });
}

export function entityAt(text: string, offset: number): string | undefined {
  let found: string | undefined;
  visitEntities(text, (id, start) => {
    if (start <= offset && offset <= start + id.length) found = id;
    return found !== undefined || start > offset;
  });
  return found;
}

export function referenceMatches(
  text: string,
  id: string,
  limit: number,
): SearchMatch[] {
  if (limit <= 0 || !text.includes(id)) return [];
  const results: SearchMatch[] = [];
  const sources = text.split(/\r?\n/);
  visitEntities(text, (candidate, offset, lines) => {
    if (candidate !== id) return false;
    const { line, col } = lines.linePos(offset);
    results.push(match(line - 1, sources[line - 1], col - 1, id.length));
    return results.length >= limit;
  });
  return results;
}
