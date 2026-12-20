import { parseDocument, visit } from "yaml";
import { Bindings, receiver } from "./members/receiver.ts";

type Kind = "function" | "filter" | "test";
type Call = {
  name: string;
  kind: Kind;
  index: number;
  keyword?: string;
  used: string[];
  argumentStart: boolean;
  firstArgument?: string;
  attribute?: string;
};
export type TemplatePosition = {
  start: number;
  end: number;
  kind: Kind;
  call?: Call;
  quote?: string;
  yamlQuote?: string;
  method?: boolean;
  triggerId?: boolean;
  path?: string[];
  locals?: Map<string, string>;
};

// Scan template delimiters in the scalar alone. Track the original offsets
// because one Jinja quote may take two characters in the YAML source.
function scalarAt(text: string, cursor: number) {
  if (!text.includes("{{") && !text.includes("{%")) return;
  let result:
    | { source: string; offsets: number[]; at: number; yamlQuote?: string }
    | undefined;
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
      if (at >= 0)
        result = {
          source,
          offsets,
          at,
          yamlQuote: single ? "'" : double ? '"' : undefined,
        };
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

type Frame = {
  close: string;
  argument: number;
  call?: Call;
  stateList?: Call;
  triggerList?: boolean;
};

function keyword(argument: string) {
  return /^\s*([a-zA-Z_]\w*)\s*=(?!=)/.exec(argument)?.[1];
}

function nextArgument(frame: Frame, source: string, comma: number) {
  const { call, argument } = frame;
  if (!call) {
    frame.argument = comma + 1;
    return;
  }
  const value = source.slice(argument, comma).trim();
  const key = keyword(value);
  if (key) call.used.push(key);
  if (
    call.kind === "function" &&
    (!call.index || (call.name === "is_state_attr" && key === "entity_id"))
  ) {
    const literal =
      /^(?:entity_id\s*=\s*)?(['"])([a-z0-9_]+\.[a-z0-9_]+)\1$/.exec(value);
    if (literal) call.firstArgument = literal[2];
  }
  if (call.name === "is_state_attr") {
    const position = call.index + (call.kind === "function" ? 0 : 1);
    if (key === "name" || (position === 1 && !call.used.length))
      call.attribute = /^(?:name\s*=\s*)?(['"])([a-z0-9_]+)\1$/.exec(
        value,
      )?.[2];
  }
  call.index++;
  frame.argument = comma + 1;
}

// A direct comparison with the automation trigger, never a property of
// another object, a filter, or a transformed ID.
function comparesTrigger(prefix: string, list: boolean) {
  const match =
    /(?:^[-+]?|[(,=]|\b(?:if|elif|and|or|not|else)\b)\s*trigger\s*\.\s*id(?:\s*(==|!=)|\s+(?:not\s+)?(in))\s*$/.exec(
      prefix,
    );
  return !!match && !!match[2] === list;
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
): TemplatePosition | undefined {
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
        const argument = frame ? source.slice(frame.argument, i) : "";
        const triggerId =
          (frame?.triggerList && !argument.trim()) ||
          comparesTrigger(source.slice(expression, i), false);
        const call = frame?.call
          ? { ...frame.call, keyword: keyword(argument) }
          : frame?.stateList;
        if (!triggerId && (!call || !/^\s*(?:\w+\s*=\s*)?$/.test(argument)))
          return;
        if (frame?.stateList && argument.trim() && !triggerId) return;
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
          yamlQuote: scalar.yamlQuote,
          locals: bindings.names(),
          kind: "function",
          ...(triggerId ? { triggerId: true } : { call }),
        };
      }
      i = end;
    } else if (char === "(" || char === "[" || char === "{") {
      const next: Frame = {
        close: char === "(" ? ")" : char === "[" ? "]" : "}",
        argument: i + 1,
      };
      if (
        (char === "[" || char === "(") &&
        comparesTrigger(source.slice(expression, i), true)
      )
        next.triggerList = true;
      // is_state accepts a list of comparison values. Keep its signature
      // for direct list elements without treating commas as new parameters.
      if (
        char === "[" &&
        frame?.call?.name === "is_state" &&
        frame.call.firstArgument &&
        frame.call.kind !== "filter" &&
        frame.call.index === (frame.call.kind === "function" ? 1 : 0)
      ) {
        const argument = source.slice(frame.argument, i);
        if (/^\s*(?:state\s*=\s*)?$/.test(argument))
          next.stateList = { ...frame.call, keyword: keyword(argument) };
      }
      if (char === "(") {
        const prefix = source.slice(expression, i);
        const match = /\b([a-zA-Z_]\w*)\s*$/.exec(prefix);
        if (match && !/\.\s*$/.test(prefix.slice(0, match.index))) {
          const before = prefix.slice(0, match.index);
          const kind = kindAfter(before);
          const piped =
            kind === "function"
              ? undefined
              : /(?:^|[(,=])\s*(['"])([a-z0-9_]+\.[a-z0-9_]+)\1\s*(?:\||is(?:\s+not)?)\s*$/.exec(
                  before,
                );
          next.call = {
            name: match[1],
            kind,
            firstArgument: piped?.[2],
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
  const method = /\.\s*$/.test(before) && /^\s*\(/.test(source.slice(end));
  if (!method && !path && /\.\s*$/.test(before)) return;
  const locals = bindings.names();
  if (
    path &&
    locals.get(path[0]) !== (path[0] === "loop" ? "Jinja loop" : undefined)
  )
    return;
  const frame = stack.at(-1);
  const position: TemplatePosition = {
    start: offsets[start],
    end: offsets[end],
    kind: kindAfter(before),
  };
  if (method) position.method = true;
  else if (path) position.path = path;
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
