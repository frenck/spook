import { validationLocations } from "../navigation/yaml-path.ts";
import { traceRanges } from "../runs/trace-paths.ts";
import type { Span } from "../yaml/spans.ts";
import type { Kind } from "./facts.ts";

// The step itself, or else the one it is in.
export function around(path: string) {
  const parts = path.split("/");
  return parts
    .map((_, index) => parts.slice(0, parts.length - index).join("/"))
    .filter((step) => step.includes("/"));
}

// Of the first step that has one. With the steps of around(), that is the step
// itself, or the smallest one around it that is in the text.
export function closestSpan(spans: Map<string, Span>, steps: string[]) {
  for (const step of steps) {
    const span = spans.get(step);
    if (span) return span;
  }
}

// Where a step of the answer is in the text of now. A path only counts steps,
// so when the text changed, the whole step has to be the same one still.
export function stepSpan(asked: string, now: string, kind: Kind, path: string) {
  const steps = around(path);
  const top = path.split("/", 2).join("/");
  const spans = traceRanges(now, kind, steps);
  if (asked !== now) {
    const before = traceRanges(asked, kind, [top]).get(top);
    const after = spans.get(top);
    if (!before || !after) return;
    if (
      asked.slice(before.start, before.end) !==
      now.slice(after.start, after.end)
    )
      return;
  }
  return closestSpan(spans, steps);
}

// Home Assistant names them the way they are written today.
const olderNames: Record<string, string> = {
  actions: "action",
  conditions: "condition",
  triggers: "trigger",
};

export function problemSpan(
  text: string,
  path: (string | number)[],
): Span | undefined {
  let locate: ReturnType<typeof validationLocations>;
  try {
    locate = validationLocations(text);
  } catch {
    // A draft can be halfway a change. The problem then has no line.
    return;
  }
  const [first, ...rest] = path;
  const older = olderNames[first];
  const found = locate(path);
  if (!found.key && older) return locate([older, ...rest]).span;
  return found.span;
}
