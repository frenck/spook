import { t } from "../../../i18n.ts";
import { typo } from "../../validation/input-schema.ts";
import type { Callable } from "../template-functions.ts";
import type { Call } from "./scan.ts";

export type CallProblem = {
  start: number;
  end: number;
  message: string;
  code: string;
  replacement?: string;
};

export function checkCall(call: Call, fn: Callable): CallProblem[] {
  const params = fn.parameters;
  if (!params || call.name !== fn.name || call.kind !== fn.kind) return [];

  // The catalog already omits the input of a filter or test.
  const positional = params.filter(
    (p) => p.kind === "positional" || p.kind === "both",
  );
  const named = new Set(
    params
      .filter((p) => p.kind === "both" || p.kind === "keyword")
      .map((p) => p.name),
  );
  const args = params.some((p) => p.kind === "args");
  const kwargs = params.some((p) => p.kind === "kwargs");
  const bound = new Set<string>();
  const seen = new Set<string>();
  const problems: CallProblem[] = [];
  const unsupported = new Map<string, CallProblem>();
  let count = 0;
  for (const { name, start, end } of call.args) {
    if (name === undefined) {
      if (seen.size)
        return [
          {
            start,
            end,
            code: "template.call.positional",
            message: t("Put positional arguments before keyword arguments."),
          },
        ];
      const param = positional[count++];
      if (param) bound.add(param.name);
      else if (!args && count === positional.length + 1)
        problems.push({
          start,
          end,
          code: "template.call.excess",
          message: t(
            "“{0}” does not accept another positional argument.",
            fn.name,
          ),
        });
      continue;
    }

    // A positional-only parameter can share its name with a **kwargs key.
    if (seen.has(name) || (named.has(name) && bound.has(name))) {
      unsupported.delete(name);
      problems.push({
        start,
        end,
        code: "template.call.duplicate",
        message: t("“{0}” was already supplied to “{1}”.", name, fn.name),
      });
      continue;
    }
    seen.add(name);
    if (named.has(name)) bound.add(name);
    else if (!kwargs) {
      if (positional.some((p) => p.name === name)) {
        problems.push({
          start,
          end,
          code: "template.call.positional",
          message: t(
            "“{0}” requires “{1}” to be passed by position.",
            fn.name,
            name,
          ),
        });
        continue;
      }
      const problem = {
        start,
        end,
        code: "template.call.keyword",
        message: t("“{0}” does not accept the keyword “{1}”.", fn.name, name),
      };
      unsupported.set(name, problem);
      problems.push(problem);
    }
  }

  // Check all bindings before suggesting a change. Two misspellings must
  // never offer competing edits for the same parameter.
  const fixes = new Map<string, CallProblem | undefined>();
  for (const [name, problem] of unsupported) {
    const matches = [...named].filter(
      (candidate) => !bound.has(candidate) && typo(name, candidate),
    );
    if (matches.length === 1) {
      const [match] = matches;
      fixes.set(match, fixes.has(match) ? undefined : problem);
    }
  }
  for (const [replacement, problem] of fixes) {
    if (problem) problem.replacement = replacement;
  }

  // Fix argument binding errors before reporting missing parameters.
  if (problems.length) return problems;
  const missing = params.filter(
    (p) =>
      p.required &&
      !bound.has(p.name) &&
      p.kind !== "args" &&
      p.kind !== "kwargs",
  );
  if (missing.length)
    problems.push({
      start: call.start,
      end: call.end,
      code: "template.call.missing",
      message: t(
        "“{0}” requires {1}.",
        fn.name,
        missing.map((p) => `“${p.name}”`).join(", "),
      ),
    });
  return problems;
}
