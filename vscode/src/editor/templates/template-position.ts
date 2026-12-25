import { parseDocument, type Scalar, visit } from "yaml";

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
  comparison?: boolean;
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
  expanded?: Set<string>;
  path?: string[];
  locals?: Map<string, string>;
};

// Scan template delimiters in the scalar alone. Track the original offsets
// because one Jinja quote may take two characters in the YAML source.
export function decodeScalar(text: string, node: Scalar, cursor?: number) {
  if (node.tag === "!secret" || node.tag === "!input") return;
  let [start, end] = node.range!;
  const single = node.type === "QUOTE_SINGLE";
  const double = node.type === "QUOTE_DOUBLE";
  if (single || double) {
    if (text[end - 1] === text[start] && (cursor === undefined || cursor < end))
      end--;
    start++;
  }
  if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED") {
    start = text.indexOf("\n", start) + 1;
    if (!start || (cursor !== undefined && start > cursor)) return;
  }
  if (!text.slice(start, cursor ?? end).includes("{")) return;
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
  const at = cursor === undefined ? source.length : offsets.indexOf(cursor);
  if (at >= 0)
    return {
      source,
      offsets,
      at,
      yamlQuote: single ? "'" : double ? '"' : undefined,
    };
}
type TemplateSource = NonNullable<ReturnType<typeof decodeScalar>>;
export function scalarAt(
  text: string,
  cursor: number,
  document?: ReturnType<typeof parseDocument>,
) {
  if (!text.includes("{{") && !text.includes("{%")) return;
  let result: TemplateSource | undefined;
  visit(document ?? parseDocument(text, { stringKeys: true }), {
    Scalar(key, node) {
      if (
        key === "key" ||
        !node.range ||
        node.range[0] >= cursor ||
        cursor > node.range[1]
      )
        return;
      result = decodeScalar(text, node, cursor);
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
  listCall?: Call;
  expanded?: Set<string>;
  triggerList?: boolean;
};

function keyword(argument: string) {
  return /^\s*([a-zA-Z_]\w*)\s*=(?!=)/.exec(argument)?.[1];
}

function nextArgument(frame: Frame, source: string, comma: number) {
  const { call, argument } = frame;
  if (!call) {
    if (frame.expanded) {
      const literal = /^(['"])([a-z0-9_]+\.[a-z0-9_]+)\1$/.exec(
        source.slice(argument, comma).trim(),
      );
      if (literal) frame.expanded.add(literal[2]);
    }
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

// Only an unmodified helper result has the advertised state or attribute
// options. Keep the actual helper name for local shadowing checks.
function comparesState(prefix: string, list: boolean): Call | undefined {
  const operator = (list ? /\b(?:not\s+)?in\s*$/ : /(?:==|!=)\s*$/).exec(
    prefix,
  );
  if (!operator) return;
  const match =
    /(?:^[-+]?|[(,=]|\b(?:if|elif|and|or|not|else)\b)\s*(states|state_attr)\s*\(\s*(['"])([a-z0-9_]+\.[a-z0-9_]+)\2\s*(?:,\s*(['"])([a-z0-9_]+)\4\s*)?\)\s*$/.exec(
      prefix.slice(0, operator.index),
    );
  if (!match || (match[1] === "state_attr") !== !!match[5]) return;
  return {
    name: match[1],
    kind: "function",
    firstArgument: match[3],
    attribute: match[5],
    comparison: true,
    index: 0,
    used: [],
    argumentStart: false,
  };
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
  document?: ReturnType<typeof parseDocument>,
  scalar = scalarAt(text, cursor, document),
): TemplatePosition | undefined {
  if (scalar) return scan(scalar);
}

type TriggerLiteral = { id: string; start: number; end: number };

export function triggerLiterals(text: string, node: Scalar) {
  const found: TriggerLiteral[] = [];
  if (
    node.range &&
    typeof node.value === "string" &&
    node.value.includes("trigger")
  ) {
    const scalar = decodeScalar(text, node);
    if (scalar) scan(scalar, found);
  }
  return found;
}

// A text in quotes, with what is in front of it.
type Quoted = {
  start: number;
  end: number;
  // From the start of the tag, and from the start of its own argument.
  prefix: string;
  argument: string;
  frame?: Frame;
  triggerId: boolean;
};

function quotedAt(
  source: string,
  start: number,
  end: number,
  expression: number,
  frame?: Frame,
): Quoted {
  const prefix = source.slice(expression, start);
  const argument = frame ? source.slice(frame.argument, start) : "";
  const triggerId =
    (!!frame?.triggerList && !argument.trim()) ||
    comparesTrigger(prefix, false);
  return { start, end, prefix, argument, frame, triggerId };
}

// The ID of a trigger that a template compares with.
function triggerLiteral(
  { source, offsets }: TemplateSource,
  { start, end, frame, triggerId }: Quoted,
): TriggerLiteral | undefined {
  const id = source.slice(start + 1, end);
  const suffix = frame?.triggerList
    ? /^\s*[,\])]/
    : /^\s*(?:[-+]?[}%]}|[),\]]|(?:and|or|if|else)\b)/;
  if (
    triggerId &&
    id &&
    !/[\\\r\n]/.test(id) &&
    suffix.test(source.slice(end + 1))
  )
    return { id, start: offsets[start + 1], end: offsets[end] };
}

// What the text in quotes at the cursor is for. Nothing when it is not a value
// that somebody can choose.
function quotedPosition(
  { source, at, offsets, yamlQuote }: TemplateSource,
  { start, end, prefix, argument, frame, triggerId }: Quoted,
  locals: Map<string, string>,
): TemplatePosition | undefined {
  const comparison = comparesState(prefix, false);
  const call =
    comparison ??
    (frame?.call
      ? { ...frame.call, keyword: keyword(argument) }
      : frame?.listCall);
  if (
    !triggerId &&
    !comparison &&
    (!call || !/^\s*(?:\w+\s*=\s*)?$/.test(argument))
  )
    return;
  if (frame?.listCall && argument.trim() && !triggerId) return;

  const expanded = !triggerId && !comparison ? frame?.expanded : undefined;
  if (expanded && end < source.length) {
    const suffix = source.slice(end + 1);
    if (!/^\s*(?:[,\]]|$)/.test(suffix)) return;
    // Only count adjacent literal siblings. A nested call can also
    // contain quoted IDs, but may return something else entirely.
    const sibling = /\s*,\s*(['"])([a-z0-9_]+\.[a-z0-9_]+)\1(?=\s*[,\]])/y;
    let match;
    while ((match = sibling.exec(suffix))) expanded.add(match[2]);
  }

  // An unfinished quote can run through the rest of a block scalar.
  // Never replace trailing template code or a different line.
  let limit = end;
  // The next quote may actually open another call. Entity IDs cannot
  // contain parentheses, whitespace or template delimiters.
  if (
    call?.name === "states" &&
    !comparison &&
    call.kind === "function" &&
    (call.keyword === "entity_id" || (!call.index && !call.keyword))
  ) {
    limit = start + 1;
    while (limit < end && /[\w.-]/.test(source[limit])) limit++;
    if (at > limit) return;
  } else if (end === source.length) {
    limit = at;
    while (limit < end && /[\w.-]/.test(source[limit])) limit++;
  }
  if (/[\r\n]/.test(source.slice(start + 1, limit))) return;

  return {
    start: offsets[start + 1],
    end: offsets[limit],
    quote: source[start],
    yamlQuote,
    locals,
    kind: "function",
    ...(triggerId ? { triggerId: true } : { call }),
    ...(expanded && { expanded }),
  };
}

// What a bracket starts: a call, a list of values for one, or just a bracket.
function openedFrame(
  source: string,
  bracket: number,
  expression: number,
  frame?: Frame,
): Frame {
  const char = source[bracket];
  const next: Frame = {
    close: char === "(" ? ")" : char === "[" ? "]" : "}",
    argument: bracket + 1,
  };
  if (char === "{") return next;

  const prefix = source.slice(expression, bracket);
  if (comparesTrigger(prefix, true)) next.triggerList = true;
  else next.listCall = comparesState(prefix, true);
  if (char === "(") {
    if (!next.listCall) next.call = callBefore(prefix);
    return next;
  }

  const { call } = frame ?? {};
  if (!frame || !call) return next;
  const argument = source.slice(frame.argument, bracket);
  // Keep the signature for direct list elements without treating
  // commas inside a list as new parameters.
  if (
    call.name === "expand" &&
    call.kind !== "test" &&
    !call.used.length &&
    !argument.trim()
  ) {
    next.listCall = call;
    next.expanded = new Set();
  }
  if (
    call.name === "is_state" &&
    call.firstArgument &&
    call.kind !== "filter" &&
    call.index === (call.kind === "function" ? 1 : 0) &&
    /^\s*(?:state\s*=\s*)?$/.test(argument)
  )
    next.listCall = { ...call, keyword: keyword(argument) };
  return next;
}

// The function, filter or test with its name right in front of a bracket.
function callBefore(prefix: string): Call | undefined {
  const match = /\b([a-zA-Z_]\w*)\s*$/.exec(prefix);
  if (!match || /\.\s*$/.test(prefix.slice(0, match.index))) return;

  const before = prefix.slice(0, match.index);
  const kind = kindAfter(before);
  const piped =
    kind === "function"
      ? undefined
      : /(?:^|[(,=])\s*(['"])([a-z0-9_]+\.[a-z0-9_]+)\1\s*(?:\||is(?:\s+not)?)\s*$/.exec(
          before,
        );
  return {
    name: match[1],
    kind,
    firstArgument: piped?.[2],
    index: 0,
    used: [],
    argumentStart: false,
  };
}

// The name at the cursor, also when it is still empty.
function wordPosition(
  { source, at, offsets }: TemplateSource,
  expression: number,
  locals: Map<string, string>,
  frame?: Frame,
): TemplatePosition | undefined {
  let start = at,
    end = at;
  while (start > expression && /\w/.test(source[start - 1])) start--;
  while (end < source.length && /\w/.test(source[end])) end++;
  const before = source.slice(expression, start);
  if (/^\d/.test(source.slice(start, end))) return;

  const path = receiver(before);
  const method = /\.\s*$/.test(before) && /^\s*\(/.test(source.slice(end));
  if (!method && !path && /\.\s*$/.test(before)) return;
  if (
    path &&
    locals.get(path[0]) !== (path[0] === "loop" ? "Jinja loop" : undefined)
  )
    return;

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

// Walks to the cursor and says what is there. With `literals` it goes on to
// the end, and collects the IDs that the template compares the trigger with.
function scan(
  scalar: TemplateSource,
  literals?: TriggerLiteral[],
): TemplatePosition | undefined {
  let pending: TriggerLiteral[] = [];
  const { source, at } = scalar;
  const stack: Frame[] = [];
  const bindings = new Bindings();
  const separators: number[] = [];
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
      if (pending.length) {
        literals?.push(...pending);
        pending = [];
      }
      if (close === "%}") {
        bindings.statement(source.slice(expression, i), separators);
        separators.length = 0;
      }
      close = "";
      i++;
      continue;
    }
    if (close === "#}") continue;

    const frame = stack.at(-1);
    const char = source[i];
    if (char === "'" || char === '"') {
      const end = stringEnd(source, i);
      if (end >= at || literals) {
        const quoted = quotedAt(source, i, end, expression, frame);
        if (!literals) return quotedPosition(scalar, quoted, bindings.names());
        const literal = triggerLiteral(scalar, quoted);
        if (literal && !bindings.names().has("trigger")) pending.push(literal);
      }
      i = end;
    } else if (char === "(" || char === "[" || char === "{") {
      // Bound the work of matching comparison prefixes in incomplete code.
      if (stack.length >= 64) return;
      stack.push(openedFrame(source, i, expression, frame));
    } else if (char === frame?.close) stack.pop();
    else if (char === "," && frame) nextArgument(frame, source, i);
    else if (char === "," && close === "%}") separators.push(i - expression);
  }
  if (close === "}}" || close === "%}")
    return wordPosition(scalar, expression, bindings.names(), stack.at(-1));
}
