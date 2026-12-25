export function lineStart(text: string, offset: number) {
  // Looking from before the start, lastIndexOf still finds a line break at the
  // start itself. Going up line by line would then never end.
  return offset > 0 ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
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
