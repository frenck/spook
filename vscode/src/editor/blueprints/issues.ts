import { t } from "../../i18n.ts";
import {
  type Blueprint,
  type BlueprintInstance,
  instance,
  instanceProblems,
} from "../configuration/blueprints/inputs.ts";
import { requiredInputs } from "../configuration/blueprints/usage.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { InstalledBlueprint } from "./catalog.ts";

type Issue = {
  start: number;
  end: number;
  message: string;
  code: string;
  fix?: { start: number; end: number; text: string; title: string };
};

function missingEdit(text: string, item: BlueprintInstance, model: Blueprint) {
  const { inputKey, inputStart, inputEnd } = item;
  // Strip only a same-line empty map. The shared planner verifies the block
  // header and reparses the result with any trailing comment still in place.
  if (
    inputKey !== undefined &&
    inputStart !== undefined &&
    inputEnd !== undefined &&
    /^input: +$/.test(text.slice(inputKey, inputStart)) &&
    /^\{ *\}$/.test(text.slice(inputStart, inputEnd))
  ) {
    const start = inputKey + "input:".length;
    const block = text.slice(0, start) + text.slice(inputEnd);
    const plan = requiredInputs(block, item, model);
    if (!plan) return;
    return {
      start,
      end: inputEnd + (plan.offset - start),
      names: plan.names,
      text: block.slice(start, plan.offset) + plan.fields.join(""),
    };
  }
  const plan = requiredInputs(text, item, model);
  if (plan)
    return {
      start: plan.offset,
      end: plan.offset,
      names: plan.names,
      text: plan.prefix + plan.fields.join(""),
    };
}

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
    const edit = missingEdit(text, item, model);
    if (edit) {
      const { names, ...change } = edit;
      missing.fix = {
        ...change,
        title: t(
          "Add missing blueprint inputs · {0}",
          display(names.join(", ")),
        ),
      };
    }
  }
  return issues;
}
