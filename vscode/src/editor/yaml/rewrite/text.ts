// Plain text of a few words is never read as a number, a date or a boolean.
export function isProse(value: string) {
  return /\s/.test(value) && /\p{L}{2}/u.test(value);
}

// The lines of text in a block, or nothing when a block cannot hold it.
export function blockText(value: string) {
  // Control characters need an escape, and only quotes have those.
  if (/[^\P{Cc}\t\n]|[\p{Cs}\u2028\u2029\ufeff]/u.test(value)) return;
  // Editors take spaces away at the end of a line. Quotes protect them.
  if (/[ \t](?:\n|$)/.test(value)) return;
  // The first line sets the indentation, so it cannot have its own.
  if (/^\n*[ \t]/.test(value) || !value.trim() || value.endsWith("\n\n"))
    return;
  return value.replace(/\n$/, "").split("\n");
}

const width = 80;

// The lines of text in a > block. A line break there reads as a space, and an
// empty line as a line break.
export function foldedText(value: string, indent: number) {
  const room = Math.max(width - indent, width / 2);
  return value
    .replace(/\n$/, "")
    .split("\n")
    .flatMap((line, index) => [...(index ? [""] : []), ...wrapped(line, room)]);
}

function wrapped(text: string, room: number) {
  const lines: string[] = [];
  let line = "";
  // Several spaces in a row have to stay together on one line.
  for (const word of text.split(/(?<=\S) (?=\S)/)) {
    if (line && line.length + 1 + word.length > room) {
      lines.push(line);
      line = word;
    } else line = line ? line + " " + word : word;
  }
  return [...lines, line];
}

// Longer text with lines of its own is unreadable with \n in it.
const longest = 200;

export function quotedText(value: string) {
  if (value.trimEnd().includes("\n") && value.length > longest) return;
  const escapes = /[\n\t]/.test(value);
  if (/["\\]/.test(value) && !value.includes("'") && !escapes)
    return "'" + value + "'";
  return JSON.stringify(value);
}
