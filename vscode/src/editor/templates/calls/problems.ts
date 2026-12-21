import { isMap, isSeq, parseDocument, visit, type Scalar } from "yaml";
import type { ValidationSection } from "../../configuration/sections.ts";
import type { HomeData } from "../../home/home-data.ts";
import { variableLookup } from "../../variables/variable-scope.ts";
import { checkCall, type CallProblem } from "./check.ts";
import { scanCalls } from "./scan.ts";

// Match decoded tokens to their original UTF-16 offsets. YAML may have
// folded whitespace or doubled quotes. Decline other escapes if uncertain.
export function scalarOffsets(text: string, node: Scalar, decoded: string) {
  if (!node.range) return;
  let [i, end] = node.range;
  const single = node.type === "QUOTE_SINGLE";
  const double = node.type === "QUOTE_DOUBLE";
  if (single || double) {
    i++;
    end--;
  }
  if (node.type === "BLOCK_LITERAL" || node.type === "BLOCK_FOLDED")
    i = text.indexOf("\n", i) + 1;
  const result: number[] = [];
  for (let at = 0; at < decoded.length; at++) {
    if (/\s/.test(decoded[at])) continue;
    while (i < end && /\s/.test(text[i])) i++;
    if (i >= end) return;
    result[at] = i;
    if (single && text[i] === "'" && text[i + 1] === "'") i++;
    else if (double && text[i] === "\\") {
      if (!/["\\]/.test(text[i + 1])) return;
      i++;
    }
    if (text[i++] !== decoded[at]) return;
  }
  return result;
}

export async function callProblems(
  sections: ValidationSection[],
  data: Pick<HomeData, "functions">,
  cancelled: () => boolean,
) {
  const candidates = sections.filter(
    (s) =>
      s.kind !== "dashboard" && /\{[{%]/.test(s.text) && s.text.includes("("),
  );
  if (!candidates.length || cancelled()) return [];
  const entries = await data.functions().catch(() => []);
  if (!entries.length || cancelled()) return [];
  const catalog = new Map(entries.map((fn) => [fn.kind + ":" + fn.name, fn]));
  const results: CallProblem[] = [];
  for (const { text, kind, start: base } of candidates) {
    if (cancelled()) return [];
    const doc = parseDocument(text, {
      stringKeys: true,
      logLevel: "silent",
      prettyErrors: false,
    });
    if (doc.errors.length) continue;
    const root = isSeq(doc.contents) ? doc.contents.items[0] : doc.contents;
    if (!isMap(root) || root.has("use_blueprint")) continue;
    const lookup = variableLookup(root, kind);
    visit(root, {
      Scalar(key, node) {
        const value = node.value;
        if (
          key === "key" ||
          node.tag ||
          typeof value !== "string" ||
          !value.includes("(") ||
          !/\{[{%]/.test(value)
        )
          return;
        // A valid call needs neither source offsets nor a walk through the
        // preceding actions. Resolve those once per scalar with a candidate
        // diagnostic, then discard calls shadowed by a local declaration.
        let map: number[] | undefined;
        let shadowed: ReturnType<typeof lookup>;
        for (const call of scanCalls(value)) {
          const fn = catalog.get(call.kind + ":" + call.name);
          if (!fn) continue;
          const problems = checkCall(call, fn);
          if (!problems.length) continue;
          map ??= scalarOffsets(text, node, value);
          if (!map) return;
          shadowed ??= lookup(map[call.start]);
          if (!shadowed) return;
          if (call.kind === "function" && shadowed(call.name)) continue;
          for (const problem of problems) {
            const start = map[problem.start],
              last = map[problem.end - 1];
            if (start === undefined || last === undefined) continue;
            if (
              problem.replacement &&
              text.slice(start, last + 1) !==
                value.slice(problem.start, problem.end)
            )
              continue;
            results.push({
              ...problem,
              start: start + base,
              end: last + 1 + base,
            });
          }
        }
      },
    });
  }
  return results;
}
