import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

import { t } from "../../i18n.ts";
import {
  automationSlots,
  type Section,
} from "../automations/automation-rows.ts";
import { type HoverCard, overKey } from "./hover-card.ts";

type Kind = "automation" | "script";
type Help = [title: string, description: string, docs?: string];
type Fields = Record<string, Help>;

const automation = "/docs/automation/yaml/";
const script = "/integrations/script/";
const modes = "/docs/automation/modes/";
const triggers = "/docs/automation/trigger/";
const conditions = "/docs/automation/condition/";
const actions = "/docs/automation/action/";
const blocks = "/docs/automation/building-blocks/";
const choose = "/building-blocks/choose/";
const branch = "/building-blocks/if/";
const stop = "/building-blocks/stop/";
const waitForTrigger = "/building-blocks/wait_for_trigger/";
const waitTemplate = "/building-blocks/wait_template/";

const common: Fields = {
  alias: [
    "Display name",
    "Give this a name you will recognize in Home Assistant.",
  ],
  description: ["Description", "Explain what this does and when to use it."],
  mode: [
    "Run mode",
    "Choose what happens when another run starts. Ignore it (single), replace the current run (restart), queue it (queued) or run both (parallel).",
    modes,
  ],
  max: [
    "Run limit",
    "Limit the total number of running and queued runs in queued or parallel mode.",
    modes,
  ],
  max_exceeded: [
    "Run limit logging",
    "Choose the log level when a new run exceeds the limit. Use silent to suppress the message.",
    modes,
  ],
  trace: [
    "Run traces",
    "Set stored_traces to control how many recent runs are kept for debugging.",
  ],
  variables: [
    "Run variables",
    "Define names you can use in templates during this run.",
  ],
};

const roots: Record<Kind, Fields> = {
  automation: {
    id: [
      "Automation ID",
      "Give the automation a unique, stable text ID to enable traces. Quote IDs made entirely of digits.",
    ],
    initial_state: [
      "Startup state",
      "Choose whether the automation starts enabled. Omit this to restore its previous state.",
    ],
    trigger_variables: [
      "Trigger setup variables",
      "Define values when Home Assistant sets up the triggers. Only limited templates are available here.",
      triggers,
    ],
    triggers: [
      "Automation triggers",
      "Any one of these triggers can start the automation. Home Assistant then checks the conditions.",
      triggers,
    ],
    conditions: [
      "Run conditions",
      "All of these checks must pass when the automation is triggered for the actions to run.",
      conditions,
    ],
    actions: [
      "Automation actions",
      "Run these steps in order after the conditions pass.",
      actions,
    ],
  },
  script: {
    sequence: [
      "Script sequence",
      "Run these steps in order each time the script starts.",
    ],
    fields: [
      "Script inputs",
      "Describe the inputs callers can pass to this script. Use their keys as variable names in templates.",
    ],
    icon: [
      "Script icon",
      "Choose an icon to represent the script in Home Assistant.",
    ],
  },
};

const step: Fields = {
  action: [
    "Perform an action",
    "Choose what Home Assistant should do. Use target to select what it affects and data for the action’s options.",
    actions,
  ],
  target: [
    "Action target",
    "Select the entities, devices, areas, floors or labels this action should affect.",
    "/docs/automation/targets/",
  ],
  data: [
    "Action data",
    "Pass options to this action. Values can use templates to read the current state or variables.",
    actions,
  ],
  response_variable: [
    "Action response",
    "Store the action’s result for later steps in this run. A template preview cannot run the action or supply its response.",
    actions,
  ],
  variables: [
    "Set variables",
    "Create or update variables for later steps in this run.",
    "/building-blocks/variables/",
  ],
  condition: [
    "Check a condition",
    "If the condition fails, stop the current sequence here. Other branches can keep running.",
    "/building-blocks/condition/",
  ],
  choose: [
    "Choose a branch",
    "Check branches in order and run the first one whose conditions pass.",
    choose,
  ],
  default: [
    "Fallback sequence",
    "Run these steps when none of the choose branches match.",
    choose,
  ],
  if: [
    "If",
    "Check the conditions to decide between the then and else sequences.",
    branch,
  ],
  then: ["Then", "Run these steps if all the conditions pass.", branch],
  else: ["Else", "Run these steps if any of the conditions fail.", branch],
  delay: [
    "Delay",
    "Pause this sequence for the specified duration before continuing.",
    "/building-blocks/delay/",
  ],
  repeat: [
    "Repeat steps",
    "Run a sequence a fixed number of times, for each item or under a condition.",
    blocks,
  ],
  parallel: [
    "Parallel steps",
    "Start all branches together and wait for them to finish. Their order of completion can vary.",
    "/building-blocks/parallel/",
  ],
  sequence: [
    "Group steps",
    "Run these steps in order as one group, for example within a parallel branch.",
    "/building-blocks/sequence/",
  ],
  wait_template: [
    "Wait for a template",
    "Continue as soon as the template is true, including if it is already true.",
    waitTemplate,
  ],
  wait_for_trigger: [
    "Wait for a trigger",
    "Pause until a trigger fires. Read wait.trigger in the next step to see which one fired.",
    waitForTrigger,
  ],
  stop: [
    "Stop the run",
    "End this run and record the reason in its trace.",
    stop,
  ],
  error: [
    "Report a failure",
    "Set this to true to mark the stopped run as an error.",
    stop,
  ],
  continue_on_error: [
    "Continue on error",
    "Allow later steps to run after a recoverable error. Invalid configuration can still stop the run.",
    blocks,
  ],
  event: [
    "Fire an event",
    "Send a named event on the Home Assistant event bus.",
    actions,
  ],
  event_data: [
    "Event data",
    "Attach values that listeners can read when they receive this event.",
    actions,
  ],
};

