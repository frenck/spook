import { isCollection, parseDocument, visit } from "yaml";

export type Move = { start: number; end: number; text: string };

const placeholder = "spook_value";

// Everything a value can follow on its line: list dashes, and a key. The
// parser decides afterwards whether it really is one.
const valueStart = /^( *(?:- +)*)((?:"[^"]*"|'[^']*'|[^\s#"'-][^#]*?):)?( *)$/;

// Move a template that starts a value to a line of its own, where it needs no
// quotes. The template itself can still be incomplete.
export function templateMove(text: string, opening: number): Move | undefined {
  if (!/^\{[{%#]/.test(text.slice(opening, opening + 2))) return;
  const value = valueAt(text, opening);
  if (value)
    return { start: opening, end: opening, text: ">\n" + value.indent };
}

// These take a list, and never a negative number. Behind any other key, wait
// for the space that makes it a list item.
const listKeys = new Set([
  ...["entity_id", "device_id", "area_id", "floor_id", "label_id"],
  ...["entities", "to", "from", "not_to", "not_from", "event_type", "weekday"],
  ...["triggers", "conditions", "actions", "sequence", "wait_for_trigger"],
  ...["if", "then", "else", "choose", "default", "parallel", "while", "until"],
  ...["and", "or", "not"],
  ...["views", "sections", "cards", "badges", "elements"],
]);

// Move the dash of a first list item below the key it was typed behind.
export function listMove(text: string, dash: number): Move | undefined {
  // With a space the item can follow already, from someone who types fast.
  const typed = /^-(?:( )|(?=\r?\n|$))/.exec(text.slice(dash));
  if (!typed) return;
  const value = valueAt(text, dash);
  if (!value?.key || (!typed[1] && !listKeys.has(value.key))) return;
  return { start: value.keyEnd, end: dash, text: "\n" + value.indent };
}

function valueAt(text: string, start: number) {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const match = valueStart.exec(text.slice(lineStart, start));
  if (!match) return;
  const [, lead, key, space] = match;
  if (key ? !space : !lead.includes("-")) return;

  const parent = key ? lead.length : lead.lastIndexOf("-");
  const newline = text.indexOf("\n", start);
  const rest = newline < 0 ? "" : text.slice(newline);

  // The new line would take in every deeper line below it, comments included,
  // and cannot join a list that is already there.
  const below = /^(?:[ \t]*\r?\n)*( *)(\S+)/.exec(rest);
  if (below) {
    const column = below[1].length;
    if (column > parent || (column === parent && key && below[2] === "-"))
      return;
  }

  if (!isPlainValue(text.slice(0, start) + placeholder + rest, start)) return;
  return {
    key: key?.slice(0, -1),
    keyEnd: start - space.length,
    indent: " ".repeat(parent + 2),
  };
}

// Quoted text, block text and flow collections can all hold a line that looks
// like a value. A plain value outside a flow collection is the only match.
function isPlainValue(text: string, start: number) {
  let found = false;
  visit(parseDocument(text, { stringKeys: true }), {
    Scalar(key, node, path) {
      if (node.range?.[0] !== start) return;
      found =
        key !== "key" &&
        node.type === "PLAIN" &&
        node.value === placeholder &&
        !path.some((parent) => isCollection(parent) && parent.flow);
      return visit.BREAK;
    },
  });
  return found;
}
