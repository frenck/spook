import { isMap, isScalar, isSeq, parseDocument } from "yaml";

// Follow action sequences only. Service data and variables can also contain
// keys called "action" or "service".
function containsAction(section: unknown, offset: number): boolean {
  if (isSeq(section))
    return section.items.some((step) => containsAction(step, offset));
  if (!isMap(section)) return false;
  for (const key of ["action", "service"]) {
    const value = section.get(key, true);
    if (isScalar(value) && value.range?.[0] === offset) return true;
  }
  for (const key of ["then", "else", "default", "parallel", "sequence"]) {
    if (containsAction(section.get(key, true), offset)) return true;
  }
  const repeat = section.get("repeat", true);
  if (isMap(repeat) && containsAction(repeat.get("sequence", true), offset))
    return true;
  const choose = section.get("choose", true);
  return (
    isSeq(choose) &&
    choose.items.some(
      (branch) =>
        isMap(branch) && containsAction(branch.get("sequence", true), offset),
    )
  );
}

export function actionPosition(text: string, cursor: number) {
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const newline = text.indexOf("\n", cursor);
  const line = text.slice(lineStart, newline < 0 ? undefined : newline);
  const match =
    /^([ \t]*(?:-[ \t]+)*(?:action|service):[ \t]+)(["']?)([a-z0-9_.]*)\2(?:[ \t]+#.*)?\s*$/.exec(
      line,
    );
  if (!match) return;
  const [, prefix, quote, value] = match;
  const offset = lineStart + prefix.length;
  const start = offset + quote.length;
  const end = start + value.length;
  if (cursor < start || cursor > end) return;

  // Give an empty value a source location before checking its YAML context.
  const source =
    value || quote ? text : text.slice(0, start) + "x" + text.slice(end);
  const root = parseDocument(source, { stringKeys: true }).contents;
  if (!isMap(root)) return;
  if (
    containsAction(root.get("actions", true), offset) ||
    containsAction(root.get("action", true), offset)
  )
    return { start, end };
}
