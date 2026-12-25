import { isMap, isScalar, parseDocument } from "yaml";

import { dashboardActions } from "../dashboard-position.ts";

type GesturePosition = {
  kind: "key" | "value";
  key: string;
  action?: string;
  existing: string[];
  start: number;
  end: number;
  quote: string;
};

export function gesturePosition(
  text: string,
  offset: number,
): GesturePosition | undefined {
  if (offset < 0 || offset > text.length) return;
  const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
  const newline = text.indexOf("\n", offset);
  const after = text
    .slice(offset, newline < 0 ? undefined : newline)
    .replace(/\r$/, "");
  const prefix =
    /(?:^|[{,])[ \t]*((?:action|"action"|'action'):[ \t]*)?(["']?)([\w-]*)$/.exec(
      before,
    );
  if (!prefix) return;
  const [, field, quote, left] = prefix;
  const right = /^[\w-]*/.exec(after)![0];
  const start = offset - left.length;
  const end = offset + right.length;
  const word = left + right;
  const closed = quote && after[right.length] === quote;
  const rest = after.slice(right.length + (closed ? 1 : 0));
  const colon = !field && /^[ \t]*:/.test(rest);
  if (!colon && !/^(?:[ \t]*(?:[,}]|$)|[ \t]+#)/.test(rest)) return;

  // Make a partial identifier or an empty slot into a real scalar for the
  // parser. The edit range still refers to the original unquoted identifier.
  const space = field?.endsWith(":") ? " " : "";
  const probe = start - quote.length + space.length;
  const source =
    text.slice(0, start - quote.length) +
    space +
    quote +
    (word || "placeholder") +
    quote +
    (!field && !colon ? ": " : "") +
    text.slice(end + (closed ? 1 : 0));
  const { contents } = parseDocument(source, {
    stringKeys: true,
    prettyErrors: false,
  });
  if (!isMap(contents)) return;
  for (const gesture of dashboardActions(contents, true)) {
    if (gesture.tag || gesture.has("<<")) continue;
    for (const { key, value } of gesture.items) {
      if (!isScalar(key) || key.tag || (field && key.value !== "action"))
        continue;
      const node = field ? value : key;
      if (!isScalar(node) || node.tag || node.range?.[0] !== probe) continue;
      const action = gesture.get("action", true);
      const selected = field
        ? word
        : isScalar(action) && !action.tag
          ? action.value
          : undefined;
      const existing = gesture.items.flatMap((item) =>
        (field || item.key !== key) &&
        isScalar(item.key) &&
        typeof item.key.value === "string"
          ? [item.key.value]
          : [],
      );
      return {
        kind: field ? "value" : "key",
        key: field ? "action" : word,
        ...(typeof selected === "string" && selected
          ? { action: selected }
          : {}),
        existing,
        start,
        end,
        quote,
      };
    }
  }
}
