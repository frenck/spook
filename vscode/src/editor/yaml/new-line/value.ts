import { isCollection, isPair, isScalar, visit } from "yaml";

import { lineStart } from "../lines.ts";
import { parseYaml } from "../parse.ts";
import type { Edit } from "../spans.ts";

const placeholder = "spook_value";

// Everything a value can follow on its line: list dashes, and a key. The
// parser decides afterwards whether it really is one.
const valueStart = /^( *(?:- +)*)((?:"[^"]*"|'[^']*'|[^\s#"'-][^#]*?):)?( *)$/;

// Move a template that starts a value to a line of its own, where it needs no
// quotes. The template itself can still be incomplete.
export function templateMove(text: string, opening: number): Edit | undefined {
  if (!/^\{[{%#]/.test(text.slice(opening, opening + 2))) return;
  const value = valueAt(text, opening);
  if (value)
    return { start: opening, end: opening, text: ">\n" + value.indent };
}

// Start the text of | or > on the line below, where it has to be anyway.
export function textMove(text: string, sign: number): Edit | undefined {
  // From someone who types fast, the minus of |- can be there already.
  const typed = /^[|>][-+]?(?=\r?\n|$)/.exec(text.slice(sign))?.[0];
  const value = typed && valueAt(text, sign);
  if (value)
    return {
      start: sign,
      end: sign + typed.length,
      text: typed + "\n" + value.indent,
    };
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
export function listMove(text: string, dash: number): Edit | undefined {
  // With a space the item can follow already, from someone who types fast.
  const typed = /^-(?:( )|(?=\r?\n|$))/.exec(text.slice(dash));
  if (!typed) return;
  const value = valueAt(text, dash);
  if (!value?.key || (!typed[1] && !listKeys.has(value.key))) return;
  return { start: value.keyEnd, end: dash, text: "\n" + value.indent };
}

// One value that can be written without a comma in it: an ID, a state or a day.
const single = /^("[^"\r\n]*"|'[^'\r\n]*'|-?\w[\w.-]*(?: [\w.-]+)*)(, *)/;

// These take one value or a list of them, and those values have no commas.
const oneOrMore = new Set([
  ...["entity_id", "device_id", "area_id", "floor_id", "label_id"],
  ...["to", "from", "not_to", "not_from", "event_type", "weekday"],
]);

// Turn a value with a comma behind it into a list, ready for the next item.
export function commaMove(text: string, start: number): Edit | undefined {
  const typed = single.exec(text.slice(start));
  if (!typed) return;
  const value = valueAt(text, start);
  if (!value?.owner || !oneOrMore.has(value.owner)) return;

  const [, item, comma] = typed;
  const end = start + item.length + comma.length;
  if (value.key) {
    const dash = "\n" + value.indent + "- ";
    return { start: value.keyEnd, end, text: dash + item + dash };
  }
  const dash = "\n" + value.indent.slice(2) + "- ";
  return { start: start + item.length, end, text: dash };
}

function valueAt(text: string, start: number) {
  const lineOffset = lineStart(text, start);
  const match = valueStart.exec(text.slice(lineOffset, start));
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

  const plain = plainValue(text.slice(0, start) + placeholder + rest, start);
  if (!plain) return;
  return {
    key: key?.slice(0, -1),
    owner: plain.owner,
    keyEnd: start - space.length,
    indent: " ".repeat(parent + 2),
  };
}

// Quoted text, block text and flow collections can all hold a line that looks
// like a value. A plain value outside a flow collection is the only match.
function plainValue(text: string, start: number) {
  let found: { owner?: string } | undefined;
  visit(parseYaml(text), {
    Scalar(key, node, path) {
      if (node.range?.[0] !== start) return;
      if (
        key !== "key" &&
        node.type === "PLAIN" &&
        node.value === placeholder &&
        !path.some((parent) => isCollection(parent) && parent.flow)
      ) {
        // The key it belongs to, directly or as an item of its list.
        const pair = path.at(isPair(path.at(-1)) ? -1 : -2);
        found =
          isPair(pair) && isScalar(pair.key)
            ? { owner: String(pair.key.value) }
            : {};
      }
      return visit.BREAK;
    },
  });
  return found;
}
