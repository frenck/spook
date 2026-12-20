import { isMap, parseDocument, stringify } from "yaml";
import { triggerDefinitions } from "../automations/trigger-ids.ts";
import { actionName, actionSteps } from "../completion/action-position.ts";
import type { Recording } from "./trace-viewer.ts";

// Only carry identifiers into the untitled document. The recorded YAML can
// include private service data, variable values and trigger payloads.
export function scenarioOptions(recording: Recording) {
  if (
    recording.domain !== "automation" ||
    !/^automation\.[a-z0-9_]+$/.test(recording.id)
  )
    return;
  const visits = recording.steps.filter((step) =>
    step.path.startsWith("trigger/"),
  );
  if (visits.length !== 1) return;
  const index = /^trigger\/(0|[1-9]\d*)$/.exec(visits[0].path);
  if (!index) return;
  const doc = parseDocument(recording.text);
  const root = doc.contents;
  if (doc.errors.length || doc.warnings.length || !isMap(root)) return;
  const definitions = triggerDefinitions(root);
  const selected = definitions[Number(index[1])];
  if (
    !selected ||
    selected.disabled ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(selected.id) ||
    definitions.filter((item) => item.id === selected.id).length !== 1
  )
    return;

  const actions = new Set<string>();
  for (const row of actionSteps(root)) {
    if (row.has("action") === row.has("service")) continue;
    const name = actionName(row);
    if (name) actions.add(name);
  }
  return {
    trigger: selected.id,
    implicit: !!selected.implicit,
    actions: [...actions],
  };
}

export function scenarioYaml(recording: Recording, expected: string | null) {
  const options = scenarioOptions(recording);
  if (!options || (expected !== null && !options.actions.includes(expected)))
    return;
  return [
    "# Scenario draft only. Creating this file does not run actions.",
    "# Fill in missing states under given and trigger data under when.",
    ...(expected === null
      ? []
      : ["# Add target and data to narrow the expected action."]),
    ...(options.implicit
      ? ["# This trigger ID is positional. Check it after reordering triggers."]
      : []),
    stringify(
      {
        name: "Check " + recording.id,
        automation: recording.id,
        given: {},
        when: { trigger: options.trigger },
        then: [expected === null ? { no_actions: true } : { action: expected }],
      },
      { version: "1.1" },
    ),
  ].join("\n");
}
