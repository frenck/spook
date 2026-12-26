import { isScalar, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { actionName } from "../automations/automation-rows.ts";
import { actionMetadata } from "../home/action-catalog.ts";

export type ResponseIssue = {
  code: "action.response_required" | "action.response_unsupported";
  start: number;
  end: number;
  message: string;
  replacements: string[];
};

// Home Assistant omits response for actions that return no data. Direct
// script calls have optional responses, while script.turn_on starts a task.
export function responseIssue(
  step: YAMLMap,
  services: unknown,
  offset: number,
): ResponseIssue | undefined {
  const id = actionName(step);
  if (
    !id ||
    step.has("<<") ||
    step.has("service_template") ||
    (step.has("action") && step.has("service"))
  )
    return;
  const action = step.get("action", true) ?? step.get("service", true);
  if (!isScalar(action) || action.tag || !action.range) return;
  const meta = actionMetadata(services, id);
  if (!meta) return;

  if (!step.has("response_variable")) {
    if (!mapping(meta.response) || meta.response.optional !== false) return;
    return {
      code: "action.response_required",
      start: offset + action.range[0],
      end: offset + action.range[1],
      message: t("“{0}” requires a response_variable to store its result.", id),
      replacements: [],
    };
  }

  if ("response" in meta) return;
  const key = step.items.find(
    ({ key }) => isScalar(key) && key.value === "response_variable",
  )?.key;
  if (!isScalar(key) || !key.range) return;
  return {
    code: "action.response_unsupported",
    start: offset + key.range[0],
    end: offset + key.range[1],
    message:
      id === "script.turn_on"
        ? t(
            "script.turn_on starts a script without waiting for its result. Call the script directly to use response_variable.",
          )
        : t("“{0}” returns no data. Remove response_variable.", id),
    replacements: [],
  };
}
