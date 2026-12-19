import {
  instance,
  instanceProblems,
  type Blueprint,
} from "../configuration/blueprints/inputs.ts";
import { requiredInputs } from "../configuration/blueprints/usage.ts";
import type { InstalledBlueprint } from "./catalog.ts";

type Issue = {
  start: number;
  end: number;
  message: string;
  code: string;
  fix?: { start: number; end: number; text: string; title: string };
};

export function blueprintIssues(
  text: string,
  installed: InstalledBlueprint[],
): Issue[] {
  if (!text.includes("use_blueprint")) return [];
  const item = instance(text);
  if (!item) return [];
  // The installed catalog omits unreadable definitions. Absence alone does
  // not mean the path is wrong.
  const definition = installed.find(({ path }) => path === item.path);
  if (!definition) return [];

  // Registry metadata has no source positions. Anchor missing keys in the
  // instance and reuse the same checks and edit plan as local YAML files.
  const model: Blueprint = {
    domain: "",
    refs: [],
    problems: [],
    inputs: new Map(
      definition.inputs.map(({ id, name, required }) => [
        id,
        { ...item.missingInputSpan, name, required },
      ]),
    ),
  };
  const issues: Issue[] = instanceProblems(item, model).map(
    ({ start, end, message, kind }) => ({
      start,
      end,
      message,
      code:
        kind === "missing"
          ? "blueprint.missing_input"
          : "blueprint.unknown_input",
    }),
  );
  const missing = issues.find(
    (issue) => issue.code === "blueprint.missing_input",
  );
  if (missing) {
    const plan = requiredInputs(text, item, model);
    if (plan)
      missing.fix = {
        start: plan.offset,
        end: plan.offset,
        text: plan.prefix + plan.fields.join(""),
        title: "Add missing blueprint inputs",
      };
  }
  return issues;
}
