export function lineStart(text: string, offset: number) {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

// Before the line break, also when that is a Windows one.
export function lineEnd(text: string, offset: number) {
  const newline = text.indexOf("\n", offset);
  const end = newline < 0 ? text.length : newline;
  return text[end - 1] === "\r" ? end - 1 : end;
}
