import type { Span } from "../../yaml/spans.ts";
import {
  bindsNothing,
  closes,
  everyTag,
  identifier,
  pairs,
  type Word,
} from "../tags.ts";

export type Call = Span & {
  name: string;
  kind: "function" | "filter" | "test";
  args: (Span & { name?: string })[];
};

type Frame = { close: string; from: number; call?: Call };
const reserved =
  /^(?:if|elif|else|do|and|or|not|is|in|true|True|false|False|none|None)$/;

function argument(source: string, frame: Frame, end: number, closing: boolean) {
  const call = frame.call;
  if (!call) return;
  const raw = source.slice(frame.from, end);
  const value = raw.trim();
  if (!value && closing) return; // No arguments, or a trailing comma.
  const key = /^([_\p{ID_Start}][_\p{ID_Continue}]*)\s*=(?!=)/u.exec(value);
  if (!value || /^[*=]/.test(value) || /[=+*/%~|.<>!-]$/.test(value)) {
    // With *args or **kwargs we cannot know which parameters are supplied.
    frame.call = undefined;
    return;
  }
  const start = frame.from + raw.length - raw.trimStart().length;
  call.args.push(
    key
      ? { name: key[1], start, end: start + key[1].length }
      : { start, end: start + value.length },
  );
}

const kindAfter = (before: string, earlier?: string): Call["kind"] => {
  if (before === "|") return "filter";
  if (before === "is" || (before === "not" && earlier === "is")) return "test";
  return "function";
};

// The call that starts at a bracket, when there is a name in front of it.
function callAt(words: Word[], bracket: number): Call | undefined {
  const name = words[bracket - 1];
  const before = words[bracket - 2]?.value ?? "";
  const earlier = words[bracket - 3]?.value;
  if (!name || !identifier.test(name.value)) return;
  if (before === "." || /^\d/.test(before)) return;

  const kind = kindAfter(before, earlier);
  if (kind === "function" && reserved.test(name.value)) return;
  const { value, start } = name;
  return { name: value, kind, start, end: start + value.length, args: [] };
}

// Offsets refer to one decoded YAML scalar. Only explicit calls have an
// unambiguous argument list. A bare Jinja test can take an unparenthesized
// argument.
export function scanCalls(source: string): Call[] {
  const calls: Call[] = [];
  for (const { kind, words: all, finished } of everyTag(source)) {
    if (!finished) return [];

    let words = all;
    if (kind === "statement") {
      const name = all[0]?.value;
      if (name === "raw" || name === "endraw") continue;
      // It can shadow a function.
      if (!bindsNothing.has(name)) return [];
      words = all.slice(1);
    }

    const stack: Frame[] = [];
    for (const [index, { value, start }] of words.entries()) {
      const close = pairs.get(value);
      if (close) {
        const call = value === "(" ? callAt(words, index) : undefined;
        stack.push({ close, from: start + 1, call });
        continue;
      }

      const frame = stack.at(-1);
      if (closes.test(value)) {
        if (value !== frame?.close) return [];
        argument(source, frame, start, true);
        if (frame.call) calls.push(frame.call);
        stack.pop();
      } else if (value === "," && frame) {
        argument(source, frame, start, false);
        frame.from = start + 1;
      }
    }
    if (stack.length) return [];
  }
  return calls.sort((a, b) => a.start - b.start);
}
