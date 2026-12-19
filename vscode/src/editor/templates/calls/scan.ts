type Span = { start: number; end: number };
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

// Offsets refer to one decoded YAML scalar. Only explicit calls have an
// unambiguous argument list. A bare Jinja test can take an unparenthesized argument.
export function scanCalls(source: string): Call[] {
  const calls: Call[] = [];
  const open = /\{[#{%]/g;
  const token = /\s+|[_\p{ID_Start}][_\p{ID_Continue}]*|[\d_]+|[=!<>]=|./uy;
  let match;
  while ((match = open.exec(source))) {
    if (match[0] === "{#") {
      const end = source.indexOf("#}", open.lastIndex);
      if (end < 0) return [];
      open.lastIndex = end + 2;
      continue;
    }
    const statement = match[0] === "{%";
    const close = statement ? "%}" : "}}";
    let i = open.lastIndex;
    if (statement) {
      const raw = /^[-+]?\s*raw\s*[-+]?%\}/.exec(source.slice(i));
      if (raw) {
        const end = /\{%[-+]?\s*endraw\s*[-+]?%\}/g;
        end.lastIndex = i + raw[0].length;
        if (!end.test(source)) return [];
        open.lastIndex = end.lastIndex;
        continue;
      }
      // A local assignment, loop, macro or import can shadow a function.
      const tag = /^[-+]?\s*(?:if|elif|else|endif|do)\b/.exec(source.slice(i));
      if (!tag) return [];
      i += tag[0].length;
    }

    const stack: Frame[] = [];
    let previous = "",
      before = "",
      earlier = "",
      start = 0;
    while (stack.length || !source.startsWith(close, i)) {
      token.lastIndex = i;
      const word = token.exec(source)?.[0];
      if (!word) return [];
      const at = i;
      i = token.lastIndex;
      if (/^\s/.test(word)) continue;
      const frame = stack.at(-1);
      if (word === "'" || word === '"') {
        while (i < source.length && source[i] !== word) {
          if (source[i] === "\\") i++;
          i++;
        }
        if (i >= source.length) return [];
        i++;
      } else if (word === "(" || word === "[" || word === "{") {
        const next: Frame = {
          close: word === "(" ? ")" : word === "[" ? "]" : "}",
          from: i,
        };
        if (
          word === "(" &&
          /^[_\p{ID_Start}]/u.test(previous) &&
          before !== "." &&
          !/^\d/.test(before)
        ) {
          const kind =
            before === "|"
              ? "filter"
              : before === "is" || (before === "not" && earlier === "is")
                ? "test"
                : "function";
          if (kind !== "function" || !reserved.test(previous))
            next.call = {
              name: previous,
              kind,
              start,
              end: start + previous.length,
              args: [],
            };
        }
        stack.push(next);
      } else if (word === ")" || word === "]" || word === "}") {
        if (!frame || word !== frame.close) return [];
        argument(source, frame, at, true);
        if (frame.call) calls.push(frame.call);
        stack.pop();
      } else if (word === "," && frame) {
        argument(source, frame, at, false);
        frame.from = i;
      }
      earlier = before;
      before = previous;
      previous = word;
      start = at;
    }
    open.lastIndex = i + 2;
  }
  return calls.sort((a, b) => a.start - b.start);
}
