import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { rows } from "../completion/action-position.ts";
import { automationSlots } from "./automation-rows.ts";

type Kind = "automation" | "script";
type Recipe = { label: string; snippet: string };

const recipes: Record<"trigger" | "condition" | "step", Recipe[]> = {
  trigger: [
    {
      label: "State trigger",
      snippet:
        'trigger: state\nentity_id: ${1:binary_sensor.motion}\nto: "${2:on}"',
    },
    {
      label: "Numeric state trigger",
      snippet:
        "trigger: numeric_state\nentity_id: ${1:sensor.temperature}\nabove: ${2:25}",
    },
    {
      label: "Sun trigger",
      snippet: "trigger: sun\nevent: ${1|sunset,sunrise|}",
    },
    { label: "Time trigger", snippet: 'trigger: time\nat: "${1:07:00:00}"' },
    {
      label: "Conversation trigger",
      snippet:
        'trigger: conversation\ncommand: "${1:Turn on the hallway lights}"',
    },
    {
      label: "Event trigger",
      snippet: "trigger: event\nevent_type: ${1:event_name}",
    },
  ],
  condition: [
    {
      label: "State condition",
      snippet:
        'condition: state\nentity_id: ${1:binary_sensor.motion}\nstate: "${2:on}"',
    },
    {
      label: "Numeric state condition",
      snippet:
        "condition: numeric_state\nentity_id: ${1:sensor.temperature}\nbelow: ${2:20}",
    },
    {
      label: "Template condition",
      snippet: 'condition: template\nvalue_template: "{{ ${1:true} }}"',
    },
    {
      label: "Logical condition",
      snippet:
        'condition: ${1|or,and,not|}\nconditions:\n  - condition: state\n    entity_id: ${2:binary_sensor.motion}\n    state: "${3:on}"',
    },
  ],
  step: [
    {
      label: "Perform action",
      snippet:
        "action: ${1:light.turn_on}\ntarget:\n  entity_id: ${2:light.hall}",
    },
    { label: "Delay", snippet: 'delay: "${1:00:00:05}"' },
    {
      label: "Wait for trigger",
      snippet:
        'wait_for_trigger:\n  - trigger: state\n    entity_id: ${1:binary_sensor.motion}\n    to: "${2:off}"\ntimeout: "${3:00:05:00}"',
    },
    {
      label: "Repeat actions",
      snippet:
        'repeat:\n  count: ${1:3}\n  sequence:\n    - ${2:delay: "00:00:01"}',
    },
    {
      label: "Choose actions",
      snippet:
        'choose:\n  - conditions:\n      - condition: state\n        entity_id: ${1:binary_sensor.motion}\n        state: "${2:on}"\n    sequence:\n      - action: ${3:light.turn_on}\n        target:\n          entity_id: ${4:light.hall}\ndefault: []',
    },
    {
      label: "Parallel actions",
      snippet:
        "parallel:\n  - action: ${1:light.turn_on}\n    target:\n      entity_id: ${2:light.hall}\n  - action: ${3:switch.turn_on}\n    target:\n      entity_id: ${4:switch.fan}",
    },
  ],
};

function* documents(root: unknown, kind: Kind): Generator<YAMLMap> {
  if (kind === "automation") {
    yield* rows(
      isMap(root) && root.has("automation")
        ? root.get("automation", true)
        : root,
    );
  } else if (isMap(root)) {
    if (root.has("sequence")) yield root;
    else {
      const scripts = root.get("script", true) ?? root;
      if (isMap(scripts))
        for (const { value } of scripts.items)
          if (isMap(value) && value.has("sequence")) yield value;
    }
  }
}

function lineAt(text: string, offset: number) {
  const start = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
  const next = text.indexOf("\n", offset);
  const line = text
    .slice(start, next < 0 ? undefined : next)
    .replace(/\r$/, "");
  return { start, line };
}

// Probe an unfinished row with a real mapping and verify its exact offset.
// This excludes lookalikes in templates, comments, variables and action data.
function slot(
  text: string,
  key: string,
  start: number,
  kind: Kind | "package",
) {
  const doc = parseDocument(text, { stringKeys: true, logLevel: "error" });
  if (doc.errors.length) return;
  if (kind !== "package") return find(doc.contents, kind);
  if (!isMap(doc.contents)) return;
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key)) continue;
    const domain = String(pair.key.value).split(" ")[0];
    if (domain !== "automation" && domain !== "script") continue;
    const found = find(pair.value, domain);
    if (found) return found;
  }

  function find(value: unknown, domain: Kind) {
    for (const root of documents(value, domain)) {
      if (root.has("use_blueprint")) continue;
      for (const [section, row] of automationSlots(root, domain)) {
        const value = row.get(key, true);
        if (
          isScalar(value) &&
          value.range?.[0] === start &&
          (key !== "id" || value.value === "generated")
        )
          return { section, row, domain };
      }
    }
  }
}

export function recipePosition(
  text: string,
  offset: number,
  kind: Kind | "package",
) {
  const { start, line } = lineAt(text, offset);
  const match = /^( *)(?:- *)?[a-zA-Z_]*$/.exec(line);
  if (!match || offset !== start + line.length) return;
  const from = start + match[1].length;
  const probe = "- spook_recipe: ";
  const found = slot(
    text.slice(0, from) + probe + "true" + text.slice(offset),
    "spook_recipe",
    from + probe.length,
    kind,
  );
  if (!found || found.row.items.length !== 1) return;
  const { section } = found;
  if (section !== "trigger" && section !== "condition" && section !== "step")
    return;
  return {
    start: from,
    end: offset,
    recipes: recipes[section].map(({ label, snippet }) => ({
      label,
      snippet: "- " + snippet.replaceAll("\n", "\n  "),
    })),
  };
}

export function idPosition(
  text: string,
  offset: number,
  kind: Kind | "package",
  managed: boolean,
) {
  const { start, line } = lineAt(text, offset);
  const match = /^( *(?:- +)?id:)( *)(["']?)\3( *| +#.*)$/.exec(line);
  if (!match || (line.includes("#") && offset >= start + line.indexOf("#")))
    return;
  const quote = match[3];
  if (quote && !match[2]) return;
  const value = start + match[1].length + match[2].length;
  const prefix = match[2] ? "" : " ";
  const insert = value + quote.length;
  const probe =
    text.slice(0, value) + prefix + quote + "generated" + text.slice(insert);
  const found = slot(probe, "id", value + prefix.length, kind);
  if (!found) return;
  const allowed =
    found.section === "trigger" ||
    (!managed && found.domain === "automation" && found.section === "root");
  if (allowed) return { offset: insert, prefix };
}
