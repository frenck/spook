import { isMap, isScalar } from "yaml";

import {
  type DocumentKind,
  type ManagedDocument,
  parseDraft,
  render,
} from "../../drafts/draft.ts";
import { sameContent } from "../../drafts/merge-plan.ts";
import { managedComments } from "../../roundtrip/losses.ts";
import { lineBreakOf } from "../../yaml/lines.ts";
import { parseYaml } from "../../yaml/parse.ts";

type Config = ManagedDocument["config"];

type OwnText = {
  // What takes the place of what, in the text of the draft.
  start: number;
  end: number;
  text: string;
  next: string;
  // The comments that were in the part that goes.
  comments: string[];
};

// The lines of `use_blueprint`, up to the next key. A comment or an empty line
// right above that key belongs to it.
function blueprintLines(text: string) {
  const root = parseYaml(text).contents;
  if (!isMap(root) || root.flow) return;
  const index = root.items.findIndex(
    ({ key }) => isScalar(key) && key.value === "use_blueprint",
  );
  const [from] = nodeRange(root.items[index]?.key) ?? [];
  if (from === undefined || !startsLine(text, from)) return;

  const after = nodeRange(root.items[index + 1]?.key)?.[0] ?? text.length;
  let end = from;
  for (const line of text.slice(from, after).matchAll(/.*(?:\n|$)/g))
    if (end === from || /^[ \t]+[^ \t\r\n]/.test(line[0]))
      end = from + line.index + line[0].length;
  return { start: from, end };
}

function nodeRange(node: unknown) {
  return isScalar(node) ? node.range : undefined;
}

function startsLine(text: string, at: number) {
  return at === 0 || text[at - 1] === "\n";
}

// The draft with everything the blueprint does in the place of the blueprint.
// Everything around it stays as it is, with its comments.
export function ownText(
  text: string,
  kind: DocumentKind,
  whole: Config,
): OwnText {
  const own = parseDraft(text, kind);
  const line = lineBreakOf(text);
  const written = (config: Config) =>
    render(config).replace(/\r?\n/g, () => line);

  const lines = blueprintLines(text);
  if (lines) {
    const { start, end } = lines;
    const added = Object.fromEntries(
      Object.entries(whole).filter(([key]) => !Object.hasOwn(own, key)),
    );
    const part = Object.keys(added).length ? written(added) : "";
    const next = text.slice(0, start) + part + text.slice(end);
    if (says(next, kind, whole))
      return {
        start,
        end,
        text: part,
        next,
        comments: commentsIn(text, lines),
      };
  }

  // Written in a way that has no lines of its own to replace.
  const { alias, description, ...rest } = whole;
  const next = written({
    ...(alias !== undefined && { alias }),
    ...(description !== undefined && { description }),
    ...rest,
  });
  const all = { start: 0, end: text.length };
  return { ...all, text: next, next, comments: commentsIn(text, all) };
}

function says(text: string, kind: DocumentKind, config: Config) {
  try {
    return sameContent(parseDraft(text, kind), config);
  } catch {
    // Text that cannot be read does not say the same.
    return false;
  }
}

function commentsIn(
  text: string,
  { start, end }: { start: number; end: number },
) {
  return [...managedComments(text)]
    .filter((comment) => comment.start >= start && comment.start < end)
    .map((comment) => comment.text);
}
