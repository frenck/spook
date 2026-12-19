import { parseDocument, visit } from "yaml";
import { Bindings, receiver } from "./members/receiver.ts";
import { activeParameter, type Callable } from "./template-functions.ts";

type Kind = "function" | "filter" | "test";
type Call = {
  name: string;
  kind: Kind;
  index: number;
  keyword?: string;
  used: string[];
  argumentStart: boolean;
  firstArgument?: string;
};
type Position = {
  start: number;
  end: number;
  kind: Kind;
  call?: Call;
  quote?: string;
  path?: string[];
  locals?: Map<string, string>;
};

// Fallback for homes without signature metadata.
const entityHelpers = new Set([
  "states",
  "state_attr",
  "is_state",
  "is_state_attr",
  "has_value",
  "is_hidden_entity",
]);

// Scan template delimiters in the scalar alone. Track the original offsets
// because one Jinja quote may take two characters in the YAML source.
function scalarAt(text: string, cursor: number) {
  if (!text.includes("{{") && !text.includes("{%")) return;
  let result: { source: string; offsets: number[]; at: number } | undefined;
  visit(parseDocument(text, { stringKeys: true }), {
    Scalar(key, node) {
      if (
        key === "key" ||
        !node.range ||
        node.range[0] >= cursor ||
        cursor > node.range[1]
      )
        return;
      let [start, end] = node.range;
      const single = node.type === "QUOTE_SINGLE";
      const double = node.type === "QUOTE_DOUBLE";
      if (single || double) {
        if (text[end - 1] === text[start] && cursor < end) end--;
        start++;
      }
      if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
        start = text.indexOf("\n", start) + 1;
        if (!start || start > cursor) return;
      }
      if (!text.slice(start, cursor).includes("{")) return;
      const offsets: number[] = [];
      let source = "";
      for (let i = start; i < end; i++) {
        offsets.push(i);
        if (
          i + 1 < end &&
          ((single && text[i] === "'" && text[i + 1] === "'") ||
            (double && text[i] === "\\" && /["\\]/.test(text[i + 1])))
        )
          i++;
        source += text[i];
      }
      offsets.push(end);
      const at = offsets.indexOf(cursor);
      if (at >= 0) result = { source, offsets, at };
      return visit.BREAK;
    },
  });
  return result;
}

function kindAfter(prefix: string): Kind {
  if (/\|\s*$/.test(prefix)) return "filter";
  if (/\bis(?:\s+not)?\s+$/.test(prefix)) return "test";
  return "function";
}

type Frame = { close: string; argument: number; call?: Call };

function keyword(argument: string) {
  return /^\s*([a-zA-Z_]\w*)\s*=(?!=)/.exec(argument)?.[1];
}

function nextArgument(frame: Frame, source: string, comma: number) {
  const { call, argument } = frame;
  if (!call) return;
  const value = source.slice(argument, comma).trim();
  const key = keyword(value);
  if (key) call.used.push(key);
  if (!call.index) {
    const literal =
      /^(?:entity_id\s*=\s*)?(['"])([a-z0-9_]+\.[a-z0-9_]+)\1$/.exec(value);
    if (literal) call.firstArgument = literal[2];
  }
  call.index++;
  frame.argument = comma + 1;
}

function stringEnd(source: string, start: number) {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source[i] === source[start]) return i;
  }
  return source.length;
}

// A stack of calls and collection literals keeps commas in nested expressions
// out of the parent signature. The template can still be incomplete.
export function jinjaPosition(
  text: string,
  cursor: number,
): Position | undefined {
  const scalar = scalarAt(text, cursor);
  if (!scalar) return;
  const { source, at, offsets } = scalar;
  const stack: Frame[] = [];
  const bindings = new Bindings();
  let close = "";
  let expression = 0;
  for (let i = 0; i < at; i++) {
    const pair = source.slice(i, i + 2);
    if (!close) {
      if (pair === "{#") close = "#}";
      else if (pair === "{{") close = "}}";
      else if (pair === "{%")
        close = /^\{%[-+]?\s*raw\s*[-+]?%\}/.test(source.slice(i))
          ? "endraw"
          : "%}";
      else continue;
      if (i + 2 > at) return;
      expression = i + 2;
      i++;
      continue;
    }
    if (close === "endraw") {
      if (
        pair === "{%" &&
        /^\{%[-+]?\s*endraw\s*[-+]?%\}/.test(source.slice(i))
      )
        close = "%}";
      continue;
    }
    if (!stack.length && pair === close) {
      if (close === "%}") bindings.statement(source.slice(expression, i));
      close = "";
      i++;
      continue;
    }
    if (close === "#}") continue;
    const frame = stack.at(-1);
    const char = source[i];
    if (char === "'" || char === '"') {
      const end = stringEnd(source, i);
      if (end >= at) {
        if (!frame?.call) return;
        const argument = source.slice(frame.argument, i);
        if (!/^\s*(?:\w+\s*=\s*)?$/.test(argument)) return;
        // An unfinished quote can run through the rest of a block scalar.
        // Never replace trailing template code or a different line.
        let limit = end;
        if (end === source.length) {
          limit = at;
          while (limit < end && /[\w.-]/.test(source[limit])) limit++;
        }
        if (/[\r\n]/.test(source.slice(i + 1, limit))) return;
        return {
          start: offsets[i + 1],
          end: offsets[limit],
          quote: char,
          kind: "function",
          call: { ...frame.call, keyword: keyword(argument) },
        };
      }
      i = end;
    } else if (char === "(" || char === "[" || char === "{") {
      const next: Frame = {
        close: char === "(" ? ")" : char === "[" ? "]" : "}",
        argument: i + 1,
      };
      if (char === "(") {
        const prefix = source.slice(expression, i);
        const match = /\b([a-zA-Z_]\w*)\s*$/.exec(prefix);
        if (match && !/\.\s*$/.test(prefix.slice(0, match.index))) {
          next.call = {
            name: match[1],
            kind: kindAfter(prefix.slice(0, match.index)),
            index: 0,
            used: [],
            argumentStart: false,
          };
        }
      }
      stack.push(next);
    } else if (char === frame?.close) stack.pop();
    else if (char === "," && frame) nextArgument(frame, source, i);
  }
  if (close !== "}}" && close !== "%}") return;
  let start = at,
    end = at;
  while (start > expression && /\w/.test(source[start - 1])) start--;
  while (end < source.length && /\w/.test(source[end])) end++;
  const before = source.slice(expression, start);
  if (/^\d/.test(source.slice(start, end))) return;
  const path = receiver(before);
  if (!path && /\.\s*$/.test(before)) return;
  const locals = bindings.names();
  if (
    path &&
    locals.get(path[0]) !== (path[0] === "loop" ? "Jinja loop" : undefined)
  )
    return;
  const frame = stack.at(-1);
  const position: Position = {
    start: offsets[start],
    end: offsets[end],
    kind: kindAfter(before),
  };
  if (path) position.path = path;
  if (locals.size) position.locals = locals;
  if (frame?.call) {
    const argument = source.slice(frame.argument, start);
    position.call = {
      ...frame.call,
      keyword: keyword(argument),
      argumentStart: !argument.trim() && !/^\s*=/.test(source.slice(end)),
    };
  }
  return position;
}

export async function templatePosition(
  text: string,
  cursor: number,
  functions: () => Promise<Callable[]>,
) {
  let start = cursor;
  while (start && /[a-z0-9_.]/.test(text[start - 1])) start--;
  if (text[start - 1] !== "'" && text[start - 1] !== '"') return;
  const position = jinjaPosition(text, cursor);
  const call = position?.call;
  if (
    !position?.quote ||
    !call ||
    !/^[a-z0-9_.]*$/.test(text.slice(position.start, position.end))
  )
    return;
  const catalog = await functions().catch(() => []);
  const fn = catalog.find(
    (entry) => entry.kind === call.kind && entry.name === call.name,
  );
  if (fn?.parameters) {
    const param = fn.parameters[activeParameter(fn, call)];
    if (
      !param ||
      ![
        "entity_id",
        "device_or_entity_id",
        "entity_id_or_device_name",
      ].includes(param.name)
    )
      return;
  } else if (
    call.kind !== "function" ||
    !entityHelpers.has(call.name) ||
    (call.keyword ? call.keyword !== "entity_id" : call.index !== 0)
  )
    return;
  return { start: position.start, end: position.end, kind: "entity" as const };
}
