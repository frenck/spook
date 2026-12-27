// The status bar is shared. A long name gives way before the rest does.
export function shorten(text: string, limit: number) {
  const chars = Array.from(text);
  return chars.length > limit
    ? chars
        .slice(0, limit - 1)
        .join("")
        .trimEnd() + "…"
    : text;
}
