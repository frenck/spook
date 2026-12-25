import { isMap, isSeq, visit } from "yaml";

import {
  sectionYaml,
  type ValidationSection,
} from "../../configuration/sections.ts";
import type { HomeData } from "../../home/home-data.ts";
import { variableLookup } from "../../variables/variable-scope.ts";
import { scalarOffsets } from "../decoded.ts";
import { type CallProblem, checkCall } from "./check.ts";
import { scanCalls } from "./scan.ts";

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
  // Without the list of functions there is nothing to hold a call against.
  const entries = await data.functions().catch(() => []);
  if (!entries.length || cancelled()) return [];
  const catalog = new Map(entries.map((fn) => [fn.kind + ":" + fn.name, fn]));
  const results: CallProblem[] = [];
  for (const section of candidates) {
    if (cancelled()) return [];
    const { text, kind, start: base } = section;
    const doc = sectionYaml(section);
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