const slots: Partial<Record<Section, Fields>> = {
  step,
  trigger: {
    trigger: [
      "Trigger type",
      "Choose the event or change Home Assistant should listen for.",
      triggers,
    ],
    triggers: [
      "Trigger group",
      "Combine several triggers into a single list.",
      triggers,
    ],
    id: [
      "Trigger ID",
      "Name this trigger to identify it later. Several triggers can share an ID.",
      triggers,
    ],
    variables: [
      "Trigger variables",
      "Set variables when this trigger fires. Templates can use the trigger data.",
      triggers,
    ],
  },
  condition: {
    condition: [
      "Condition type",
      "Choose what to check at this point in the run.",
      conditions,
    ],
    and: [
      "All conditions",
      "Pass only if every nested condition passes.",
      "/conditions/and/",
    ],
    or: [
      "Any condition",
      "Pass if at least one nested condition passes.",
      "/conditions/or/",
    ],
    not: [
      "No matching conditions",
      "Pass only if none of the nested conditions pass.",
      "/conditions/not/",
    ],
  },
  branch: {
    conditions: [
      "Branch conditions",
      "Choose this branch if all its checks pass and no earlier branch matched.",
      choose,
    ],
    sequence: [
      "Branch actions",
      "Run these steps when this branch is chosen.",
      choose,
    ],
  },
  repeat: {
    count: [
      "Repeat count",
      "Run the sequence this many times. The first repeat.index is 1.",
      "/building-blocks/repeat_count/",
    ],
    for_each: [
      "Repeat for each item",
      "Run once per list item. Use repeat.item in a template to read the current item.",
      "/building-blocks/repeat_for_each/",
    ],
    while: [
      "Repeat while",
      "Check before each iteration. If the checks fail initially, the sequence never runs.",
      "/building-blocks/repeat_while/",
    ],
    until: [
      "Repeat until",
      "Check after each iteration. The sequence runs at least once.",
      "/building-blocks/repeat_until/",
    ],
    sequence: [
      "Repeated steps",
      "Run these steps on each iteration. Use repeat.index to read the iteration number.",
      blocks,
    ],
  },
  field: {
    name: [
      "Input name",
      "Show a friendly label for this input when configuring a script call.",
      script,
    ],
    description: [
      "Input description",
      "Tell callers what this input controls and how to fill it in.",
      script,
    ],
    default: [
      "Input default",
      "Prefill the input in the editor. This does not supply a missing value at runtime.",
      script,
    ],
    required: [
      "Required input",
      "Mark this input as required in the editor. The script does not enforce it at runtime.",
      script,
    ],
    example: [
      "Example input",
      "Show an example value in the developer tools.",
      script,
    ],
    advanced: [
      "Advanced input",
      "Show this input only to people with advanced mode enabled.",
      script,
    ],
    selector: [
      "Input selector",
      "Choose the control people use to provide this input, such as a slider or entity picker.",
      "/docs/blueprint/selectors/",
    ],
  },
};

const note: Help = [
  "Note in the YAML",
  "Say why this is here. Home Assistant keeps the note with this item, and does nothing with it while running.",
  blocks,
];

export function noteHelp() {
  return t(note[1]);
}

export const fieldKeys = Object.keys(slots.field!);
export function fieldHelp(key: string) {
  const description = lookup(slots.field, key)?.[1];
  return description && t(description);
}

function lookup(fields: Fields | undefined, key: string) {
  return fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
}

