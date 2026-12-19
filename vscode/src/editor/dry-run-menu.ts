import { describeExpectation, type Expectation } from "./dry-expectation.ts";
import type { prediction, Prediction, TriggerChoice } from "./dry-run.ts";

type Item = Prediction & {
  action?:
    "save" | "browse" | "expect" | "draft" | "run" | "add" | "edit" | "trigger";
  id?: string;
};

type Menu = {
  expect?: Expectation;
  trigger?: TriggerChoice;
  multipleTriggers: boolean;
  result?: ReturnType<typeof prediction>;
  hasDraft: boolean;
  supportsChecks: boolean;
  saved: boolean;
  assume: Record<string, string>;
  recovered: Record<string, string>;
};

export function dryRunItems({
  expect,
  trigger,
  multipleTriggers,
  result,
  hasDraft,
  supportsChecks,
  saved,
  assume,
  recovered,
}: Menu) {
  const items: Item[] = [
    {
      label: expect
        ? "$(beaker) Check expectation"
        : result
          ? "$(refresh) Run again"
          : "$(beaker) Simulate",
      action: "run",
      description: trigger && trigger.label + " · " + trigger.description,
      detail:
        "No actions are sent. Unspecified states and attributes come from the connected home.",
    },
  ];
  if (result?.check) items.push(result.check);
  if (supportsChecks)
    items.push({
      label: expect ? "$(edit) Change expectation" : "$(add) Add expectation",
      detail: expect ? describeExpectation(expect) : undefined,
      action: "expect",
    });
  if (saved) {
    if (expect)
      items.push({ label: "$(save) Save as New Scenario", action: "save" });
    items.push({
      label: "$(folder-library) Saved scenarios",
      action: "browse",
    });
  }
  if (result) items.push(...result.rows);
  if (hasDraft)
    items.push({
      label: "$(go-to-file) Try these assumptions on the draft",
      action: "draft",
    });

  for (const [id, state] of Object.entries(assume)) {
    items.push({
      label: id,
      description: state,
      detail: [
        state === recovered[id] ? "Recorded reading" : "Assumed state",
        result?.usage(id),
      ]
        .filter(Boolean)
        .join(" · "),
      action: "edit",
      id,
    });
  }
  items.push({ label: "$(add) Assume an entity state", action: "add" });
  if (multipleTriggers)
    items.push({ label: "$(zap) Change trigger", action: "trigger" });
  return items;
}
