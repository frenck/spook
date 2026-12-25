import { LineCounter, parseDocument } from "yaml";

// Everything before the first word of a line: indentation and list dashes.
const lead = /^[ \t]*(?:-[ \t]+)*/;

export function tabInLead(line: string) {
  return lead.exec(line)![0].includes("\t");
}

const tabSizes = [2, 4, 8];

// Replace the tabs YAML trips over. Tabs inside text stay, since they can be
// meant. Prefer the width the editor shows them with.
export function withoutTabs(text: string, tabSize: number) {
  let first: string | undefined;
  for (const size of new Set([tabSize, ...tabSizes])) {
    const { fixed, errors } = replaceTabs(text, size);
    if (fixed === text) return;
    if (!errors) return fixed;
    first ??= fixed;
  }
  return first;
}

function replaceTabs(text: string, size: number) {
  const lines = text.split("\n");
  for (;;) {
    const fixed = lines.join("\n");
    const { errors } = parseDocument(fixed, {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "silent",
    });

    // One wrong line can hide the next, so look again after each round.
    const lineAt = lineFinder(lines);
    const wrong = new Set(errors.map(({ pos }) => lineAt(pos[0])));
    const tabbed = [...wrong].filter((line) => tabInLead(lines[line] ?? ""));
    if (!tabbed.length) return { fixed, errors: errors.length };
    for (const line of tabbed)
      lines[line] = lines[line].replace(lead, (start) => spaces(start, size));
  }
}

function lineFinder(lines: string[]) {
  const counter = new LineCounter();
  let start = 0;
  for (const line of lines) {
    counter.addNewLine(start);
    start += line.length + 1;
  }
  return (offset: number) => counter.linePos(offset).line - 1;
}

// A tab runs to the next stop, which depends on what is before it.
function spaces(start: string, size: number) {
  let result = "";
  for (const character of start)
    result +=
      character === "\t"
        ? " ".repeat(size - (result.length % size))
        : character;
  return result;
}
