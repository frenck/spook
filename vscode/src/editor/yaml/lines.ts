export function lineStart(text: string, offset: number) {
  // Looking from before the start, lastIndexOf still finds a line break at the
  // start itself. Going up line by line would then never end.
  return offset > 0 ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
}

// Before the line break, also when that is a Windows one.
export function lineEnd(text: string, offset: number) {
  const newline = text.indexOf("\n", offset);
  const end = newline < 0 ? text.length : newline;
  return text[end - 1] === "\r" ? end - 1 : end;
}