function help(
  kind: Kind,
  slot: Section,
  row: YAMLMap,
  key: string,
): Help | undefined {
  if (slot === "root") {
    if (
      kind === "automation" &&
      ["trigger", "condition", "action"].includes(key)
    )
      key += "s";
    return lookup(roots[kind], key) ?? lookup(common, key);
  }
  if (slot === "step") {
    if (key === "service" || key === "service_template") return step.action;
    if (key === "response_variable" && row.has("stop"))
      return [
        "Return a response",
        "Name the variable containing the mapping to return to the caller.",
        stop,
      ];
    if (row.has("wait_for_trigger") || row.has("wait_template")) {
      const docs = row.has("wait_template") ? waitTemplate : waitForTrigger;
      if (key === "timeout")
        return [
          "Wait limit",
          "Set how long to wait. Afterward, wait.completed tells you whether the wait succeeded.",
          docs,
        ];
      if (key === "continue_on_timeout")
        return [
          "Continue after timeout",
          "Set this to false to stop the run if the wait times out.",
          docs,
        ];
    }
  }
  if (
    slot === "condition" &&
    row.get("condition") === "trigger" &&
    key === "id"
  )
    return [
      "Match trigger IDs",
      "Pass if the trigger that started this automation has one of these IDs.",
      "/conditions/trigger/",
    ];
  if (
    slot === "condition" &&
    key === "conditions" &&
    ["and", "or", "not"].includes(String(row.get("condition")))
  )
    return [
      "Grouped conditions",
      "Check these conditions together using the selected logic.",
      conditions,
    ];
  if (slot === "trigger" && key === "platform") key = "trigger";
  if (
    ["step", "trigger", "condition", "branch"].includes(slot) &&
    key === "alias"
  )
    return [
      "Label",
      "Give this part of the run a recognizable name in the editor and traces.",
      blocks,
    ];
  if (
    ["step", "trigger", "condition", "branch"].includes(slot) &&
    key === "note"
  )
    return note;
  if (["step", "trigger", "condition"].includes(slot) && key === "enabled")
    return [
      "Enabled",
      "Set this to false to skip this item without removing it from the YAML.",
      blocks,
    ];
  return lookup(slots[slot], key);
}

const targets: Fields = {
  entity_id: ["Entity IDs", "Select one entity or a list of entities by ID."],
  device_id: ["Device IDs", "Select matching entities on these devices."],
  area_id: ["Area IDs", "Select matching entities in these areas."],
  floor_id: ["Floor IDs", "Select matching entities in areas on these floors."],
  label_id: [
    "Label IDs",
    "Select matching entities through labels on entities, devices or areas.",
  ],
  exclude: [
    "Exclude targets",
    "Remove these matches from the selected targets.",
  ],
};

function* keyGroups(
  slot: Section,
  row: YAMLMap,
  kind: Kind,
): Generator<[YAMLMap, (name: string) => Help | undefined]> {
  yield [row, (key) => help(kind, slot, row, key)];
  if (slot === "root") {
    const trace = row.get("trace", true);
    if (isMap(trace))
      yield [
        trace,
        (key) =>
          key === "stored_traces"
            ? [
                "Stored traces",
                "Choose how many recent run traces Home Assistant keeps for debugging.",
              ]
            : undefined,
      ];
  }
  if (slot !== "step" && slot !== "trigger" && slot !== "condition") return;
  const target = row.get("target", true);
  if (!isMap(target)) return;
  const describe = (key: string): Help | undefined => {
    const entry = lookup(targets, key);
    if (entry) return [entry[0], entry[1], "/docs/automation/targets/"];
  };
  yield [target, describe];
  const exclude = target.get("exclude", true);
  if (isMap(exclude)) yield [exclude, describe];
}

export function structureHover(text: string, offset: number, kind: Kind) {
  if (!overKey(text, offset)) return;
  const doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  });
  const root = doc.contents;
  if (doc.errors.length || !isMap(root) || root.has("use_blueprint")) return;
  for (const [slot, row] of automationSlots(root, kind)) {
    if (row.range && (offset < row.range[0] || offset >= row.range[1]))
      continue;
    for (const [group, describe] of keyGroups(slot, row, kind))
      for (const { key } of group.items) {
        if (
          !isScalar(key) ||
          !key.range ||
          key.tag ||
          typeof key.value !== "string"
        )
          continue;
        const [start, end] = key.range;
        if (offset < start || offset >= end) continue;
        const info = describe(key.value);
        if (!info) continue;
        const [
          title,
          description,
          docs = kind === "script" ? script : automation,
        ] = info;
        const card: HoverCard = {
          kind: "field",
          title: t(title),
          description: t(description),
          docs,
        };
        return { start, end, card };
      }
  }
}
