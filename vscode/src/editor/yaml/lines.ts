export function lineStart(text: string, offset: number) {
  // Looking from before the start, lastIndexOf still finds a line break at the
  // start itself. Going up line by line would then never end.
  return offset > 0 ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
}

export function leadingSpaces(line: string) {
  return line.search(/[^ ]|$/);
}

// The line breaks a file has, to write new lines the same way.
export function lineBreakOf(text: string) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

// A comment behind a value has to stay on its line, so it goes along.
export function commentAfter(text: string, end: number) {
  const comment = /^[ \t]+#[^\r\n]*/.exec(text.slice(end))?.[0] ?? "";
  return { comment, end: end + comment.length };
}

export function indented(lines: string[], indent: number, newline: string) {
  return lines.map((line) => " ".repeat(indent) + line).join(newline);
}

// Before the line break, also when that is a Windows one.
export function lineEnd(text: string, offset: number) {
  const newline = text.indexOf("\n", offset);
  if (newline < 0) return text.length;
  return text[newline - 1] === "\r" ? newline - 1 : newline;
}
