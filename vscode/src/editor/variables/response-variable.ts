import { isScalar, type YAMLMap } from "yaml";

import { actionSteps } from "../automations/automation-rows.ts";
import { positionAt } from "../completion/action-position.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { variablesIn } from "./variable-scope.ts";

// On a service call response_variable declares an output. On stop it reads one.
export function* returnedVariables(root: YAMLMap) {
  for (const step of actionSteps(root)) {
    if (!step.has("stop")) continue;
    const value = step.get("response_variable", true);
    if (isScalar(value) && value.range && typeof value.value === "string") {
      const [start, end] = value.range;
      yield { name: value.value, start, end };
    }
  }
}

export function responsePosition(
  text: string,
  cursor: number,
  kind: DocumentKind,
) {
  if (kind === "dashboard") return;
  return positionAt(text, cursor, (root, offset) => {
    for (const entry of returnedVariables(root)) {
      if (entry.start !== offset) continue;
      return {
        kind: "response",
        variables: variablesIn(root, offset, kind).filter((v) => v.definition),
      };
    }
  });
}
