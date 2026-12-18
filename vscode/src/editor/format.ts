import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";

type Block = {
  start: number;
  end: number;
  indent: number;
  header: string;
  body: string;
};

function read(text: string) {
  const doc = parseDocument(text, { stringKeys: true, keepSourceTokens: true });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return;

  const blocks: Block[] = [];
  const scalars: unknown[] = [];
  const comments = [doc.commentBefore, doc.comment];
  let safe = true;
  visit(doc, {
    Node(_, node) {
      if (isAlias(node) || node.anchor || node.tag) {
        safe = false;
        return visit.BREAK;
      }
      if (node.commentBefore) comments.push(node.commentBefore);
      if (node.comment) comments.push(node.comment);
      if (!isScalar(node)) return;
      // Parsed numbers may already be rounded. Refuse to rewrite their spelling.
      scalars.push(
        node.type,
        typeof node.value === "number" ? node.source : null,
      );
      const n = node.value;
      if (
        typeof n === "number" &&
        (!Number.isFinite(n) ||
          (Number.isInteger(n) && !Number.isSafeInteger(n)))
      )
        safe = false;
      if (node.srcToken?.type === "block-scalar" && node.range) {
        const [start, end] = node.range;
        const { source: body, indent } = node.srcToken;
        blocks.push({
          start,
          end,
          indent,
          body,
          header: text.slice(start, end - body.length),
        });
      }
    },
  });
  if (!safe) return;
  return {
    doc,
    blocks,
    signature: JSON.stringify([doc.toJS(), comments, scalars]),
  };
}

// YAML folds line breaks in > scalars before printing. Keep the author's
// template layout and change only the indentation of the original lines.
function restoreBlocks(text: string, blocks: Block[]) {
  const printed = read(text);
  if (!printed || printed.blocks.length !== blocks.length) return;
  let result = "";
  let offset = 0;
  for (const [index, block] of blocks.entries()) {
    const target = printed.blocks[index];
    const { header, body } = block;
    const first = /^ *(?=[^ \n])/m.exec(body);
    const explicit = /[1-9]/.exec(header.split("#")[0]);
    const indent = explicit
      ? block.indent + Number(explicit[0])
      : (first?.[0].length ?? 0);
    const prefix = " ".repeat(
      target.indent + (explicit ? Number(explicit[0]) : 2),
    );
    result += text.slice(offset, target.start) + header;
    result += body.replace(/^ +/gm, (space) =>
      space.length < indent ? "" : prefix + space.slice(indent),
    );
    offset = target.end;
  }
  return result + text.slice(offset);
}

export function formatYaml(text: string): string | undefined {
  try {
    const source = read(text.replaceAll("\r\n", "\n"));
    if (!source) return;
    const printed = source.doc.toString({ indent: 2, lineWidth: 0 });
    const output = source.blocks.length
      ? restoreBlocks(printed, source.blocks)
      : printed;
    if (!output || source.signature !== read(output)?.signature) return;
    return text.includes("\r\n") ? output.replaceAll("\n", "\r\n") : output;
  } catch {
    // An incomplete draft may not be representable by the YAML emitter.
    return undefined;
  }
}

// Keep the surrounding document as the authority on indentation. Only take
// complete lines from the formatted copy if the whole draft still agrees.
export function formatRange(text: string, start: number, end: number) {
  const formatted = formatYaml(text);
  if (!formatted || formatted === text || start >= end) return text;
  const before = text.split("\n");
  const after = formatted.split("\n");
  if (after.at(-1) === "" && before.at(-1) !== "") after.pop();
  if (before.length !== after.length) return text;
  let offset = 0;
  const output = before
    .map((line, index) => {
      const from = offset;
      offset += line.length + 1;
      const complete =
        from >= start && from + line.replace(/\r$/, "").length <= end;
      return complete ? after[index] : line;
    })
    .join("\n");
  return read(text)?.signature === read(output)?.signature ? output : text;
}
